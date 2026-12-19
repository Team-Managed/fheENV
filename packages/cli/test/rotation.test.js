const assert = require("node:assert/strict");

const removed = "0x1111111111111111111111111111111111111111";
const retained = "0x2222222222222222222222222222222222222222";

function input(overrides = {}) {
  return {
    envName: "production",
    envContent: "API_KEY=test",
    excludeMembers: [removed],
    ...overrides,
  };
}

function workingDependencies(overrides = {}) {
  return {
    getEnvironment: async () => ({
      blobCid: "bafy-old",
      version: 1n,
    }),
    getActiveMembers: async () => [removed, retained],
    generateAesKey: () => Buffer.alloc(32, 1),
    encryptBlob: () => "encrypted-blob",
    splitKey: () => [10n, 20n],
    uploadBlob: async () => "bafy-new",
    encryptKeyPair: async () => ({
      inKeyHigh: "0x000000000000000000000000000000000000000000000000000000000000000a",
      inKeyLow: "0x0000000000000000000000000000000000000000000000000000000000000014",
      inputProof: "0xaa",
    }),
    updateEnvironment: async () => undefined,
    batchGrantAccess: async () => undefined,
    ...overrides,
  };
}

describe("rotation service", function () {
  it("excludes a removed member before regranting", async function () {
    const granted = [];
    const { rotateEnvironment } = require("../src/lib/rotation");

    const result = await rotateEnvironment(
      input(),
      workingDependencies({
        batchGrantAccess: async (members) => granted.push(...members),
      }),
    );

    assert.deepEqual(granted, [retained]);
    assert.equal(result.newVersion, 2n);
    assert.equal(result.newCid, "bafy-new");
  });

  it("reports a partial rotation when regranting fails", async function () {
    const { rotateEnvironment, PartialRotationError } = require("../src/lib/rotation");

    await assert.rejects(
      rotateEnvironment(
        input(),
        workingDependencies({
          batchGrantAccess: async () => {
            throw new Error("regrant failed");
          },
        }),
      ),
      (error) =>
        error instanceof PartialRotationError &&
        error.newVersion === 2n &&
        error.newCid === "bafy-new" &&
        error.recoveryCommand === "fheenv rotate --env production --regrant-only",
    );
  });

  it("does not report an upload failure as a partial rotation", async function () {
    const { rotateEnvironment, PartialRotationError } = require("../src/lib/rotation");

    await assert.rejects(
      rotateEnvironment(
        input(),
        workingDependencies({
          uploadBlob: async () => {
            throw new Error("upload failed");
          },
        }),
      ),
      (error) => !(error instanceof PartialRotationError) && error.message === "upload failed",
    );
  });

  it("does not report an update failure as a partial rotation", async function () {
    const { rotateEnvironment, PartialRotationError } = require("../src/lib/rotation");

    await assert.rejects(
      rotateEnvironment(
        input(),
        workingDependencies({
          updateEnvironment: async () => {
            throw new Error("update failed");
          },
        }),
      ),
      (error) => !(error instanceof PartialRotationError) && error.message === "update failed",
    );
  });

  it("regrants current members without creating another version", async function () {
    const granted = [];
    const { regrantCurrentMembers } = require("../src/lib/rotation");

    const result = await regrantCurrentMembers({
      getActiveMembers: async () => [retained],
      batchGrantAccess: async (members) => granted.push(...members),
    });

    assert.deepEqual(granted, [retained]);
    assert.deepEqual(result, [retained]);
  });

  it("splits member grants at the contract batch limit", async function () {
    const { grantMembersInBatches } = require("../src/lib/rotation");
    const members = Array.from(
      { length: 201 },
      (_, index) => `0x${index.toString(16).padStart(40, "0")}`,
    );
    const batches = [];

    await grantMembersInBatches(members, async (batch) => batches.push(batch));

    assert.deepEqual(
      batches.map((batch) => batch.length),
      [100, 100, 1],
    );
    assert.deepEqual(batches.flat(), members);
  });

  it("decrypts current environment in memory when envContent is omitted", async function () {
    const granted = [];
    let encryptedPlaintext = "";
    const { rotateEnvironment } = require("../src/lib/rotation");

    const result = await rotateEnvironment(
      {
        envName: "production",
        excludeMembers: [removed],
      },
      workingDependencies({
        getEnvironment: async () => ({
          aesKeyHigh: 1n,
          aesKeyLow: 2n,
          blobCid: "bafy-old",
          version: 1n,
        }),
        decryptCurrentEnv: async (current) => {
          assert.equal(current.blobCid, "bafy-old");
          return "IN_MEMORY=secret\n";
        },
        encryptBlob: (content) => {
          encryptedPlaintext = content;
          return "reencrypted-blob";
        },
        batchGrantAccess: async (members) => granted.push(...members),
      }),
    );

    assert.equal(encryptedPlaintext, "IN_MEMORY=secret\n");
    assert.deepEqual(granted, [retained]);
    assert.equal(result.newVersion, 2n);
  });

  it("wraps uploaded blob in v1 envelope and unpins previousCid strictly after updateEnvironment confirms when unpinPrevious is true", async function () {
    const events = [];
    let uploadedPayload = "";
    const { rotateEnvironment } = require("../src/lib/rotation");
    const { unwrapBlobEnvelope } = require("../src/lib/blob-envelope");

    const result = await rotateEnvironment(
      input({
        envContent: "API_KEY=super-secret-value\nDB_URL=postgres://secret\n",
        unpinPrevious: true,
      }),
      workingDependencies({
        uploadBlob: async (blob) => {
          events.push("upload");
          uploadedPayload = blob;
          return "bafy-new";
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

    const unwrapped = unwrapBlobEnvelope(uploadedPayload);
    assert.equal(unwrapped.schemaVersion, 1);
    assert.equal(unwrapped.previousCid, "bafy-old");
    assert.equal(unwrapped.ciphertext, "encrypted-blob");
    assert.equal(result.ciphertextSha256, unwrapped.ciphertextSha256);
    assert.equal(result.unpinnedPrevious, true);
    assert.equal(result.unpinWarning, undefined);
    assert.deepEqual(result.secretKeyNames, ["API_KEY", "DB_URL"]);
    assert.deepEqual(events, ["upload", "update", "regrant", "unpin:bafy-old"]);
  });

  it("does not unpin previousCid when updateEnvironment throws and best-effort unpins orphaned newCid without masking the error", async function () {
    const unpinned = [];
    const { rotateEnvironment } = require("../src/lib/rotation");

    await assert.rejects(
      rotateEnvironment(
        input({ unpinPrevious: true }),
        workingDependencies({
          updateEnvironment: async () => {
            throw new Error("chain commit failed");
          },
          unpinBlob: async (cid) => {
            unpinned.push(cid);
            throw new Error("pinata cleanup failed");
          },
        }),
      ),
      (error) => error.message === "chain commit failed",
    );

    assert.deepEqual(unpinned, ["bafy-new"]);
  });

  it("populates unpinWarning without failing rotation when unpinBlob(previousCid) throws", async function () {
    const { rotateEnvironment } = require("../src/lib/rotation");

    const result = await rotateEnvironment(
      input({ unpinPrevious: true }),
      workingDependencies({
        unpinBlob: async () => {
          throw new Error("pinata rate limited");
        },
      }),
    );

    assert.equal(result.unpinnedPrevious, false);
    assert.match(result.unpinWarning ?? "", /pinata rate limited/);
  });

  it("skips unpinning previousCid when unpinPrevious is false or omitted", async function () {
    const unpinned = [];
    const { rotateEnvironment } = require("../src/lib/rotation");

    const omittedResult = await rotateEnvironment(
      input(),
      workingDependencies({
        unpinBlob: async (cid) => {
          unpinned.push(cid);
        },
      }),
    );
    const falseResult = await rotateEnvironment(
      input({ unpinPrevious: false }),
      workingDependencies({
        unpinBlob: async (cid) => {
          unpinned.push(cid);
        },
      }),
    );

    assert.deepEqual(unpinned, []);
    assert.equal(omittedResult.unpinnedPrevious, false);
    assert.equal(falseResult.unpinnedPrevious, false);
  });

  it("re-reads getActiveMembers right before batchGrantAccess (write-skew guard)", async function () {
    const midRotationRevoked = "0x3333333333333333333333333333333333333333";
    let memberReadCount = 0;
    const granted = [];
    const { rotateEnvironment } = require("../src/lib/rotation");

    const result = await rotateEnvironment(
      input(),
      workingDependencies({
        getActiveMembers: async () => {
          memberReadCount += 1;
          return memberReadCount === 1
            ? [removed, midRotationRevoked, retained]
            : [removed, retained];
        },
        batchGrantAccess: async (members) => {
          granted.push(...members);
        },
      }),
    );

    assert.equal(memberReadCount, 2);
    assert.deepEqual(granted, [retained]);
    assert.deepEqual(result.membersRegranted, [retained]);
  });

  it("best-effort unpins orphaned newCid when FHE encryption fails after upload", async function () {
    const unpinned = [];
    const { rotateEnvironment } = require("../src/lib/rotation");

    await assert.rejects(
      rotateEnvironment(
        input({ unpinPrevious: true }),
        workingDependencies({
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

    assert.deepEqual(unpinned, ["bafy-new"]);
  });
});
