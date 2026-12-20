const assert = require("node:assert/strict");
const { fheDecryptUint128Pair, fheEncryptUint128Pair } = require("../src/lib/fhe-node");

describe("FHE batched encryption and decryption", function () {
  it("encrypts both AES key halves in a single encryptInputs batch call with consuming contract", async function () {
    let encryptInputsCallCount = 0;
    let encryptedValues = [];
    let boundContract;
    const registryAddress = "0x2222222222222222222222222222222222222222";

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
          setConsumingContract(address) {
            boundContract = address;
            return this;
          },
          async execute() {
            return [
              "0x000000000000000000000000000000000000000000000000000000000000000a",
              "0x0000000000000000000000000000000000000000000000000000000000000014",
              "0xaabb",
            ];
          },
        };
      },
    };

    const { inKeyHigh, inKeyLow, inputProof } = await fheEncryptUint128Pair(
      mockClient,
      111n,
      222n,
      "0x1111111111111111111111111111111111111111",
      11155111,
      registryAddress,
    );

    assert.equal(encryptInputsCallCount, 1);
    assert.equal(encryptedValues.length, 2);
    assert.equal(boundContract, registryAddress);
    assert.equal(inKeyHigh, "0x000000000000000000000000000000000000000000000000000000000000000a");
    assert.equal(inKeyLow, "0x0000000000000000000000000000000000000000000000000000000000000014");
    assert.equal(inputProof, "0xaabb");
  });

  it("creates one self-ACP and decrypts both handles in parallel", async function () {
    let acpCalls = 0;
    let withAcpCalls = 0;
    const requestedHandles = [];

    const mockClient = {
      acp: {
        async getOrCreateSelfACP() {
          acpCalls += 1;
        },
      },
      decryptForView(handle) {
        requestedHandles.push(handle);
        return {
          withACP() {
            withAcpCalls += 1;
            return this;
          },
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

    assert.equal(acpCalls, 1);
    assert.equal(withAcpCalls, 2);
    assert.deepEqual(requestedHandles, [10n, 20n]);
    assert.equal(high, 111n);
    assert.equal(low, 222n);
  });
});
