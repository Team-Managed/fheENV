import { spawn } from "child_process";
import ora from "ora";
import { type Address } from "viem";
import { readProjectConfig } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { aesDecryptNode, joinUint128ToAesKeyNode } from "../lib/aes-node";
import { fetchFromIPFSNode } from "../lib/ipfs-node";
import { getEnvironment, normalizeEnvName, type EnvironmentData } from "../lib/contracts-node";
import { createFheClient, fheDecryptUint128Pair } from "../lib/fhe-node";
import { parseEnvNode } from "../lib/env-parser-node";

export interface RunOptions {
  envName?: string;
  command: string[];
}

export interface SpawnResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface RunEnvDependencies {
  getEnvironment(): Promise<Pick<EnvironmentData, "aesKeyHigh" | "aesKeyLow" | "blobCid">>;
  decryptKeyPair(highHandle: bigint, lowHandle: bigint): Promise<[bigint, bigint]>;
  joinKey(high: bigint, low: bigint): Buffer;
  fetchBlob(cid: string): Promise<string>;
  decryptBlob(blob: string, key: Buffer): string;
  onProgress?(stage: string): void;
}

export async function fetchRunEnv(
  envName: string,
  dependencies: RunEnvDependencies,
): Promise<Record<string, string>> {
  const normalizedEnv = normalizeEnvName(envName);

  dependencies.onProgress?.("Reading environment from chain...");
  const envData = await dependencies.getEnvironment();
  if (!envData.blobCid) {
    throw new Error(`Environment "${normalizedEnv}" has not been pushed yet.`);
  }

  dependencies.onProgress?.("Decrypting AES key via threshold network...");
  const [keyHigh, keyLow] = await dependencies.decryptKeyPair(
    envData.aesKeyHigh,
    envData.aesKeyLow,
  );
  const aesKey = dependencies.joinKey(keyHigh, keyLow);

  dependencies.onProgress?.("Fetching and decrypting env blob...");
  const encryptedBlob = await dependencies.fetchBlob(envData.blobCid);
  const envContent = dependencies.decryptBlob(encryptedBlob, aesKey);

  // Parse env vars — NEVER write to disk
  return parseEnvNode(envContent);
}

export function spawnAndWait(command: string[], env: NodeJS.ProcessEnv): Promise<SpawnResult> {
  if (command.length === 0) {
    return Promise.reject(new Error("No command provided."));
  }
  const [cmd, ...args] = command;

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env,
      stdio: "inherit",
      shell: false,
    });

    const signals: NodeJS.Signals[] =
      process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
    const handlers = new Map<NodeJS.Signals, () => void>();

    const cleanup = () => {
      for (const [sig, handler] of handlers) {
        process.removeListener(sig, handler);
      }
      handlers.clear();
    };

    for (const sig of signals) {
      const handler = () => {
        try {
          child.kill(sig);
        } catch {
          // Child may have already exited.
        }
      };
      handlers.set(sig, handler);
      process.on(sig, handler);
    }

    child.once("error", (err) => {
      cleanup();
      reject(new Error(`fheenv run: failed to start process: ${err.message}`));
    });

    child.once("exit", (code, signal) => {
      cleanup();
      resolve({ code, signal });
    });
  });
}

export async function runCommand(opts: RunOptions): Promise<void> {
  if (opts.command.length === 0) {
    throw new Error("No command provided. Usage: fheenv run -- <command> [args...]");
  }

  const config = readProjectConfig();
  const envName = normalizeEnvName(opts.envName ?? "production");

  const spinner = ora(`Fetching env "${envName}" for run...`).start();
  let envVars: Record<string, string>;
  try {
    envVars = await withCommandContext(
      () => createCommandContext(config),
      async (context) => {
        const { publicClient } = context;
        const walletClient = context.signer.walletClient;
        const registryAddress = config.registryAddress as Address;
        const projectId = BigInt(config.projectId);
        const fheClient = await createFheClient(config.chainId, publicClient, walletClient);

        return fetchRunEnv(envName, {
          getEnvironment: () => getEnvironment(registryAddress, projectId, envName, publicClient),
          decryptKeyPair: (highHandle, lowHandle) =>
            fheDecryptUint128Pair(fheClient, highHandle, lowHandle, config.chainId),
          joinKey: joinUint128ToAesKeyNode,
          fetchBlob: fetchFromIPFSNode,
          decryptBlob: aesDecryptNode,
          onProgress: (stage) => {
            spinner.text = stage;
          },
        });
      },
    );
    spinner.stop();
  } catch (err) {
    spinner.fail("Run setup failed");
    throw err;
  }

  // Signer session is closed before spawning the long-lived child process.
  const childEnv = { ...process.env, ...envVars };
  const result = await spawnAndWait(opts.command, childEnv);
  if (result.signal) {
    process.kill(process.pid, result.signal);
  } else {
    process.exit(result.code ?? 0);
  }
}
