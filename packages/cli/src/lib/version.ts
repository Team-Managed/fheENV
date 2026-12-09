import fs from "fs";
import path from "path";

function readPackageVersion(): string {
  try {
    const packagePath = path.resolve(__dirname, "../../package.json");
    const parsed = JSON.parse(fs.readFileSync(packagePath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "0.5.0";
  } catch {
    return "0.5.0";
  }
}

export const CLI_VERSION = readPackageVersion();
