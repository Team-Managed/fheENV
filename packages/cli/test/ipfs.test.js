const assert = require("node:assert/strict");
const {
  fetchFromIPFSNode,
  resolveIpfsGateways,
  unpinFromIPFSNode,
} = require("../src/lib/ipfs-node");

describe("IPFS gateway resilience", function () {
  it("prepends valid custom HTTPS gateway and rejects non-HTTPS gateways", function () {
    const gateways = resolveIpfsGateways("https://my-gateway.example/ipfs/");
    assert.equal(gateways[0], "https://my-gateway.example/ipfs");
    assert.ok(gateways.includes("https://gateway.pinata.cloud/ipfs"));

    assert.throws(() => resolveIpfsGateways("http://insecure.example/ipfs"), /must use HTTPS/);
  });

  it("retries transient 429 responses and falls back to secondary gateway", async function () {
    const calls = [];
    const result = await fetchFromIPFSNode("bafy-abc", {
      gateways: ["https://gw1.example/ipfs", "https://gw2.example/ipfs"],
      retriesPerGateway: 1,
      sleep: async () => undefined,
      httpGet: async (url) => {
        calls.push(url);
        if (url.startsWith("https://gw1.example")) {
          const err = new Error("Too Many Requests");
          err.status = 429;
          throw err;
        }
        return "encrypted-payload";
      },
    });

    assert.equal(result, "encrypted-payload");
    assert.deepEqual(calls, [
      "https://gw1.example/ipfs/bafy-abc",
      "https://gw1.example/ipfs/bafy-abc",
      "https://gw2.example/ipfs/bafy-abc",
    ]);
  });

  it("skips retries on 404 and fails over immediately", async function () {
    const calls = [];
    const result = await fetchFromIPFSNode("bafy-404", {
      gateways: ["https://gw1.example/ipfs", "https://gw2.example/ipfs"],
      retriesPerGateway: 2,
      sleep: async () => undefined,
      httpGet: async (url) => {
        calls.push(url);
        if (url.startsWith("https://gw1.example")) {
          const err = new Error("Not Found");
          err.status = 404;
          throw err;
        }
        return "found-on-gw2";
      },
    });

    assert.equal(result, "found-on-gw2");
    assert.deepEqual(calls, [
      "https://gw1.example/ipfs/bafy-404",
      "https://gw2.example/ipfs/bafy-404",
    ]);
  });
});

describe("IPFS Pinata unpinning", function () {
  it("rejects empty CIDs and CIDs with invalid characters", async function () {
    await assert.rejects(
      () => unpinFromIPFSNode("", "jwt-token", { httpDelete: async () => undefined }),
      /Invalid IPFS CID format/,
    );
    await assert.rejects(
      () => unpinFromIPFSNode("   ", "jwt-token", { httpDelete: async () => undefined }),
      /Invalid IPFS CID format/,
    );
    await assert.rejects(
      () => unpinFromIPFSNode("../foo", "jwt-token", { httpDelete: async () => undefined }),
      /Invalid IPFS CID format/,
    );
    await assert.rejects(
      () => unpinFromIPFSNode("Qm bad", "jwt-token", { httpDelete: async () => undefined }),
      /Invalid IPFS CID format/,
    );
  });

  it("calls Pinata DELETE unpin endpoint with Bearer JWT and timeout", async function () {
    const calls = [];
    await unpinFromIPFSNode(
      "  /bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi ",
      "secret-jwt",
      {
        timeoutMs: 8_000,
        httpDelete: async (url, headers, timeoutMs) => {
          calls.push({ url, headers, timeoutMs });
        },
      },
    );

    assert.deepEqual(calls, [
      {
        url: "https://api.pinata.cloud/pinning/unpin/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
        headers: { Authorization: "Bearer secret-jwt" },
        timeoutMs: 8_000,
      },
    ]);
  });

  it("propagates Pinata HTTP errors cleanly", async function () {
    await assert.rejects(
      () =>
        unpinFromIPFSNode("QmValidCid123", "secret-jwt", {
          httpDelete: async () => {
            const err = new Error("Request failed with status code 401");
            err.status = 401;
            throw err;
          },
        }),
      /401/,
    );
  });
});
