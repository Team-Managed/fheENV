const assert = require("node:assert/strict");
const crypto = require("node:crypto");

describe("blob envelope v1", function () {
  this.timeout(10000);

  it("wraps and unwraps a v1 envelope with matching SHA-256", function () {
    const { wrapBlobEnvelope, unwrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const ciphertext = Buffer.alloc(32, 7).toString("base64");
    const expectedHash = crypto.createHash("sha256").update(ciphertext, "utf8").digest("hex");

    const wrapped = wrapBlobEnvelope(ciphertext, "QmPreviousCid123");
    assert.equal(wrapped.ciphertextSha256, expectedHash);
    assert.equal(wrapped.envelope.schemaVersion, 1);
    assert.equal(wrapped.envelope.cipher, "aes-256-gcm");
    assert.equal(wrapped.envelope.previousCid, "QmPreviousCid123");

    const unwrapped = unwrapBlobEnvelope(wrapped.payload);
    assert.equal(unwrapped.schemaVersion, 1);
    assert.equal(unwrapped.previousCid, "QmPreviousCid123");
    assert.equal(unwrapped.ciphertextSha256, expectedHash);
    assert.equal(unwrapped.ciphertext, ciphertext);
  });

  it("rejects a tampered v1 envelope when ciphertextSha256 does not match", function () {
    const { wrapBlobEnvelope, unwrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const wrapped = wrapBlobEnvelope(Buffer.alloc(32, 1).toString("base64"), null);
    const tampered = {
      ...JSON.parse(wrapped.payload),
      ciphertext: Buffer.alloc(32, 2).toString("base64"),
    };

    assert.throws(() => unwrapBlobEnvelope(JSON.stringify(tampered)), /integrity/i);
  });

  it("rejects unsupported schemaVersion or cipher", function () {
    const { unwrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const badSchema = JSON.stringify({
      schemaVersion: 2,
      cipher: "aes-256-gcm",
      previousCid: null,
      ciphertextSha256: "a".repeat(64),
      ciphertext: Buffer.alloc(32, 1).toString("base64"),
    });
    assert.throws(() => unwrapBlobEnvelope(badSchema), /schemaVersion/i);

    const badCipher = JSON.stringify({
      schemaVersion: 1,
      cipher: "chacha20",
      previousCid: null,
      ciphertextSha256: "a".repeat(64),
      ciphertext: Buffer.alloc(32, 1).toString("base64"),
    });
    assert.throws(() => unwrapBlobEnvelope(badCipher), /cipher/i);
  });

  it("falls back to legacy raw base64 blobs", function () {
    const { unwrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const raw = Buffer.alloc(32, 9).toString("base64");
    const expectedHash = crypto.createHash("sha256").update(raw, "utf8").digest("hex");

    const unwrapped = unwrapBlobEnvelope(`  ${raw}\n`);
    assert.equal(unwrapped.schemaVersion, 0);
    assert.equal(unwrapped.previousCid, null);
    assert.equal(unwrapped.ciphertext, raw);
    assert.equal(unwrapped.ciphertextSha256, expectedHash);
  });
});
