import fs from "fs";
import path from "path";
import chalk from "chalk";
import ora from "ora";
import { type Address } from "viem";
import { readProjectConfig } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { aesDecryptNode, joinUint128ToAesKeyNode } from "../lib/aes-node";
import { fetchFromIPFSNode } from "../lib/ipfs-node";
import { unwrapBlobEnvelope } from "../lib/blob-envelope";
import {
  getEnvironment,
  hasAccess,
  normalizeEnvName,
  type EnvironmentData,
} from "../lib/contracts-node";
import { createFheClient, fheDecryptUint128Pair } from "../lib/fhe-node";
import { captureAnalytics } from "../lib/analytics";

export interface PullOptions {
  envName?: string;
  output?: string;
}

export interface PullInput {
  envName: string;
  outPath: string;
}

export interface PullDependencies {
  /**
   * UX preflight check only — not a cryptographic boundary.
   */
  hasAccess?(): Promise<boolean>;
  getEnvironment(): Promise<
    Pick<EnvironmentData, "aesKeyHigh" | "aesKeyLow" | "blobCid" | "version" | "updatedAt">
  >;
  decryptKeyPair(highHandle: bigint, lowHandle: bigint): Promise<[bigint, bigint]>;
  joinKey(high: bigint, low: bigint): Buffer;
  fetchBlob(cid: string): Promise<string>;
  decryptBlob(blob: string, key: Buffer): string;
  writeOutput(outPath: string, content: string): void;
  onProgress?(stage: string): void;
}

export interface PullResult {
  envName: string;
  outPath: string;
  version: bigint;
  updatedAt: bigint;
}

export async function pullEnvironment(
  input: PullInput,
  dependencies: PullDependencies,
): Promise<PullResult> {
  const envName = normalizeEnvName(input.envName);

  if (dependencies.hasAccess) {
    dependencies.onProgress?.("Checking on-chain access...");
    const allowed = await dependencies.hasAccess();
    if (!allowed) {
      throw new Error(
        `Access denied for environment "${envName}". Your address is not marked active on-chain.`,
      );
    }
  }

  dependencies.onProgress?.("Reading environment from chain...");
  const envData = await dependencies.getEnvironment();
  if (!envData.blobCid) {
    throw new Error(`Environment "${envName}" has not been pushed yet.`);
  }

  dependencies.onProgress?.("Decrypting AES key via threshold network (requires permit)...");
  const [keyHigh, keyLow] = await dependencies.decryptKeyPair(
    envData.aesKeyHigh,
    envData.aesKeyLow,
  );
  const aesKey = dependencies.joinKey(keyHigh, keyLow);

  dependencies.onProgress?.("Fetching and decrypting env blob from IPFS...");
  const rawBlob = await dependencies.fetchBlob(envData.blobCid);
  const { ciphertext } = unwrapBlobEnvelope(rawBlob);
  const envContent = dependencies.decryptBlob(ciphertext, aesKey);

  dependencies.writeOutput(input.outPath, envContent);

  return {
    envName,
    outPath: input.outPath,
    version: envData.version,
    updatedAt: envData.updatedAt,
  };
}

export async function pullCommand(opts: PullOptions = {}): Promise<void> {
  const config = readProjectConfig();
  const envName = normalizeEnvName(opts.envName ?? "production");
  const outFile = opts.output ?? ".env.local";
  const outPath = path.resolve(process.cwd(), outFile);

  const spinner = ora(`Pulling env "${envName}"...`).start();
  try {
    await withCommandContext(
      () => createCommandContext(config),
      async (context) => {
        const { publicClient } = context;
        const walletClient = context.signer.walletClient;
        const registryAddress = config.registryAddress as Address;
        const projectId = BigInt(config.projectId);
        const fheClient = await createFheClient(config.chainId, publicClient, walletClient);

        const result = await pullEnvironment(
          { envName, outPath },
          {
            hasAccess: () =>
              hasAccess(registryAddress, projectId, envName, context.signer.address, publicClient),
            getEnvironment: () => getEnvironment(registryAddress, projectId, envName, publicClient),
            decryptKeyPair: (highHandle, lowHandle) =>
              fheDecryptUint128Pair(fheClient, highHandle, lowHandle, config.chainId),
            joinKey: joinUint128ToAesKeyNode,
            fetchBlob: fetchFromIPFSNode,
            decryptBlob: aesDecryptNode,
            writeOutput: (targetPath, content) =>
              fs.writeFileSync(targetPath, content, { mode: 0o600 }),
            onProgress: (stage) => {
              spinner.text = stage;
            },
          },
        );

        spinner.succeed(chalk.green(`Decrypted env written to ${outFile} (permissions: 0600)`));
        await captureAnalytics("environment_pulled", { success: true });
        console.log(
          chalk.dim(
            `  Version: ${result.version} | Updated: ${new Date(
              Number(result.updatedAt) * 1000,
            ).toISOString()}`,
          ),
        );
      },
    );
  } catch (err) {
    spinner.fail("Pull failed");
    throw err;
  }
}
