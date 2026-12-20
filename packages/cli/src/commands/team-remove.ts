import chalk from "chalk";
import ora from "ora";
import { type Address } from "viem";
import { readProjectConfig } from "../lib/config";
import { createCommandContext, withCommandContext } from "../lib/command-context";
import { normalizeEnvName, revokeAccess } from "../lib/contracts-node";
import { rotateCommand } from "./rotate";
import { appendAuditEvent } from "../lib/audit";
import { captureAnalytics } from "../lib/analytics";
import { errorWithCause } from "../lib/errors";
import { PartialRotationError } from "../lib/rotation";

export interface TeamRemoveOptions {
  envName?: string;
  envFile?: string;
  member: string;
  noRotate?: boolean;
}

export interface TeamRemoveDependencies {
  revoke(): Promise<void>;
  rotate(options: {
    envName: string;
    envFile?: string;
    excludeMembers: Address[];
    unpinPrevious: boolean;
  }): Promise<unknown>;
}

export interface TeamRemoveResult {
  rotationSkipped: boolean;
}

export async function removeMemberAndRotate(
  opts: TeamRemoveOptions,
  dependencies: TeamRemoveDependencies,
): Promise<TeamRemoveResult> {
  if (!opts.member.match(/^0x[0-9a-fA-F]{40}$/)) {
    throw new Error(`Invalid Ethereum address: ${opts.member}`);
  }

  const envName = normalizeEnvName(opts.envName ?? "production");
  await dependencies.revoke();
  if (opts.noRotate) return { rotationSkipped: true };

  try {
    await dependencies.rotate({
      envName,
      envFile: opts.envFile,
      excludeMembers: [opts.member as Address],
      unpinPrevious: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const fileFlag = opts.envFile ? ` --file ${opts.envFile}` : "";
    const recoveryCommand =
      error instanceof PartialRotationError
        ? error.recoveryCommand
        : `fheenv rotate --env ${envName}${fileFlag}`;
    throw errorWithCause(
      `Member revoked but rotation failed: ${message}\nRecovery: ${recoveryCommand}`,
      error,
    );
  }

  return { rotationSkipped: false };
}

export async function teamRemoveCommand(opts: TeamRemoveOptions): Promise<void> {
  const config = readProjectConfig();
  const envName = normalizeEnvName(opts.envName ?? "production");
  const spinner = ora(`Revoking access for ${opts.member}...`).start();
  let revoked = false;
  let memberAuditAttempted = false;

  try {
    const result = await withCommandContext(
      () => createCommandContext(config),
      async (context) =>
        removeMemberAndRotate(opts, {
          revoke: async () => {
            await revokeAccess(
              config.registryAddress as Address,
              BigInt(config.projectId),
              envName,
              opts.member as Address,
              context.signer.walletClient,
              context.publicClient,
            );
            revoked = true;
            spinner.succeed(
              chalk.yellow(`Access revoked for ${opts.member} from env "${envName}"`),
            );
          },
          rotate: async (options) => {
            // Release USB/WalletConnect resources before the rotation command
            // creates its own context. close() is idempotent.
            await context.close();
            return rotateCommand({ ...options, trigger: "team_remove" });
          },
        }),
    );

    memberAuditAttempted = true;
    appendAuditEvent({
      action: "member_revoked",
      projectId: String(config.projectId),
      environment: envName,
      target: opts.member,
      status: "success",
      trigger: "team_remove",
    });
    await captureAnalytics("member_removed", { success: true });

    if (result.rotationSkipped) {
      appendAuditEvent({
        action: "rotation_skipped",
        projectId: String(config.projectId),
        environment: envName,
        target: opts.member,
        status: "skipped",
        trigger: "team_remove",
      });
      console.warn(
        chalk.bgYellow.black.bold(
          " Rotation skipped explicitly: the removed member retains access to current ciphertext handles. ",
        ),
      );
      const fileFlag = opts.envFile ? ` --file ${opts.envFile}` : "";
      console.warn(chalk.yellow(`Run: fheenv rotate --env ${envName}${fileFlag}`));
      return;
    }

    console.log(
      chalk.green(
        `✓ Member removal complete: ${opts.member} was revoked and "${envName}" was rotated.`,
      ),
    );
  } catch (error) {
    if (spinner.isSpinning) spinner.fail("Member removal failed");
    if (revoked && !memberAuditAttempted) {
      try {
        appendAuditEvent({
          action: "member_revoked",
          projectId: String(config.projectId),
          environment: envName,
          target: opts.member,
          status: "success",
          trigger: "team_remove",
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
