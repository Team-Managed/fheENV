const assert = require("node:assert/strict");
const { fetchFromIPFSNode, resolveIpfsGateways } = require("../src/lib/ipfs-node");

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
