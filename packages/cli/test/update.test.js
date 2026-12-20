const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseSha256Sums, verifyFileSha256 } = require("../src/commands/update");

describe("CLI self-update checksum verification", function () {
  it("parses standard and binary-mode SHA256SUMS entries", function () {
    const digestA = "a".repeat(64);
    const digestB = "b".repeat(64);
    const map = parseSha256Sums(`${digestA}  fheenv-linux-x64\n${digestB} *./fheenv-macos-arm64\n`);

    assert.equal(map.get("fheenv-linux-x64"), digestA);
    assert.equal(map.get("fheenv-macos-arm64"), digestB);
  });

  it("accepts matching files and rejects tampered files", function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fheenv-update-test-"));
    const file = path.join(dir, "binary");
    try {
      const contents = Buffer.from("fheenv-binary-payload");
      fs.writeFileSync(file, contents);
      const expected = crypto.createHash("sha256").update(contents).digest("hex");

      verifyFileSha256(file, expected);

      fs.writeFileSync(file, Buffer.from("tampered-payload"));
      assert.throws(() => verifyFileSha256(file, expected), /checksum mismatch/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
