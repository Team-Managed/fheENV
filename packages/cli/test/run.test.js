const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout } = require("node:timers");
const { fetchRunEnv, spawnAndWait } = require("../src/commands/run");
const {
  aesDecryptNode,
  aesEncryptNode,
  generateAesKeyNode,
  joinUint128ToAesKeyNode,
  splitAesKeyToUint128Node,
} = require("../src/lib/aes-node");

describe("run command signal handling and env fetching", function () {
  it("decrypts and parses multiline secrets in memory", async function () {
    const aesKey = generateAesKeyNode();
    const [keyHigh, keyLow] = splitAesKeyToUint128Node(aesKey);
    const encryptedBlob = aesEncryptNode('DB_PASS="a #b"\nCERT="line1\nline2"\n', aesKey);

    const parsed = await fetchRunEnv("  Production ", {
      getEnvironment: async () => ({
        aesKeyHigh: 11n,
        aesKeyLow: 22n,
        blobCid: "bafy-run",
      }),
      decryptKeyPair: async () => [keyHigh, keyLow],
      joinKey: joinUint128ToAesKeyNode,
      fetchBlob: async () => encryptedBlob,
      decryptBlob: aesDecryptNode,
    });

    assert.deepEqual(parsed, {
      DB_PASS: "a #b",
      CERT: "line1\nline2",
    });
  });
  it("propagates child exit codes cleanly", async function () {
    const result = await spawnAndWait([process.execPath, "-e", "process.exit(42)"], process.env);
    assert.equal(result.code, 42);
    assert.equal(result.signal, null);
  });

  it("forwards SIGTERM to the spawned child process", async function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fheenv-run-test-"));
    const readyFile = path.join(dir, "ready");
    try {
      const childPromise = spawnAndWait(
        [
          process.execPath,
          "-e",
          `const fs = require('fs'); process.on('SIGTERM', () => process.exit(77)); fs.writeFileSync(${JSON.stringify(readyFile)}, 'ok'); setInterval(() => {}, 1000);`,
        ],
        process.env,
      );

      while (!fs.existsSync(readyFile)) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      process.emit("SIGTERM", "SIGTERM");

      const result = await childPromise;
      assert.equal(result.code, 77);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
