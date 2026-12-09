const assert = require("node:assert/strict");
const { fheDecryptUint128Pair, fheEncryptUint128Pair } = require("../src/lib/fhe-node");

describe("FHE batched encryption and decryption", function () {
  it("encrypts both AES key halves in a single encryptInputs batch call", async function () {
    let encryptInputsCallCount = 0;
    let encryptedValues = [];

    const mockClient = {
      encryptInputs(inputs) {
        encryptInputsCallCount += 1;
        encryptedValues = inputs;
        return {
          setAccount() {
            return this;
          },
          setChainId() {
            return this;
          },
          async execute() {
            return [
              { ctHash: 10n, securityZone: 0, utype: 6, signature: "0xaa" },
              { ctHash: 20n, securityZone: 0, utype: 6, signature: "0xbb" },
            ];
          },
        };
      },
    };

    const [encHigh, encLow] = await fheEncryptUint128Pair(
      mockClient,
      111n,
      222n,
      "0x1111111111111111111111111111111111111111",
      11155111,
    );

    assert.equal(encryptInputsCallCount, 1);
    assert.equal(encryptedValues.length, 2);
    assert.equal(encHigh.ctHash, 10n);
    assert.equal(encLow.ctHash, 20n);
  });

  it("creates one self-permit and decrypts both handles in parallel", async function () {
    let permitCalls = 0;
    const requestedHandles = [];

    const mockClient = {
      permits: {
        async getOrCreateSelfPermit() {
          permitCalls += 1;
        },
      },
      decryptForView(handle) {
        requestedHandles.push(handle);
        return {
          setChainId() {
            return this;
          },
          async execute() {
            return handle === 10n ? 111n : 222n;
          },
        };
      },
    };

    const [high, low] = await fheDecryptUint128Pair(mockClient, 10n, 20n, 11155111);

    assert.equal(permitCalls, 1);
    assert.deepEqual(requestedHandles, [10n, 20n]);
    assert.equal(high, 111n);
    assert.equal(low, 222n);
  });
});
