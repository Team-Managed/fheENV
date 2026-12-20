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

  it("fails fast without calling decryptKeyPair or fetchBlob when hasAccess returns false", async function () {
    let decryptedKey = false;
    let fetchedBlob = false;

    await assert.rejects(
      pullEnvironment(
        { envName: "production", outPath: "/tmp/.env.local" },
        {
          hasAccess: async () => false,
          getEnvironment: async () => ({
            aesKeyHigh: 101n,
            aesKeyLow: 202n,
            blobCid: "bafy-test-cid",
            version: 3n,
            updatedAt: 1_700_000_000n,
          }),
          decryptKeyPair: async () => {
            decryptedKey = true;
            return [0n, 0n];
          },
          joinKey: joinUint128ToAesKeyNode,
          fetchBlob: async () => {
            fetchedBlob = true;
            return "";
          },
          decryptBlob: () => "",
          writeOutput: () => undefined,
        },
      ),
      /access/i,
    );

    assert.equal(decryptedKey, false);
    assert.equal(fetchedBlob, false);
  });

  it("unwraps v1 envelope and verifies SHA-256 before calling decryptBlob", async function () {
    const { wrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const aesKey = generateAesKeyNode();
    const [keyHigh, keyLow] = splitAesKeyToUint128Node(aesKey);
    const plaintext = "TOKEN=wrapped-secret\n";
    const encryptedBlob = aesEncryptNode(plaintext, aesKey);
    const wrapped = wrapBlobEnvelope(encryptedBlob, "bafy-old");
    let writtenContent = "";

    await pullEnvironment(
      { envName: "production", outPath: "/tmp/.env.local" },
      {
        hasAccess: async () => true,
        getEnvironment: async () => ({
          aesKeyHigh: 101n,
          aesKeyLow: 202n,
          blobCid: "bafy-v1-cid",
          version: 4n,
          updatedAt: 1_700_000_100n,
        }),
        decryptKeyPair: async () => [keyHigh, keyLow],
        joinKey: joinUint128ToAesKeyNode,
        fetchBlob: async () => wrapped.payload,
        decryptBlob: aesDecryptNode,
        writeOutput: (_outPath, content) => {
          writtenContent = content;
        },
      },
    );

    assert.equal(writtenContent, plaintext);

    const tampered = {
      ...JSON.parse(wrapped.payload),
      ciphertext: Buffer.alloc(32, 4).toString("base64"),
    };
    let decryptCalled = false;

    await assert.rejects(
      pullEnvironment(
        { envName: "production", outPath: "/tmp/.env.local" },
        {
          getEnvironment: async () => ({
            aesKeyHigh: 101n,
            aesKeyLow: 202n,
            blobCid: "bafy-tampered-cid",
            version: 4n,
            updatedAt: 1_700_000_100n,
          }),
          decryptKeyPair: async () => [keyHigh, keyLow],
          joinKey: joinUint128ToAesKeyNode,
          fetchBlob: async () => JSON.stringify(tampered),
          decryptBlob: () => {
            decryptCalled = true;
            return "";
          },
          writeOutput: () => undefined,
        },
      ),
      /integrity/i,
    );

    assert.equal(decryptCalled, false);
  });
});
