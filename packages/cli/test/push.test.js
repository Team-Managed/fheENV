const assert = require("node:assert/strict");

const owner = "0x1111111111111111111111111111111111111111";
const teammate = "0x2222222222222222222222222222222222222222";
const teammateTwo = "0x3333333333333333333333333333333333333333";

function workingDependencies(overrides = {}) {
  return {
    getEnvironment: async () => ({ version: 1n }),
    getActiveMembers: async () => [owner, teammate, teammateTwo],
    generateAesKey: () => Buffer.alloc(32, 7),
    encryptBlob: () => "encrypted-blob",
    splitKey: () => [1n, 2n],
    uploadBlob: async () => "bafy-cid",
    encryptKeyPair: async () => ({
      inKeyHigh: "0x0000000000000000000000000000000000000000000000000000000000000001",
      inKeyLow: "0x0000000000000000000000000000000000000000000000000000000000000002",
      inputProof: "0xaa",
    }),
    updateEnvironment: async () => undefined,
    batchGrantAccess: async () => undefined,
    ...overrides,
  };
}

describe("push service", function () {
  it("re-grants active members excluding the signer when updating an existing env", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const granted = [];
    let updatedPayload;

    const result = await pushEnvironment(
      {
        envName: "  Production  ",
        envContent: "SECRET=123",
        signerAddress: owner.toUpperCase(),
      },
      workingDependencies({
        updateEnvironment: async (payload) => {
          updatedPayload = payload;
        },
        batchGrantAccess: async (members) => {
          granted.push(...members);
        },
      }),
    );

    assert.equal(updatedPayload.expectedVersion, 1n);
    assert.deepEqual(granted, [teammate, teammateTwo]);
    assert.deepEqual(result.membersRegranted, [teammate, teammateTwo]);
    assert.equal(result.newVersion, 2n);
  });

  it("skips member lookup and regrant on initial push (version 0)", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    let checkedMembers = false;
    let granted = false;

    const result = await pushEnvironment(
      {
        envName: "staging",
        envContent: "SECRET=abc",
        signerAddress: owner,
      },
      workingDependencies({
        getEnvironment: async () => {
          throw new Error("Environment not initialized");
        },
        getActiveMembers: async () => {
          checkedMembers = true;
          return [];
        },
        batchGrantAccess: async () => {
          granted = true;
        },
      }),
    );

    assert.equal(checkedMembers, false);
    assert.equal(granted, false);
    assert.equal(result.previousVersion, 0n);
    assert.equal(result.newVersion, 1n);
  });

  it("throws PartialRotationError with normalized recovery command when regrant fails", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const { PartialRotationError } = require("../src/lib/rotation");

    await assert.rejects(
      pushEnvironment(
        {
          envName: "Staging",
          envContent: "SECRET=123",
          signerAddress: owner,
        },
        workingDependencies({
          batchGrantAccess: async () => {
            throw new Error("rpc failure");
          },
        }),
      ),
      (error) =>
        error instanceof PartialRotationError &&
        error.newVersion === 2n &&
        error.recoveryCommand === "fheenv rotate --env staging --regrant-only",
    );
  });

  it("keeps previousCid pinned by default and wraps uploaded blob in v1 envelope", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const { unwrapBlobEnvelope } = require("../src/lib/blob-envelope");
    const unpinned = [];
    let uploadedPayload = "";

    const result = await pushEnvironment(
      {
        envName: "production",
        envContent: "SECRET=123",
        signerAddress: owner,
      },
      workingDependencies({
        getEnvironment: async () => ({ version: 1n, blobCid: "bafy-prev" }),
        uploadBlob: async (blob) => {
          uploadedPayload = blob;
          return "bafy-next";
        },
        unpinBlob: async (cid) => {
          unpinned.push(cid);
        },
      }),
    );

    const unwrapped = unwrapBlobEnvelope(uploadedPayload);
    assert.equal(unwrapped.schemaVersion, 1);
    assert.equal(unwrapped.previousCid, "bafy-prev");
    assert.equal(unwrapped.ciphertext, "encrypted-blob");
    assert.equal(result.previousCid, "bafy-prev");
    assert.equal(result.ciphertextSha256, unwrapped.ciphertextSha256);
    assert.equal(result.unpinnedPrevious, false);
    assert.deepEqual(unpinned, []);
  });

  it("unpins previousCid after updateEnvironment confirms when unpinPrevious is true", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const events = [];

    const result = await pushEnvironment(
      {
        envName: "production",
        envContent: "SECRET=123",
        signerAddress: owner,
        unpinPrevious: true,
      },
      workingDependencies({
        getEnvironment: async () => ({ version: 1n, blobCid: "bafy-prev" }),
        uploadBlob: async () => {
          events.push("upload");
          return "bafy-next";
        },
        updateEnvironment: async () => {
          events.push("update");
        },
        batchGrantAccess: async () => {
          events.push("regrant");
        },
        unpinBlob: async (cid) => {
          events.push(`unpin:${cid}`);
        },
      }),
    );

    assert.equal(result.unpinnedPrevious, true);
    assert.deepEqual(events, ["upload", "update", "regrant", "unpin:bafy-prev"]);
  });

  it("best-effort unpins orphaned newCid if updateEnvironment fails without unpinning previousCid", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const unpinned = [];

    await assert.rejects(
      pushEnvironment(
        {
          envName: "production",
          envContent: "SECRET=123",
          signerAddress: owner,
          unpinPrevious: true,
        },
        workingDependencies({
          getEnvironment: async () => ({ version: 1n, blobCid: "bafy-prev" }),
          uploadBlob: async () => "bafy-orphan",
          updateEnvironment: async () => {
            throw new Error("tx reverted");
          },
          unpinBlob: async (cid) => {
            unpinned.push(cid);
            throw new Error("unpin failed");
          },
        }),
      ),
      (error) => error.message === "tx reverted",
    );

    assert.deepEqual(unpinned, ["bafy-orphan"]);
  });

  it("best-effort unpins orphaned newCid when FHE encryption fails after upload", async function () {
    const { pushEnvironment } = require("../src/commands/push");
    const unpinned = [];

    await assert.rejects(
      pushEnvironment(
        {
          envName: "production",
          envContent: "SECRET=123",
          signerAddress: owner,
          unpinPrevious: true,
        },
        workingDependencies({
          getEnvironment: async () => ({ version: 1n, blobCid: "bafy-prev" }),
          uploadBlob: async () => "bafy-orphan",
          encryptKeyHalf: async () => {
            throw new Error("ZK proof verification failed");
          },
          unpinBlob: async (cid) => {
            unpinned.push(cid);
          },
        }),
      ),
      (error) => error.message === "ZK proof verification failed",
    );

    assert.deepEqual(unpinned, ["bafy-orphan"]);
  });
});
