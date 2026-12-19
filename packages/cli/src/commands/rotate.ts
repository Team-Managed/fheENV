import fs from "fs";
import path from "path";
import chalk from "chalk";
import ora from "ora";
import type { Address } from "viem";
import { readProjectConfig, requireDeployedAtBlock } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import {
  aesDecryptNode,
  aesEncryptNode,
  generateAesKeyNode,
  joinUint128ToAesKeyNode,
  splitAesKeyToUint128Node,
} from "../lib/aes-node";
import { fetchFromIPFSNode, unpinFromIPFSNode, uploadToIPFSNode } from "../lib/ipfs-node";
import { unwrapBlobEnvelope } from "../lib/blob-envelope";
import {
  getEnvironment,
  normalizeEnvName,
  updateEnvironment,
  batchGrantAccess,
  getActiveMembers,
} from "../lib/contracts-node";
import { createFheClient, fheDecryptUint128Pair, fheEncryptUint128Pair } from "../lib/fhe-node";
import {
  PartialRotationError,
  grantMembersInBatches,
  regrantCurrentMembers,
  rotateEnvironment,
  type RotationResult,
} from "../lib/rotation";
import { appendAuditEvent, type AuditEvent } from "../lib/audit";
import { captureAnalytics } from "../lib/analytics";
import { errorWithCause } from "../lib/errors";

export interface RotateOptions {
  envName?: string;
  envFile?: string;
  regrantOnly?: boolean;
  excludeMembers?: Address[];
  trigger?: AuditEvent["trigger"];
  unpinPrevious?: boolean;
}

export async function rotateCommand(opts: RotateOptions = {}): Promise<RotationResult | void> {
  const config = readProjectConfig();
  const envName = normalizeEnvName(opts.envName ?? "production");
  const spinner = ora(`Rotating AES key for env "${envName}"...`).start();
  let completedResult: RotationResult | undefined;

  try {
    return await withCommandContext(
      () => createCommandContext(config),
      async (context) => {
        const { publicClient } = context;
        const walletClient = context.signer.walletClient;
        const registryAddress = config.registryAddress as Address;
        const projectId = BigInt(config.projectId);
        const getMembers = () =>
          getActiveMembers(
            registryAddress,
            projectId,
            envName,
            publicClient,
            requireDeployedAtBlock(config),
          );
        const grantMembers = (members: Address[]) =>
          grantMembersInBatches(members, (batch) =>
            batchGrantAccess(
              registryAddress,
              projectId,
              envName,
              batch,
              walletClient,
              publicClient,
            ),
          );

        if (opts.regrantOnly) {
          spinner.text = "Regranting current members on the latest FHE handles...";
          const members = await regrantCurrentMembers({
            getActiveMembers: getMembers,
            batchGrantAccess: grantMembers,
          });
          spinner.succeed(
            chalk.green(
              `Regrant complete for "${envName}" (${members.length} member${members.length === 1 ? "" : "s"})`,
            ),
          );
          return;
        }

        let envContent: string | undefined;
        if (opts.envFile !== undefined) {
          const envFilePath = path.resolve(process.cwd(), opts.envFile);
          if (!fs.existsSync(envFilePath)) {
            throw new Error(
              `Env file not found: ${envFilePath}\n  Tip: omit --file to decrypt and rotate in memory, or provide a valid path with --file <path>`,
            );
          }
          envContent = fs.readFileSync(envFilePath, "utf-8");
        }
        const storageCredential = await context.credentials.storage();
        const fheClient = await createFheClient(config.chainId, publicClient, walletClient);

        const result = await rotateEnvironment(
          {
            envName,
            envContent,
            excludeMembers: opts.excludeMembers,
            unpinPrevious: opts.unpinPrevious ?? opts.trigger === "team_remove",
          },
          {
            getEnvironment: () => getEnvironment(registryAddress, projectId, envName, publicClient),
            decryptCurrentEnv: async (current) => {
              if (current.aesKeyHigh === undefined || current.aesKeyLow === undefined) {
                throw new Error(
                  "Current environment ciphertext handles are unavailable for in-memory rotation.",
                );
              }
              spinner.text = "Decrypting current environment in memory for rotation...";
              const [keyHigh, keyLow] = await fheDecryptUint128Pair(
                fheClient,
                current.aesKeyHigh,
                current.aesKeyLow,
                config.chainId,
              );
              const aesKey = joinUint128ToAesKeyNode(keyHigh, keyLow);
              const rawBlob = await fetchFromIPFSNode(current.blobCid);
              const { ciphertext } = unwrapBlobEnvelope(rawBlob);
              return aesDecryptNode(ciphertext, aesKey);
            },
            getActiveMembers: getMembers,
            generateAesKey: generateAesKeyNode,
            encryptBlob: aesEncryptNode,
            splitKey: splitAesKeyToUint128Node,
            uploadBlob: (blob) => uploadToIPFSNode(blob, envName, storageCredential),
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
            batchGrantAccess: grantMembers,
          },
        );
        completedResult = result;
        await captureAnalytics("rotation_completed", { success: true });

        spinner.succeed(chalk.green(`Rotation complete for "${envName}" (v${result.newVersion})`));
        appendAuditEvent({
          action: "rotation_completed",
          projectId: String(config.projectId),
          environment: envName,
          previousVersion: String(result.previousVersion),
          newVersion: String(result.newVersion),
          status: "success",
          trigger: opts.trigger ?? "manual",
        });
        console.log(chalk.dim(`  New IPFS CID : ${result.newCid}`));
        console.log(
          chalk.dim(
            `  Members re-granted : ${
              result.membersRegranted.length > 0 ? result.membersRegranted.join(", ") : "none"
            }`,
          ),
        );
        if (result.unpinWarning) {
          console.warn(chalk.yellow(`  Warning: ${result.unpinWarning}`));
        }
        if (opts.trigger === "team_remove" && result.secretKeyNames.length > 0) {
          console.warn(
            chalk.yellow(
              "\n  Post-revoke checklist — rotate these upstream secret values at their providers:",
            ),
          );
          for (const keyName of result.secretKeyNames) {
            console.warn(chalk.yellow(`    - ${keyName}`));
          }
        }
        return result;
      },
    );
  } catch (error) {
    if (completedResult) {
      spinner.fail("Rotation completed, but the local audit write failed");
      throw error;
    }
    await captureAnalytics("rotation_failed", { success: false });
    spinner.fail("Rotation failed");
    if (error instanceof PartialRotationError) {
      console.error(chalk.red(`  Recovery required: ${error.recoveryCommand}`));
      try {
        appendAuditEvent({
          action: "rotation_failed",
          projectId: String(config.projectId),
          environment: envName,
          newVersion: String(error.newVersion),
          status: "partial",
          trigger: opts.trigger ?? "manual",
        });
      } catch (auditError) {
        const auditMessage = auditError instanceof Error ? auditError.message : String(auditError);
        throw errorWithCause(`${error.message}\n${auditMessage}`, error);
      }
    } else {
      try {
        appendAuditEvent({
          action: "rotation_failed",
          projectId: String(config.projectId),
          environment: envName,
          status: "failed",
          trigger: opts.trigger ?? "manual",
        });
      } catch (auditError) {
        const operationMessage = error instanceof Error ? error.message : String(error);
        const auditMessage = auditError instanceof Error ? auditError.message : String(auditError);
        throw errorWithCause(`${operationMessage}\n${auditMessage}`, error);
      }
    }
    throw error;
  }
}
