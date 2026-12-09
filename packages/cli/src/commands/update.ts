import * as crypto from "crypto";
import * as fs from "fs";
import * as https from "https";
import * as path from "path";
import chalk from "chalk";
import ora from "ora";
import { CLI_VERSION } from "../lib/version";

const REPO = "Team-Managed/fheENV";

// ── Platform / arch detection ─────────────────────────────────────────────────

function getAssetName(): string {
  const plat = process.platform;
  const arch = process.arch; // "x64" or "arm64" (correct even under Rosetta)

  if (plat === "darwin") {
    return arch === "arm64" ? "fheenv-macos-arm64" : "fheenv-macos-x64";
  }
  if (plat === "linux") {
    return arch === "arm64" ? "fheenv-linux-arm64" : "fheenv-linux-x64";
  }
  if (plat === "win32") {
    return "fheenv-windows-x64.exe";
  }
  throw new Error(`Unsupported platform: ${plat}/${arch}`);
}

// ── Checksum helpers ──────────────────────────────────────────────────────────

export function parseSha256Sums(content: string): Map<string, string> {
  const checksums = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const filename = path.posix.basename(match[2].trim());
    checksums.set(filename, digest);
  }
  return checksums;
}

export function verifyFileSha256(filePath: string, expectedHex: string): void {
  const normalizedExpected = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    throw new Error(`Invalid expected SHA-256 digest: ${expectedHex}`);
  }
  const actualHex = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  const expectedBuf = Buffer.from(normalizedExpected, "hex");
  const actualBuf = Buffer.from(actualHex, "hex");
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(
      `SHA-256 checksum mismatch (expected ${normalizedExpected}, got ${actualHex}).`,
    );
  }
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

type GithubRelease = {
  tag_name: string;
  assets: Array<{ name: string; browser_download_url: string }>;
};

function fetchText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": "fheenv-cli", Accept: "application/json" } }, (res) => {
        if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location) {
          return fetchText(res.headers.location).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        }
        let buf = "";
        res.on("data", (c: Buffer) => (buf += c.toString("utf8")));
        res.on("end", () => resolve(buf));
        res.on("error", reject);
      })
      .on("error", reject);
  });
}

async function fetchJson(url: string): Promise<unknown> {
  return JSON.parse(await fetchText(url));
}

function downloadFile(url: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const follow = (u: string) => {
      https
        .get(u, { headers: { "User-Agent": "fheenv-cli" } }, (res) => {
          if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location) {
            return follow(res.headers.location);
          }
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode} downloading ${u}`));
          }
          const file = fs.createWriteStream(dest, { mode: 0o755 });
          res.pipe(file);
          file.on("finish", () => file.close(() => resolve()));
          file.on("error", (err) => {
            fs.unlink(dest, () => reject(err));
          });
        })
        .on("error", reject);
    };
    follow(url);
  });
}

// ── Atomic self-replace ───────────────────────────────────────────────────────

function replaceBinary(tmpPath: string, targetPath: string): void {
  if (process.platform === "win32") {
    // Windows: can't delete a running exe, but CAN rename it away
    const oldPath = targetPath + ".old";
    try {
      fs.unlinkSync(oldPath);
    } catch {
      /* ignore */
    }
    fs.renameSync(targetPath, oldPath);
    fs.renameSync(tmpPath, targetPath);
    // Leave the .old file; it'll be cleaned up on the next update
  } else {
    // macOS / Linux: rename is atomic and works over a running binary
    fs.renameSync(tmpPath, targetPath);
    fs.chmodSync(targetPath, 0o755);
  }
}

// ── Windows: patch PowerShell profiles + Git Bash rc ─────────────────────────
// VS Code's integrated terminal inherits VS Code's environment at launch time.
// Writing to the Windows User PATH registry doesn't help for already-open VS Code
// windows. Patching the shell profile files ($PROFILE / .bashrc) makes the PATH
// available every time those terminals start a new session — including inside VS Code.

function patchWindowsProfiles(installDir: string): void {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  if (!home) return;
  const psLine = `$env:PATH = "${installDir};$env:PATH"`;
  const psMarker = "# fheenv";

  // PowerShell profiles (Windows PowerShell 5 and PowerShell 7)
  const psProfiles = [
    path.join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
    path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
  ];

  for (const prof of psProfiles) {
    try {
      fs.mkdirSync(path.dirname(prof), { recursive: true });
      const existing = fs.existsSync(prof) ? fs.readFileSync(prof, "utf8") : "";
      if (!existing.includes(installDir)) {
        fs.appendFileSync(prof, `\n${psMarker}\n${psLine}\n`);
      }
    } catch {
      /* non-fatal */
    }
  }

  // Git Bash / Git-for-Windows: ~ maps to %USERPROFILE%
  const bashLine = `export PATH="$HOME/.fheenv/bin:$PATH"`;
  const bashMarker = "# fheenv";
  const bashFiles = [path.join(home, ".bashrc"), path.join(home, ".bash_profile")];

  for (const f of bashFiles) {
    try {
      if (!fs.existsSync(f)) continue;
      const existing = fs.readFileSync(f, "utf8");
      if (!existing.includes(".fheenv/bin")) {
        fs.appendFileSync(f, `\n${bashMarker}\n${bashLine}\n`);
      }
    } catch {
      /* non-fatal */
    }
  }
}

// ── Command ───────────────────────────────────────────────────────────────────

export async function updateCommand(): Promise<void> {
  // Safety: don't overwrite the Node.js binary when running in dev mode
  // @yao-pkg/pkg (and the original pkg) sets process.pkg on the process object
  const isPkg = !!(process as NodeJS.Process & { pkg?: unknown }).pkg;
  if (!isPkg) {
    console.log(
      chalk.yellow(
        "⚠  Running from source / npm link — skipping binary self-update.\n" +
          "   Run `pnpm run build && npm link` to update your dev install.",
      ),
    );
    return;
  }

  const spinner = ora("Checking for updates…").start();

  let release: GithubRelease;
  try {
    release = (await fetchJson(
      `https://api.github.com/repos/${REPO}/releases/latest`,
    )) as GithubRelease;
  } catch (err) {
    spinner.fail(chalk.red(`Could not reach GitHub: ${(err as Error).message}`));
    process.exit(1);
  }

  const latestTag = release.tag_name; // e.g. "v0.2.0"
  const latestVersion = latestTag.replace(/^v/, "");

  if (latestVersion === CLI_VERSION) {
    spinner.succeed(chalk.green(`Already up to date — ${chalk.bold(latestTag)}`));
    return;
  }

  spinner.text =
    `Update available: ${chalk.yellow(`v${CLI_VERSION}`)} → ` +
    `${chalk.green(latestTag)}. Downloading…`;

  let assetName: string;
  try {
    assetName = getAssetName();
  } catch (err) {
    spinner.fail(chalk.red((err as Error).message));
    process.exit(1);
  }

  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) {
    spinner.fail(
      chalk.red(
        `No binary found for ${chalk.bold(assetName)} in release ${latestTag}.\n` +
          `  Available assets: ${release.assets.map((a) => a.name).join(", ")}`,
      ),
    );
    process.exit(1);
  }

  const checksumsAsset = release.assets.find((a) => a.name === "SHA256SUMS");
  if (!checksumsAsset) {
    spinner.fail(
      chalk.red(`Release ${latestTag} is missing SHA256SUMS; refusing unverified binary update.`),
    );
    process.exit(1);
  }

  let expectedSha: string | undefined;
  try {
    const checksumsText = await fetchText(checksumsAsset.browser_download_url);
    expectedSha = parseSha256Sums(checksumsText).get(assetName);
  } catch (err) {
    spinner.fail(chalk.red(`Failed to fetch SHA256SUMS: ${(err as Error).message}`));
    process.exit(1);
  }
  if (!expectedSha) {
    spinner.fail(chalk.red(`SHA256SUMS in release ${latestTag} has no entry for ${assetName}.`));
    process.exit(1);
  }

  // Stage in the same directory as the target binary so renameSync stays atomic on the same filesystem.
  const tmpPath = path.join(
    path.dirname(process.execPath),
    `.fheenv-update-${process.pid}-${Date.now()}`,
  );
  try {
    await downloadFile(asset.browser_download_url, tmpPath);
    verifyFileSha256(tmpPath, expectedSha);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    spinner.fail(chalk.red(`Download or checksum verification failed: ${(err as Error).message}`));
    process.exit(1);
  }

  try {
    replaceBinary(tmpPath, process.execPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    spinner.fail(
      chalk.red(
        `Could not replace binary: ${(err as Error).message}\n` + `  Try: sudo fheenv update`,
      ),
    );
    process.exit(1);
  }

  // On Windows, also patch PS profiles + Git Bash rc so VS Code terminals
  // pick up the PATH without needing a full VS Code restart.
  if (process.platform === "win32") {
    patchWindowsProfiles(path.dirname(process.execPath));
  }

  spinner.succeed(chalk.green(`✓ Updated to ${chalk.bold(latestTag)}!`));

  if (process.platform === "win32") {
    console.log(
      chalk.yellow(
        "\n⚠  If you're running inside VS Code, close and reopen VS Code\n" +
          "   to pick up the new binary (VS Code caches its environment at launch).\n" +
          "   New standalone PowerShell / cmd windows work immediately.",
      ),
    );
  } else {
    console.log(chalk.dim("  Open a new terminal to use the new version."));
  }
}
