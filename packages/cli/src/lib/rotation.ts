<<<<<<< HEAD
import type { Address, Hex } from "viem";
import type { EncryptedKeyPair, EnvironmentData } from "./contracts-node";
=======
import type { Address } from "viem";
import type { EnvironmentData, InEuint128 } from "./contracts-node";
import { wrapBlobEnvelope } from "./blob-envelope";
import { parseEnvNode } from "./env-parser-node";
>>>>>>> d83c75c (feat(cli): enforce atomic rotation, orphan GC, write-skew guard, and key checklist)

export interface RotationInput {
  envName: string;
  envContent?: string;
  excludeMembers?: Address[];
  unpinPrevious?: boolean;
}

export type RotationEnvironmentSnapshot = Pick<EnvironmentData, "blobCid" | "version"> &
  Partial<Pick<EnvironmentData, "aesKeyHigh" | "aesKeyLow">>;

export interface RotationDependencies {
  getEnvironment(): Promise<RotationEnvironmentSnapshot>;
  decryptCurrentEnv?(current: RotationEnvironmentSnapshot): Promise<string>;
  getActiveMembers(): Promise<Address[]>;
  generateAesKey(): Buffer;
  encryptBlob(content: string, key: Buffer): string;
  splitKey(key: Buffer): [bigint, bigint];
  uploadBlob(blob: string): Promise<string>;
<<<<<<< HEAD
  encryptKeyPair(high: bigint, low: bigint): Promise<EncryptedKeyPair>;
=======
  unpinBlob?(cid: string): Promise<void>;
  encryptKeyHalf?(value: bigint): Promise<InEuint128>;
  encryptKeyPair?(high: bigint, low: bigint): Promise<[InEuint128, InEuint128]>;
>>>>>>> d83c75c (feat(cli): enforce atomic rotation, orphan GC, write-skew guard, and key checklist)
  updateEnvironment(params: {
    inKeyHigh: Hex;
    inKeyLow: Hex;
    inputProof: Hex;
    blobCid: string;
    expectedVersion: bigint;
  }): Promise<void>;
  batchGrantAccess(members: Address[]): Promise<void>;
}

export interface RotationResult {
  previousCid: string;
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
  constructor(
    message: string,
    readonly newCid: string,
    readonly newVersion: bigint,
    readonly recoveryCommand: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "PartialRotationError";
  }
}

export async function grantMembersInBatches(
  members: Address[],
  grantBatch: (members: Address[]) => Promise<void>,
): Promise<void> {
  for (let offset = 0; offset < members.length; offset += 100) {
    await grantBatch(members.slice(offset, offset + 100));
  }
}

export async function rotateEnvironment(
  input: RotationInput,
  dependencies: RotationDependencies,
): Promise<RotationResult> {
  const current = await dependencies.getEnvironment();
  if (!current.blobCid) {
    throw new Error(
      `Environment "${input.envName}" has not been pushed yet. Run \`fheenv push\` first.`,
    );
  }

  const excluded = new Set((input.excludeMembers ?? []).map((member) => member.toLowerCase()));
  // Initial snapshot verifies member listing works before uploading a new blob.
  await dependencies.getActiveMembers();

  let plaintext: string;
  if (input.envContent !== undefined) {
    plaintext = input.envContent;
  } else if (dependencies.decryptCurrentEnv) {
    plaintext = await dependencies.decryptCurrentEnv(current);
  } else {
    throw new Error(
      "No plaintext source provided. Pass --file <path> or enable in-memory decryption.",
    );
  }

  const secretKeyNames = Object.keys(parseEnvNode(plaintext));
  const key = dependencies.generateAesKey();
  const encryptedBlob = dependencies.encryptBlob(plaintext, key);
  const { payload: envelopePayload, ciphertextSha256 } = wrapBlobEnvelope(
    encryptedBlob,
    current.blobCid,
  );
  const [keyHigh, keyLow] = dependencies.splitKey(key);
  const newCid = await dependencies.uploadBlob(envelopePayload);
  try {
    const { inKeyHigh, inKeyLow, inputProof } = await dependencies.encryptKeyPair(keyHigh, keyLow);

    await dependencies.updateEnvironment({
      inKeyHigh,
      inKeyLow,
      inputProof,
      blobCid: newCid,
      expectedVersion: current.version,
    });
  } catch (commitError) {
    if (dependencies.unpinBlob && newCid !== current.blobCid) {
      try {
        await dependencies.unpinBlob(newCid);
      } catch (cleanupError) {
        const cleanupMessage =
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        console.warn(`Warning: failed to unpin orphaned blob ${newCid}: ${cleanupMessage}`);
      }
    }
    throw commitError;
  }

  // Write-skew guard: re-read active members right after commit so anyone
  // revoked during upload/encryption/commit is never re-granted access.
  const latestActiveMembers = await dependencies.getActiveMembers();
  const membersToRegrant = latestActiveMembers.filter(
    (member) => !excluded.has(member.toLowerCase()),
  );
>>>>>>> d83c75c (feat(cli): enforce atomic rotation, orphan GC, write-skew guard, and key checklist)

  const newVersion = current.version + 1n;
  try {
    await dependencies.batchGrantAccess(membersToRegrant);
  } catch (cause) {
    throw new PartialRotationError(
      `Environment updated to version ${newVersion}, but member regrant failed.`,
      newCid,
      newVersion,
      `fheenv rotate --env ${input.envName} --regrant-only`,
      cause,
    );
  }

  let unpinnedPrevious = false;
  let unpinWarning: string | undefined;
  if (
    input.unpinPrevious &&
    dependencies.unpinBlob &&
    current.blobCid &&
    current.blobCid !== newCid
  ) {
    try {
      await dependencies.unpinBlob(current.blobCid);
      unpinnedPrevious = true;
    } catch (unpinError) {
      const message = unpinError instanceof Error ? unpinError.message : String(unpinError);
      unpinWarning = `Failed to unpin previous blob ${current.blobCid}: ${message}`;
    }
  }

  return {
    previousCid: current.blobCid,
    newCid,
    previousVersion: current.version,
    newVersion,
    ciphertextSha256,
    membersRegranted: membersToRegrant,
    unpinnedPrevious,
    ...(unpinWarning !== undefined ? { unpinWarning } : {}),
    secretKeyNames,
  };
}

export async function regrantCurrentMembers(
  dependencies: Pick<RotationDependencies, "getActiveMembers" | "batchGrantAccess">,
): Promise<Address[]> {
  const members = await dependencies.getActiveMembers();
  await dependencies.batchGrantAccess(members);
  return members;
}
