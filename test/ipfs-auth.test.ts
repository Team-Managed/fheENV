import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Address, Hex } from "viem";
import { wrapBlobEnvelope } from "../apps/web/lib/blob-envelope";
import {
  buildIpfsUnpinMessage,
  IpfsAuthError,
  isValidUploadPayload,
  UPLOAD_SIGNATURE_TTL_MS,
  verifyIpfsUnpinRequest,
  type IpfsUnpinAuthDependencies,
  type IpfsUnpinAuthInput,
} from "../apps/web/lib/ipfs-auth";

const OWNER_ADDRESS = "0x1111111111111111111111111111111111111111" as Address;
const NON_OWNER_ADDRESS = "0x2222222222222222222222222222222222222222" as Address;
const VALID_SIGNATURE = `0x${"a".repeat(130)}` as Hex;
const VALID_NONCE = "nonce_1234567890abcdef";
const VALID_CID = "QmTestCid1234567890";
const FIXED_NOW = 1_700_000_000_000;

function makeValidUnpinInput(overrides: Partial<IpfsUnpinAuthInput> = {}): IpfsUnpinAuthInput {
  return {
    projectId: "42",
    envName: "production",
    cid: VALID_CID,
    timestamp: FIXED_NOW,
    nonce: VALID_NONCE,
    signature: VALID_SIGNATURE,
    ...overrides,
  };
}

function makeUnpinDeps(
  overrides: Partial<IpfsUnpinAuthDependencies> = {},
): IpfsUnpinAuthDependencies {
  const seen = new Set<string>();
  return {
    now: () => FIXED_NOW,
    recoverAddress: async () => OWNER_ADDRESS,
    hasSeenNonce: (nonce) => seen.has(nonce),
    markNonce: (nonce) => {
      seen.add(nonce);
    },
    checkRateLimit: () => true,
    isProjectOwner: async (_projectId, signer) =>
      signer.toLowerCase() === OWNER_ADDRESS.toLowerCase(),
    ...overrides,
  };
}

describe("isValidUploadPayload", function () {
  it("accepts a valid legacy raw base64 blob", async function () {
    const legacy = Buffer.alloc(32, 7).toString("base64");
    assert.equal(await isValidUploadPayload(legacy), true);
  });

  it("accepts a valid v1 blob envelope with base64 ciphertext and matching SHA-256", async function () {
    const ciphertext = Buffer.alloc(32, 9).toString("base64");
    const wrapped = await wrapBlobEnvelope(ciphertext, "QmPreviousCid123");
    assert.equal(await isValidUploadPayload(wrapped.payload), true);
  });

  it("rejects a v1 envelope with tampered SHA-256", async function () {
    const ciphertext = Buffer.alloc(32, 5).toString("base64");
    const wrapped = await wrapBlobEnvelope(ciphertext, null);
    const tampered = {
      ...JSON.parse(wrapped.payload),
      ciphertext: Buffer.alloc(32, 6).toString("base64"),
    };
    assert.equal(await isValidUploadPayload(JSON.stringify(tampered)), false);
  });

  it("rejects a v1 envelope with bad schemaVersion", async function () {
    const ciphertext = Buffer.alloc(32, 5).toString("base64");
    const badSchema = JSON.stringify({
      schemaVersion: 2,
      cipher: "aes-256-gcm",
      previousCid: null,
      ciphertextSha256: crypto.createHash("sha256").update(ciphertext, "utf8").digest("hex"),
      ciphertext,
    });
    assert.equal(await isValidUploadPayload(badSchema), false);
  });

  it("rejects a v1 envelope with non-base64 inner ciphertext", async function () {
    const badCiphertext = "not-valid-base64!!!";
    const wrapped = await wrapBlobEnvelope(badCiphertext, null);
    assert.equal(await isValidUploadPayload(wrapped.payload), false);
  });
});

describe("verifyIpfsUnpinRequest", function () {
  it("accepts a valid owner signature and returns normalized fields", async function () {
    let recoveredMessage = "";
    const deps = makeUnpinDeps({
      recoverAddress: async (message) => {
        recoveredMessage = message;
        return OWNER_ADDRESS;
      },
    });
    const input = makeValidUnpinInput({ envName: "  Production " });
    const result = await verifyIpfsUnpinRequest(input, deps);

    assert.deepEqual(result, {
      signer: OWNER_ADDRESS,
      projectId: 42n,
      envName: "production",
      cid: VALID_CID,
    });
    assert.equal(
      recoveredMessage,
      buildIpfsUnpinMessage({
        projectId: "42",
        envName: "production",
        cid: VALID_CID,
        timestamp: FIXED_NOW,
        nonce: VALID_NONCE,
      }),
    );
  });

  it("rejects invalid CIDs such as path traversal or empty strings", async function () {
    const deps = makeUnpinDeps();

    await assert.rejects(
      () => verifyIpfsUnpinRequest(makeValidUnpinInput({ cid: "../bad" }), deps),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 400,
    );

    await assert.rejects(
      () => verifyIpfsUnpinRequest(makeValidUnpinInput({ cid: "" }), deps),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 400,
    );
  });

  it("rejects an expired timestamp with 401", async function () {
    const deps = makeUnpinDeps();
    await assert.rejects(
      () =>
        verifyIpfsUnpinRequest(
          makeValidUnpinInput({ timestamp: FIXED_NOW - UPLOAD_SIGNATURE_TTL_MS - 1 }),
          deps,
        ),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 401,
    );
  });

  it("rejects a replayed nonce with 401", async function () {
    const deps = makeUnpinDeps();
    await verifyIpfsUnpinRequest(makeValidUnpinInput(), deps);

    await assert.rejects(
      () => verifyIpfsUnpinRequest(makeValidUnpinInput(), deps),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 401,
    );
  });

  it("rejects a rate-limited signer with 429", async function () {
    const deps = makeUnpinDeps({
      checkRateLimit: () => false,
    });

    await assert.rejects(
      () => verifyIpfsUnpinRequest(makeValidUnpinInput(), deps),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 429,
    );
  });

  it("rejects a non-owner signer with 403", async function () {
    const deps = makeUnpinDeps({
      recoverAddress: async () => NON_OWNER_ADDRESS,
    });

    await assert.rejects(
      () => verifyIpfsUnpinRequest(makeValidUnpinInput(), deps),
      (err: unknown) => err instanceof IpfsAuthError && err.status === 403,
    );
  });
});
