import fs from "fs";
import path from "path";
import chalk from "chalk";
import ora from "ora";
import { type Address } from "viem";
import { writeProjectConfig } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { type FheEnvConfigV2, type SignerConfig, validateConfigV2 } from "../lib/config-v2";
import { type SecurityMode } from "../lib/credential-types";
import { createProject, normalizeEnvName } from "../lib/contracts-node";
import { captureAnalytics, enableAnalytics } from "../lib/analytics";

export interface InitOptions {
  name: string;
  registry: string;
  rpcUrl: string;
  chainId: number;
  storageCredential: string;
  signer: SignerConfig;
  securityMode: SecurityMode;
  envName?: string;
  analytics?: boolean;
}

export interface InitDependencies {
  verifyStorageCredential(): Promise<unknown>;
  createProject(name: string): Promise<bigint>;
  getBlockNumber(): Promise<bigint>;
  signerAddress: Address;
  writeConfig(config: FheEnvConfigV2): void;
}

export function pinInteractiveSignerAddress(signer: SignerConfig, address: Address): SignerConfig {
  return signer.type === "walletconnect" || signer.type === "ledger"
    ? { ...signer, expectedAddress: address }
    : signer;
}

export async function initProject(
  opts: InitOptions,
  dependencies: InitDependencies,
): Promise<{ projectId: bigint; config: FheEnvConfigV2 }> {
  const provisionalConfig = validateConfigV2({
    version: 2,
    projectId: 0,
    registryAddress: opts.registry,
    rpc: { url: opts.rpcUrl },
    chainId: opts.chainId,
    securityMode: opts.securityMode,
    signer: opts.signer,
    storage: {
      provider: "pinata",
      credentialRef: opts.storageCredential,
    },
  });

  await dependencies.verifyStorageCredential();
  const projectId = await dependencies.createProject(opts.name);
  const deployedAtBlock = await dependencies.getBlockNumber();
  const signer = pinInteractiveSignerAddress(provisionalConfig.signer, dependencies.signerAddress);

  const finalConfig = validateConfigV2({
    ...provisionalConfig,
    signer,
    projectId: Number(projectId),
    deployedAtBlock: Number(deployedAtBlock),
  });
  dependencies.writeConfig(finalConfig);

  return { projectId, config: finalConfig };
}

export async function initCommand(opts: InitOptions): Promise<void> {
  const configPath = path.resolve(process.cwd(), ".fheenv.json");
  if (fs.existsSync(configPath)) {
    throw new Error(".fheenv.json already exists. Remove it to re-initialize.");
  }
  if (opts.analytics) enableAnalytics();

  const provisionalConfig = validateConfigV2({
    version: 2,
    projectId: 0,
    registryAddress: opts.registry,
    rpc: { url: opts.rpcUrl },
    chainId: opts.chainId,
    securityMode: opts.securityMode,
    signer: opts.signer,
    storage: {
      provider: "pinata",
      credentialRef: opts.storageCredential,
    },
  });

  const spinner = ora(`Creating project "${opts.name}" on-chain...`).start();
  try {
    await withCommandContext(
      () => createCommandContext(provisionalConfig),
      async (context) => {
        const { projectId } = await initProject(opts, {
          verifyStorageCredential: () => context.credentials.storage(),
          createProject: (name) =>
            createProject(
              opts.registry as Address,
              name,
              context.signer.walletClient,
              context.publicClient,
            ),
          getBlockNumber: () => context.publicClient.getBlockNumber(),
          signerAddress: context.signer.address,
          writeConfig: writeProjectConfig,
        });

        spinner.succeed(chalk.green(`Project created! ID: ${projectId}`));
        await captureAnalytics("cli_initialized", { success: true });
        await captureAnalytics("project_created", { success: true });
        console.log(chalk.cyan("  .fheenv.json written to current directory."));
        if (opts.envName) {
          console.log(chalk.dim(`  Next: fheenv push --env ${normalizeEnvName(opts.envName)}`));
        } else {
          console.log(chalk.dim("  Next: fheenv push"));
        }
      },
    );
  } catch (err) {
    spinner.fail("Failed to create project");
    throw err;
  }
}
