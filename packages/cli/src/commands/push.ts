import fs from "fs";
import path from "path";
import chalk from "chalk";
import ora from "ora";
import { type Address, type Hex } from "viem";
import { readProjectConfig, requireDeployedAtBlock } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { generateAesKeyNode, aesEncryptNode, splitAesKeyToUint128Node } from "../lib/aes-node";
import { unpinFromIPFSNode, uploadToIPFSNode } from "../lib/ipfs-node";
import { wrapBlobEnvelope } from "../lib/blob-envelope";
import {
  batchGrantAccess,
  getActiveMembers,
  getEnvironment,
  normalizeEnvName,
  updateEnvironment,
  type EncryptedKeyPair,
  type EnvironmentData,
} from "../lib/contracts-node";
import { createFheClient, fheEncryptUint128Pair } from "../lib/fhe-node";
import { PartialRotationError, grantMembersInBatches } from "../lib/rotation";
import { captureAnalytics } from "../lib/analytics";

export interface PushOptions {
  envFile?: string;
  envName?: string;
  unpinPrevious?: boolean;
}

export interface PushInput {
  envName: string;
  envContent: string;
  signerAddress: Address;
  unpinPrevious?: boolean;
}

export interface PushDependencies {
  getEnvironment(): Promise<
    Pick<EnvironmentData, "version"> & Partial<Pick<EnvironmentData, "blobCid">>
  >;
  getActiveMembers(): Promise<Address[]>;
  generateAesKey(): Buffer;
  encryptBlob(content: string, key: Buffer): string;
  splitKey(key: Buffer): [bigint, bigint];
  uploadBlob(blob: string): Promise<string>;
  unpinBlob?(cid: string): Promise<void>;
  encryptKeyPair(high: bigint, low: bigint): Promise<EncryptedKeyPair>;
  updateEnvironment(params: {
    inKeyHigh: Hex;
    inKeyLow: Hex;
    inputProof: Hex;
    blobCid: string;
    expectedVersion: bigint;
  }): Promise<void>;
  batchGrantAccess(members: Address[]): Promise<void>;
  onProgress?(stage: string): void;
}

export interface PushResult {
  blobCid: string;
  previousCid: string | null;
  ciphertextSha256: string;
  previousVersion: bigint;
  newVersion: bigint;
  membersRegranted: Address[];
  unpinnedPrevious: boolean;
  unpinWarning?: string;
}

export async function pushEnvironment(
  input: PushInput,
  dependencies: PushDependencies,
): Promise<PushResult> {
  const envName = normalizeEnvName(input.envName);

  // 1. Fetch current environment version for optimistic concurrency
  dependencies.onProgress?.("Fetching current environment version...");
  let currentVersion = 0n;
  let previousCid: string | null = null;
  try {
    const envData = await dependencies.getEnvironment();
    currentVersion = envData.version;
    previousCid = envData.blobCid && envData.blobCid.trim() ? envData.blobCid.trim() : null;
  } catch {
    // environment doesn't exist yet — version 0
  }

  // 2. Snapshot active members before overwriting ciphertexts so existing teammates keep access
  let membersToRegrant: Address[] = [];
  if (currentVersion > 0n) {
    const activeMembers = await dependencies.getActiveMembers();
    const signerLower = input.signerAddress.toLowerCase();
    membersToRegrant = activeMembers.filter((member) => member.toLowerCase() !== signerLower);
  }

  // 3. Generate AES key and encrypt blob
  dependencies.onProgress?.("Generating AES key and encrypting env blob...");
  const aesKey = dependencies.generateAesKey();
  const encryptedBlob = dependencies.encryptBlob(input.envContent, aesKey);
  const { payload: envelopePayload, ciphertextSha256 } = wrapBlobEnvelope(
    encryptedBlob,
    previousCid,
  );
  const [keyHigh, keyLow] = dependencies.splitKey(aesKey);

  // 4. Upload encrypted blob to IPFS
  dependencies.onProgress?.("Uploading encrypted blob to IPFS...");
  const blobCid = await dependencies.uploadBlob(envelopePayload);

  // 5. FHE-encrypt both AES key halves and write to chain (clean up orphaned blob on any failure)
  try {
    dependencies.onProgress?.("FHE-encrypting AES key via threshold network...");
    const { inKeyHigh, inKeyLow, inputProof } = await dependencies.encryptKeyPair(keyHigh, keyLow);

    // 6. Write to chain
    dependencies.onProgress?.("Writing encrypted environment to chain...");
    await dependencies.updateEnvironment({
      inKeyHigh,
      inKeyLow,
      inputProof,
      blobCid,
      expectedVersion: currentVersion,
    });
  } catch (commitError) {
    if (dependencies.unpinBlob && blobCid !== previousCid) {
      try {
        await dependencies.unpinBlob(blobCid);
      } catch (cleanupError) {
        const cleanupMessage =
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        dependencies.onProgress?.(
          `Warning: failed to unpin orphaned blob ${blobCid}: ${cleanupMessage}`,
        );
      }
    }
    throw commitError;
  }

  const newVersion = currentVersion + 1n;

  // 7. Re-grant FHE access on the new handles to all previously active members
  if (membersToRegrant.length > 0) {
    dependencies.onProgress?.(
      `Re-granting access to ${membersToRegrant.length} active member(s)...`,
    );
    try {
      await dependencies.batchGrantAccess(membersToRegrant);
    } catch (cause) {
      throw new PartialRotationError(
        `Environment updated to version ${newVersion}, but member regrant failed.`,
        blobCid,
        newVersion,
        `fheenv rotate --env ${envName} --regrant-only`,
        cause,
      );
    }
  }

  let unpinnedPrevious = false;
  let unpinWarning: string | undefined;
  if (input.unpinPrevious && dependencies.unpinBlob && previousCid && previousCid !== blobCid) {
    try {
      await dependencies.unpinBlob(previousCid);
      unpinnedPrevious = true;
    } catch (unpinError) {
      const message = unpinError instanceof Error ? unpinError.message : String(unpinError);
      unpinWarning = `Failed to unpin previous blob ${previousCid}: ${message}`;
    }
  }

  return {
    blobCid,
    previousCid,
    ciphertextSha256,
    previousVersion: currentVersion,
    newVersion,
    membersRegranted: membersToRegrant,
    unpinnedPrevious,
    ...(unpinWarning !== undefined ? { unpinWarning } : {}),
  };
}

export async function pushCommand(opts: PushOptions = {}): Promise<void> {
  const config = readProjectConfig();
  const envFile = opts.envFile ?? ".env";
  const envName = normalizeEnvName(opts.envName ?? "production");
  const envFilePath = path.resolve(process.cwd(), envFile);

  if (!fs.existsSync(envFilePath)) {
    throw new Error(`Env file not found: ${envFilePath}`);
  }
  const envContent = fs.readFileSync(envFilePath, "utf-8");

  const spinner = ora("Encrypting secrets...").start();
  try {
    await withCommandContext(
      () => createCommandContext(config),
      async (context) => {
        const { publicClient } = context;
        const walletClient = context.signer.walletClient;
        const registryAddress = config.registryAddress as Address;
        const projectId = BigInt(config.projectId);
        const storageCredential = await context.credentials.storage();
        const fheClient = await createFheClient(config.chainId, publicClient, walletClient);

        const result = await pushEnvironment(
          {
            envName,
            envContent,
            signerAddress: context.signer.address,
            unpinPrevious: opts.unpinPrevious,
          },
          {
            getEnvironment: () => getEnvironment(registryAddress, projectId, envName, publicClient),
            getActiveMembers: () =>
              getActiveMembers(
                registryAddress,
                projectId,
                envName,
                publicClient,
                requireDeployedAtBlock(config),
              ),
            generateAesKey: generateAesKeyNode,
            encryptBlob: aesEncryptNode,
            splitKey: splitAesKeyToUint128Node,
            uploadBlob: (blob) => uploadToIPFSNode(blob, envFile, storageCredential),
            unpinBlob: (cid) => unpinFromIPFSNode(cid, storageCredential),
            encryptKeyPair: (high, low) =>
              fheEncryptUint128Pair(
                fheClient,
                high,
                low,
                context.signer.address,
                config.chainId,
                registryAddress,
              ),
            updateEnvironment: (params) =>
              updateEnvironment(
                registryAddress,
                {
                  projectId,
                  envName,
                  ...params,
                },
                walletClient,
                publicClient,
              ),
            batchGrantAccess: (members) =>
              grantMembersInBatches(members, (batch) =>
                batchGrantAccess(
                  registryAddress,
                  projectId,
                  envName,
                  batch,
                  walletClient,
                  publicClient,
                ),
              ),
            onProgress: (stage) => {
              spinner.text = stage;
            },
          },
        );

        spinner.succeed(chalk.green(`Pushed env "${envName}" to chain (CID: ${result.blobCid})`));
        await captureAnalytics("environment_pushed", { success: true });
        console.log(chalk.dim(`  Project: ${config.projectId} | Version: ${result.newVersion}`));
        if (result.membersRegranted.length > 0) {
          console.log(
            chalk.dim(`  Re-granted access to ${result.membersRegranted.length} member(s)`),
          );
        }
        if (result.unpinWarning) {
          console.warn(chalk.yellow(`  Warning: ${result.unpinWarning}`));
        }
      },
    );
  } catch (err) {
    spinner.fail("Push failed");
    if (err instanceof PartialRotationError) {
      console.error(chalk.red(`  Recovery required: ${err.recoveryCommand}`));
    }
    throw err;
  }
}
