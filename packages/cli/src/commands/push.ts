import fs from "fs";
import path from "path";
import chalk from "chalk";
import ora from "ora";
import { type Address } from "viem";
import { readProjectConfig, requireDeployedAtBlock } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { generateAesKeyNode, aesEncryptNode, splitAesKeyToUint128Node } from "../lib/aes-node";
import { uploadToIPFSNode } from "../lib/ipfs-node";
import {
  batchGrantAccess,
  getActiveMembers,
  getEnvironment,
  normalizeEnvName,
  updateEnvironment,
  type EnvironmentData,
  type InEuint128,
} from "../lib/contracts-node";
import {
  createFheClient,
  fheEncryptUint128,
  fheEncryptUint128Pair,
  toInEuint128,
} from "../lib/fhe-node";
import { PartialRotationError, grantMembersInBatches } from "../lib/rotation";
import { captureAnalytics } from "../lib/analytics";

export interface PushOptions {
  envFile?: string;
  envName?: string;
}

export interface PushInput {
  envName: string;
  envContent: string;
  signerAddress: Address;
}

export interface PushDependencies {
  getEnvironment(): Promise<Pick<EnvironmentData, "version">>;
  getActiveMembers(): Promise<Address[]>;
  generateAesKey(): Buffer;
  encryptBlob(content: string, key: Buffer): string;
  splitKey(key: Buffer): [bigint, bigint];
  uploadBlob(blob: string): Promise<string>;
  encryptKeyHalf?(value: bigint): Promise<InEuint128>;
  encryptKeyPair?(high: bigint, low: bigint): Promise<[InEuint128, InEuint128]>;
  updateEnvironment(params: {
    inKeyHigh: InEuint128;
    inKeyLow: InEuint128;
    blobCid: string;
    expectedVersion: bigint;
  }): Promise<void>;
  batchGrantAccess(members: Address[]): Promise<void>;
  onProgress?(stage: string): void;
}

export interface PushResult {
  blobCid: string;
  previousVersion: bigint;
  newVersion: bigint;
  membersRegranted: Address[];
}

export async function pushEnvironment(
  input: PushInput,
  dependencies: PushDependencies,
): Promise<PushResult> {
  const envName = normalizeEnvName(input.envName);

  // 1. Fetch current environment version for optimistic concurrency
  dependencies.onProgress?.("Fetching current environment version...");
  let currentVersion = 0n;
  try {
    const envData = await dependencies.getEnvironment();
    currentVersion = envData.version;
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
  const [keyHigh, keyLow] = dependencies.splitKey(aesKey);

  // 4. Upload encrypted blob to IPFS
  dependencies.onProgress?.("Uploading encrypted blob to IPFS...");
  const blobCid = await dependencies.uploadBlob(encryptedBlob);

  // 5. FHE-encrypt both AES key halves in a single batched SDK call when available
  dependencies.onProgress?.("FHE-encrypting AES key via threshold network...");
  const [inKeyHigh, inKeyLow] = dependencies.encryptKeyPair
    ? await dependencies.encryptKeyPair(keyHigh, keyLow)
    : dependencies.encryptKeyHalf
      ? await Promise.all([
          dependencies.encryptKeyHalf(keyHigh),
          dependencies.encryptKeyHalf(keyLow),
        ])
      : (() => {
          throw new Error("encryptKeyPair or encryptKeyHalf dependency is required.");
        })();

  // 6. Write to chain
  dependencies.onProgress?.("Writing encrypted environment to chain...");
  await dependencies.updateEnvironment({
    inKeyHigh,
    inKeyLow,
    blobCid,
    expectedVersion: currentVersion,
  });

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

  return {
    blobCid,
    previousVersion: currentVersion,
    newVersion,
    membersRegranted: membersToRegrant,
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
            encryptKeyPair: async (high, low) => {
              const [encHigh, encLow] = await fheEncryptUint128Pair(
                fheClient,
                high,
                low,
                context.signer.address,
                config.chainId,
              );
              return [toInEuint128(encHigh), toInEuint128(encLow)];
            },
            encryptKeyHalf: async (value) =>
              toInEuint128(
                await fheEncryptUint128(fheClient, value, context.signer.address, config.chainId),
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
