import crypto from "crypto";
import { expect } from "chai";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  reconstructOwnedProjects,
  type ProjectOwnershipEvent,
} from "../apps/web/lib/project-ownership";
import { parseDeploymentBlock, REGISTRY_ABI } from "../apps/web/lib/contracts";
import { decodeRegistryAuditLog } from "../apps/web/lib/audit-log";
import { fetchActiveMembersFromLogs, getLogsChunked } from "../apps/web/lib/logs";
import { parseEnv, serializeEnv } from "../apps/web/lib/envParser";
import { aesDecrypt, aesEncrypt, generateAesKey } from "../apps/web/lib/aes";
import {
  buildIpfsUploadMessage,
  IpfsAuthError,
  MAX_IPFS_UPLOAD_BYTES,
  verifyIpfsUploadRequest,
} from "../apps/web/lib/ipfs-auth";
import { recoverMessageAddress } from "viem";

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

type EventInput = ProjectOwnershipEvent extends infer Event
  ? Event extends ProjectOwnershipEvent
    ? Omit<Event, "blockNumber" | "logIndex">
    : never
  : never;

function event(value: EventInput, blockNumber: bigint, logIndex = 0): ProjectOwnershipEvent {
  return { ...value, blockNumber, logIndex };
}

describe("dashboard project ownership reconstruction", function () {
  it("includes projects created by the connected wallet and co-owner additions", function () {
    const projects = reconstructOwnedProjects(
      [
        event({ kind: "created", projectId: 2n, owner: ACCOUNT, name: "Created project" }, 10n),
        event({ kind: "created", projectId: 5n, owner: OTHER, name: "Shared project" }, 11n),
        event({ kind: "added", projectId: 5n, owner: ACCOUNT }, 12n),
      ],
      ACCOUNT,
    );

    expect(projects).to.deep.equal([
      { id: 2n, name: "Created project" },
      { id: 5n, name: "Shared project" },
    ]);
  });

  it("excludes ownership removed after project creation or addition", function () {
    const projects = reconstructOwnedProjects(
      [
        event({ kind: "created", projectId: 0n, owner: ACCOUNT, name: "Transferred" }, 1n),
        event({ kind: "removed", projectId: 0n, owner: ACCOUNT }, 3n),
        event({ kind: "created", projectId: 1n, owner: OTHER, name: "Revoked" }, 1n, 1),
        event({ kind: "added", projectId: 1n, owner: ACCOUNT }, 2n),
        event({ kind: "removed", projectId: 1n, owner: ACCOUNT }, 4n),
      ],
      ACCOUNT,
    );

    expect(projects).to.deep.equal([]);
  });

  it("applies events chronologically so a later re-add restores ownership", function () {
    const projects = reconstructOwnedProjects(
      [
        event({ kind: "added", projectId: 7n, owner: ACCOUNT }, 30n),
        event({ kind: "created", projectId: 7n, owner: OTHER, name: "Re-added" }, 10n),
        event({ kind: "removed", projectId: 7n, owner: ACCOUNT }, 20n),
        event({ kind: "added", projectId: 7n, owner: ACCOUNT }, 20n, 1),
      ],
      ACCOUNT,
    );

    expect(projects).to.deep.equal([{ id: 7n, name: "Re-added" }]);
  });

  it("matches addresses case-insensitively and returns deterministic project order", function () {
    const projects = reconstructOwnedProjects(
      [
        event({ kind: "created", projectId: 9n, owner: ACCOUNT.toUpperCase(), name: "Nine" }, 1n),
        event({ kind: "created", projectId: 3n, owner: ACCOUNT, name: "Three" }, 2n),
      ],
      ACCOUNT,
    );

    expect(projects).to.deep.equal([
      { id: 3n, name: "Three" },
      { id: 9n, name: "Nine" },
    ]);
  });
});

describe("dashboard deployment block configuration", function () {
  it("accepts an explicit non-negative block number", function () {
    expect(parseDeploymentBlock("123456")).to.equal(123456n);
    expect(parseDeploymentBlock("0")).to.equal(0n);
  });

  it("fails closed for absent, negative, or malformed values", function () {
    expect(parseDeploymentBlock(undefined)).to.equal(null);
    expect(parseDeploymentBlock("-1")).to.equal(null);
    expect(parseDeploymentBlock("12.5")).to.equal(null);
    expect(parseDeploymentBlock("latest")).to.equal(null);
  });
});

describe("frontend audit log, chunked logs, env parser, and AES", function () {
  it("decodes OwnerRemoved and ProjectOwnershipTransferred events", function () {
    const ownerRemovedTopics = encodeEventTopics({
      abi: REGISTRY_ABI,
      eventName: "OwnerRemoved",
      args: { projectId: 3n, removedOwner: OTHER },
    });
    const removedEntry = decodeRegistryAuditLog(
      {
        blockNumber: 100n,
        logIndex: 1,
        transactionHash: `0x${"ab".repeat(32)}`,
        data: "0x",
        topics: ownerRemovedTopics,
      },
      3n,
    );
    expect(removedEntry?.eventName).to.equal("OwnerRemoved");
    expect(removedEntry?.target.toLowerCase()).to.equal(OTHER);

    const transferredTopics = encodeEventTopics({
      abi: REGISTRY_ABI,
      eventName: "ProjectOwnershipTransferred",
      args: {
        projectId: 3n,
        previousPrimaryOwner: ACCOUNT,
        newPrimaryOwner: OTHER,
      },
    });
    const transferredEntry = decodeRegistryAuditLog(
      {
        blockNumber: 101n,
        logIndex: 0,
        transactionHash: `0x${"cd".repeat(32)}`,
        data: encodeAbiParameters([], []),
        topics: transferredTopics,
      },
      3n,
    );
    expect(transferredEntry?.eventName).to.equal("ProjectOwnershipTransferred");
    expect(transferredEntry?.actor.toLowerCase()).to.equal(ACCOUNT);
    expect(transferredEntry?.target.toLowerCase()).to.equal(OTHER);
  });

  it("chunks frontend getLogs calls when RPC rejects large block ranges", async function () {
    const calls: Array<[bigint, bigint]> = [];
    const logs = await getLogsChunked({
      client: {
        getBlockNumber: async () => 250n,
        getLogs: async ({ fromBlock, toBlock }) => {
          calls.push([fromBlock, toBlock]);
          if (toBlock - fromBlock + 1n > 100n) {
            throw new Error("range too large");
          }
          return [{ fromBlock, toBlock }];
        },
      },
      address: ACCOUNT,
      event: parseAbiItem("event OwnerAdded(uint256 indexed projectId, address indexed newOwner)"),
      fromBlock: 1n,
      initialChunkSize: 200n,
    });

    expect(calls).to.deep.equal([
      [1n, 200n],
      [1n, 100n],
      [101n, 200n],
      [201n, 250n],
    ]);
    expect(logs.length).to.equal(3);
  });

  it("preserves hashes inside quotes and multiline values in frontend parseEnv", function () {
    const input = {
      DB_PASS: "abc #def",
      CERT: "line1\nline2",
      QUOTED: 'say "hello"',
    };
    const serialized = serializeEnv(input);
    expect(parseEnv(serialized)).to.deep.equal(input);
  });

  it("encrypts and decrypts payloads larger than 64 KB without stack overflow", async function () {
    const key = await generateAesKey();
    const largeEnv = `LARGE_SECRET=${"x".repeat(128 * 1024)}\n`;
    const encrypted = await aesEncrypt(largeEnv, key);
    const decrypted = await aesDecrypt(encrypted, key);
    expect(decrypted).to.equal(largeEnv);
  });

  it("replays AccessGranted and AccessRevoked logs in fetchActiveMembersFromLogs", async function () {
    const memberA = "0x1111111111111111111111111111111111111111" as const;
    const memberB = "0x2222222222222222222222222222222222222222" as const;
    const members = await fetchActiveMembersFromLogs(
      {
        getBlockNumber: async () => 20n,
        getLogs: async ({ event }) => {
          if (event.name === "AccessGranted") {
            return [
              { args: { member: memberA }, blockNumber: 5n, logIndex: 0 },
              { args: { member: memberB }, blockNumber: 6n, logIndex: 0 },
            ];
          }
          return [{ args: { member: memberA }, blockNumber: 7n, logIndex: 0 }];
        },
      },
      ACCOUNT,
      1n,
      "  Production ",
      1n,
    );

    expect(members).to.deep.equal([memberB]);
  });
});

describe("authenticated /api/ipfs request verifier", function () {
  const ownerAccount = privateKeyToAccount(
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  );
  const strangerAccount = privateKeyToAccount(
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  );

  async function signedRequest(
    contentText: string,
    signer = ownerAccount,
    overrides: Partial<{
      projectId: string;
      envName: string;
      timestamp: number;
      nonce: string;
    }> = {},
  ) {
    const contentBytes = Buffer.from(contentText, "utf8");
    const contentSha256 = crypto.createHash("sha256").update(contentBytes).digest("hex");
    const projectId = overrides.projectId ?? "1";
    const envName = overrides.envName ?? "production";
    const timestamp = overrides.timestamp ?? 1_700_000_000_000;
    const nonce = overrides.nonce ?? "nonce-1234567890abcdef";
    const message = buildIpfsUploadMessage({
      projectId,
      envName,
      contentSha256,
      timestamp,
      nonce,
    });
    const signature = await signer.signMessage({ message });
    return {
      contentBytes,
      contentText,
      projectId,
      envName,
      timestamp,
      nonce,
      signature,
    };
  }

  function makeDeps(overrides: Partial<Parameters<typeof verifyIpfsUploadRequest>[1]> = {}) {
    const nonces = new Set<string>();
    return {
      now: () => 1_700_000_000_000,
      sha256Hex: (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex"),
      recoverAddress: (message: string, signature: `0x${string}`) =>
        recoverMessageAddress({ message, signature }),
      hasSeenNonce: (nonce: string) => nonces.has(nonce),
      markNonce: (nonce: string) => nonces.add(nonce),
      checkRateLimit: () => true,
      isProjectOwner: async (_id: bigint, signer: string) =>
        signer.toLowerCase() === ownerAccount.address.toLowerCase(),
      ...overrides,
    };
  }

  it("accepts a valid signed upload from a project owner and rejects replay", async function () {
    const validBlob = Buffer.alloc(40, 5).toString("base64");
    const req = await signedRequest(validBlob);
    const deps = makeDeps();

    const verified = await verifyIpfsUploadRequest(req, deps);
    expect(verified.signer.toLowerCase()).to.equal(ownerAccount.address.toLowerCase());
    expect(verified.projectId).to.equal(1n);

    let replayError: unknown;
    try {
      await verifyIpfsUploadRequest(req, deps);
    } catch (err) {
      replayError = err;
    }
    expect(replayError).to.be.instanceOf(IpfsAuthError);
    expect((replayError as IpfsAuthError).status).to.equal(401);
  });

  it("rejects non-owners and tampered bodies with 403, expired signatures with 401, oversized payloads with 413, and rate-limited callers with 429", async function () {
    const validBlob = Buffer.alloc(40, 5).toString("base64");

    // 403 non-owner
    const strangerReq = await signedRequest(validBlob, strangerAccount);
    try {
      await verifyIpfsUploadRequest(strangerReq, makeDeps());
      expect.fail("expected 403");
    } catch (err) {
      expect((err as IpfsAuthError).status).to.equal(403);
    }

    // 403 tampered body (ecrecover yields an unrelated non-owner address)
    const tamperedReq = await signedRequest(validBlob);
    tamperedReq.contentText = Buffer.alloc(40, 6).toString("base64");
    tamperedReq.contentBytes = Buffer.from(tamperedReq.contentText, "utf8");
    try {
      await verifyIpfsUploadRequest(tamperedReq, makeDeps());
      expect.fail("expected 403");
    } catch (err) {
      expect((err as IpfsAuthError).status).to.equal(403);
    }

    // 401 expired timestamp
    const expiredReq = await signedRequest(validBlob, ownerAccount, {
      timestamp: 1_700_000_000_000 - 10 * 60 * 1000,
    });
    try {
      await verifyIpfsUploadRequest(expiredReq, makeDeps());
      expect.fail("expected 401");
    } catch (err) {
      expect((err as IpfsAuthError).status).to.equal(401);
    }

    // 413 oversized payload
    const huge = Buffer.alloc(MAX_IPFS_UPLOAD_BYTES + 1, 65);
    try {
      await verifyIpfsUploadRequest(
        {
          ...(await signedRequest(validBlob)),
          contentBytes: huge,
          contentText: huge.toString("utf8"),
        },
        makeDeps(),
      );
      expect.fail("expected 413");
    } catch (err) {
      expect((err as IpfsAuthError).status).to.equal(413);
    }

    // 429 rate limit
    try {
      await verifyIpfsUploadRequest(
        await signedRequest(validBlob),
        makeDeps({ checkRateLimit: () => false }),
      );
      expect.fail("expected 429");
    } catch (err) {
      expect((err as IpfsAuthError).status).to.equal(429);
    }
  });
});
