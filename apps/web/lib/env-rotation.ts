import type { Address, PublicClient, WalletClient } from "viem";
import { aesEncrypt, generateAesKey, splitAesKeyToUint128 } from "@/lib/aes";
import { wrapBlobEnvelope } from "@/lib/blob-envelope";
import { REGISTRY_ABI, REGISTRY_ADDRESS, REGISTRY_DEPLOY_BLOCK } from "@/lib/contracts";
import { parseEnv } from "@/lib/envParser";
import { unpinFromIPFS, uploadToIPFS } from "@/lib/ipfs";
import {
  fetchActiveMembersFromLogs,
  normalizeEnvName,
  regrantMembersInBatches,
  type ChunkedLogClient,
} from "@/lib/logs";

export interface SnapshotRotationResult {
  previousCid: string | null;
  newCid: string;
  previousVersion: bigint;
  newVersion: bigint;
  ciphertextSha256: string;
  membersRegranted: Address[];
  unpinnedPrevious: boolean;
  unpinWarning?: string;
  secretKeyNames: string[];
}

export class PartialRotationError extends Error {
  readonly newCid: string;
  readonly newVersion: bigint;
  readonly recoveryCommand: string;

  constructor(params: {
    message: string;
    newCid: string;
    newVersion: bigint;
    recoveryCommand: string;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = "PartialRotationError";
    this.newCid = params.newCid;
    this.newVersion = params.newVersion;
    this.recoveryCommand = params.recoveryCommand;
  }
}

export interface RotateAndCommitEnvParams {
  projectId: bigint;
  envName: string;
  currentVersion: bigint;
  previousCid: string | null;
  plaintext: string;
  excludeMembers?: Address[];
  unpinPrevious: boolean;
  address: Address;
  publicClient: PublicClient;
  walletClient: WalletClient;
  onProgress?: (msg: string) => void;
}

export async function rotateAndCommitEnv(
  params: RotateAndCommitEnvParams,
): Promise<SnapshotRotationResult> {
  const {
    projectId,
    currentVersion,
    previousCid,
    plaintext,
    excludeMembers = [],
    unpinPrevious,
    address,
    publicClient,
    walletClient,
    onProgress,
  } = params;

  const normalizedEnv = normalizeEnvName(params.envName);
  const cleanPreviousCid = previousCid && previousCid.trim() ? previousCid.trim() : null;

  if (currentVersion > 0n && REGISTRY_DEPLOY_BLOCK === null) {
    throw new Error(
      "NEXT_PUBLIC_REGISTRY_DEPLOY_BLOCK must be configured to preserve team access during updates.",
    );
  }

  onProgress?.("Generating new AES-256-GCM key & encrypting…");
  const aesKey = await generateAesKey();
  const encryptedBlob = await aesEncrypt(plaintext, aesKey);
  const wrapped = await wrapBlobEnvelope(encryptedBlob, cleanPreviousCid);

  onProgress?.("Signing & uploading encrypted envelope to IPFS…");
  const newCid = await uploadToIPFS(wrapped.payload, {
    name: `${projectId}-${normalizedEnv}`,
    projectId,
    envName: normalizedEnv,
    walletClient,
    account: address,
  });

  try {
    onProgress?.("FHE-encrypting AES key halves…");
    const { cofheClient, Encryptable } = await import("@/lib/cofhe");
    await cofheClient.connect(publicClient, walletClient);
    const [keyHigh, keyLow] = splitAesKeyToUint128(aesKey);

    const [encHigh, encLow] = await cofheClient
      .encryptInputs([Encryptable.uint128(keyHigh), Encryptable.uint128(keyLow)])
      .execute();
    if (!encHigh || !encLow) {
      throw new Error("CoFHE encryption did not return both AES key ciphertexts.");
    }
    const inKeyHigh = { ...encHigh, signature: encHigh.signature as `0x${string}` };
    const inKeyLow = { ...encLow, signature: encLow.signature as `0x${string}` };

    onProgress?.("Submitting updateEnvironment transaction…");
    const { request } = await publicClient.simulateContract({
      address: REGISTRY_ADDRESS,
      abi: REGISTRY_ABI,
      functionName: "updateEnvironment",
      args: [projectId, normalizedEnv, inKeyHigh, inKeyLow, newCid, currentVersion],
      account: address,
    });
    const txHash = await walletClient.writeContract(request);
    await publicClient.waitForTransactionReceipt({ hash: txHash });
  } catch (commitError: unknown) {
    // Best-effort cleanup of the orphaned newCid; never mask the original error
    // and never touch previousCid.
    try {
      await unpinFromIPFS(newCid, {
        projectId,
        envName: normalizedEnv,
        walletClient,
        account: address,
      });
    } catch {
      // Intentionally ignore orphan cleanup failure so commitError propagates unchanged.
    }
    throw commitError;
  }

  const newVersion = currentVersion + 1n;
  const recoveryCommand = `fheenv rotate --env ${normalizedEnv} --regrant-only`;
  let membersRegranted: Address[] = [];

  if (REGISTRY_DEPLOY_BLOCK !== null) {
    try {
      // Write-skew guard: re-read active members strictly after updateEnvironment confirms
      // so any member revoked mid-rotation is excluded from the new version's ACL.
      onProgress?.("Refreshing active member list…");
      const activeMembers = await fetchActiveMembersFromLogs(
        publicClient as unknown as ChunkedLogClient,
        REGISTRY_ADDRESS,
        projectId,
        normalizedEnv,
        REGISTRY_DEPLOY_BLOCK,
      );
      const excluded = new Set<string>([
        address.toLowerCase(),
        ...excludeMembers.map((m) => m.toLowerCase()),
      ]);
      membersRegranted = activeMembers.filter((m) => !excluded.has(m.toLowerCase()));

      if (membersRegranted.length > 0) {
        onProgress?.(`Re-granting access to ${membersRegranted.length} active member(s)…`);
        await regrantMembersInBatches({
          publicClient,
          walletClient,
          account: address,
          registryAddress: REGISTRY_ADDRESS,
          projectId,
          envName: normalizedEnv,
          members: membersRegranted,
        });
      }
    } catch (regrantError: unknown) {
      const reason = regrantError instanceof Error ? regrantError.message : String(regrantError);
      throw new PartialRotationError({
        message: `Committed v${newVersion.toString()} (${newCid}), but re-granting active members failed: ${reason}. Run \`${recoveryCommand}\` to finish re-granting.`,
        newCid,
        newVersion,
        recoveryCommand,
        cause: regrantError,
      });
    }
  }

  let unpinnedPrevious = false;
  let unpinWarning: string | undefined;

  if (unpinPrevious && cleanPreviousCid && cleanPreviousCid !== newCid) {
    onProgress?.(`Unpinning previous blob ${cleanPreviousCid}…`);
    try {
      await unpinFromIPFS(cleanPreviousCid, {
        projectId,
        envName: normalizedEnv,
        walletClient,
        account: address,
      });
      unpinnedPrevious = true;
    } catch (unpinError: unknown) {
      const reason = unpinError instanceof Error ? unpinError.message : String(unpinError);
      unpinWarning = `Committed v${newVersion.toString()} cleanly, but failed to unpin previous blob (${cleanPreviousCid}): ${reason}`;
    }
  }

  const secretKeyNames = Object.keys(parseEnv(plaintext));

  return {
    previousCid: cleanPreviousCid,
    newCid,
    previousVersion: currentVersion,
    newVersion,
    ciphertextSha256: wrapped.ciphertextSha256,
    membersRegranted,
    unpinnedPrevious,
    unpinWarning,
    secretKeyNames,
  };
}
