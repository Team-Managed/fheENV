const assert = require("node:assert/strict");
const { pullEnvironment } = require("../src/commands/pull");
const {
  aesDecryptNode,
  aesEncryptNode,
  generateAesKeyNode,
  joinUint128ToAesKeyNode,
  splitAesKeyToUint128Node,
} = require("../src/lib/aes-node");

describe("pull service", function () {
  it("decrypts AES key halves, fetches blob, and writes decrypted env", async function () {
    const aesKey = generateAesKeyNode();
    const [keyHigh, keyLow] = splitAesKeyToUint128Node(aesKey);
    const plaintext = "API_KEY=super-secret\nDB_PASS=abc\n";
    const encryptedBlob = aesEncryptNode(plaintext, aesKey);
    let writtenPath = "";
    let writtenContent = "";

    const result = await pullEnvironment(
      { envName: "  Staging  ", outPath: "/tmp/.env.staging.local" },
      {
        getEnvironment: async () => ({
          aesKeyHigh: 101n,
          aesKeyLow: 202n,
          blobCid: "bafy-test-cid",
          version: 3n,
          updatedAt: 1_700_000_000n,
        }),
        decryptKeyPair: async (high, low) => {
          assert.equal(high, 101n);
          assert.equal(low, 202n);
          return [keyHigh, keyLow];
        },
        joinKey: joinUint128ToAesKeyNode,
        fetchBlob: async (cid) => {
          assert.equal(cid, "bafy-test-cid");
          return encryptedBlob;
        },
        decryptBlob: aesDecryptNode,
        writeOutput: (outPath, content) => {
          writtenPath = outPath;
          writtenContent = content;
        },
      },
    );

    assert.equal(result.envName, "staging");
    assert.equal(result.version, 3n);
    assert.equal(writtenPath, "/tmp/.env.staging.local");
    assert.equal(writtenContent, plaintext);
  });

  it("throws a clear error when the environment has no CID yet", async function () {
    await assert.rejects(
      pullEnvironment(
        { envName: "production", outPath: "/tmp/.env.local" },
        {
          getEnvironment: async () => ({
            aesKeyHigh: 0n,
            aesKeyLow: 0n,
            blobCid: "",
            version: 0n,
            updatedAt: 0n,
          }),
          decryptKeyPair: async () => [0n, 0n],
          joinKey: joinUint128ToAesKeyNode,
          fetchBlob: async () => "",
          decryptBlob: () => "",
          writeOutput: () => undefined,
        },
      ),
      /has not been pushed yet/,
    );
  });
});
