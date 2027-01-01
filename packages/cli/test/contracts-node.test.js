const assert = require("node:assert/strict");
const {
  createProject,
  updateEnvironment,
  grantAccess,
  revokeAccess,
  removeOwner,
  batchGrantAccess,
} = require("../src/lib/contracts-node");

const REGISTRY = "0x1111111111111111111111111111111111111111";
const OTHER_CONTRACT = "0x9999999999999999999999999999999999999999";
const MEMBER = "0x2222222222222222222222222222222222222222";
const OWNER = "0x3333333333333333333333333333333333333333";
const PROJECT_CREATED_TOPIC = "0x9d9ec461f162f3f4fdb9f6d189bfe13c59e48d8acd23a4c3bfcf7cc0fe4e84ed";
const TX_HASH = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ZERO_BYTES32 = "0x0000000000000000000000000000000000000000000000000000000000000000";

function makeWalletClient(hashes = [TX_HASH]) {
  let idx = 0;
  return {
    account: { address: OWNER },
    chain: null,
    writeContract: async () => hashes[idx++],
  };
}

function makePublicClient({ receipt, receipts, onReadContract } = {}) {
  let idx = 0;
  return {
    waitForTransactionReceipt: async () => (receipts ? receipts[idx++] : receipt),
    readContract: async (args) => {
      if (onReadContract) return onReadContract(args);
      throw new Error("readContract should not be called");
    },
  };
}

const writeCases = [
  {
    name: "createProject",
    run: (wallet, pub) => createProject(REGISTRY, "my-app", wallet, pub),
  },
  {
    name: "updateEnvironment",
    run: (wallet, pub) =>
      updateEnvironment(
        REGISTRY,
        {
          projectId: 1n,
          envName: "production",
          inKeyHigh: ZERO_BYTES32,
          inKeyLow: ZERO_BYTES32,
          inputProof: "0x01",
          blobCid: "bafy-test",
          expectedVersion: 0n,
        },
        wallet,
        pub,
      ),
  },
  {
    name: "grantAccess",
    run: (wallet, pub) => grantAccess(REGISTRY, 1n, "production", MEMBER, wallet, pub),
  },
  {
    name: "revokeAccess",
    run: (wallet, pub) => revokeAccess(REGISTRY, 1n, "production", MEMBER, wallet, pub),
  },
  {
    name: "removeOwner",
    run: (wallet, pub) => removeOwner(REGISTRY, 1n, MEMBER, wallet, pub),
  },
  {
    name: "batchGrantAccess",
    run: (wallet, pub) => batchGrantAccess(REGISTRY, 1n, "production", [MEMBER], wallet, pub),
  },
];

describe("contracts-node write helpers", function () {
  for (const { name, run } of writeCases) {
    it(`${name} throws with tx hash when receipt status is reverted`, async function () {
      const wallet = makeWalletClient([TX_HASH]);
      const pub = makePublicClient({ receipt: { status: "reverted", logs: [] } });

      await assert.rejects(
        () => run(wallet, pub),
        (err) => {
          assert.match(err.message, new RegExp(name));
          assert.match(err.message, /reverted/i);
          assert.match(err.message, new RegExp(TX_HASH));
          return true;
        },
      );
    });

    it(`${name} throws with tx hash when receipt status is missing`, async function () {
      const wallet = makeWalletClient([TX_HASH]);
      const pub = makePublicClient({ receipt: { status: null, logs: [] } });

      await assert.rejects(
        () => run(wallet, pub),
        (err) => {
          assert.match(err.message, new RegExp(TX_HASH));
          return true;
        },
      );
    });
  }

  it("batchGrantAccess throws with the failing chunk tx hash when a later chunk reverts", async function () {
    const hash1 = "0x1111111111111111111111111111111111111111111111111111111111111111";
    const hash2 = "0x2222222222222222222222222222222222222222222222222222222222222222";
    const members = Array.from({ length: 101 }, () => MEMBER);
    const wallet = makeWalletClient([hash1, hash2]);
    const pub = makePublicClient({
      receipts: [
        { status: "success", logs: [] },
        { status: "reverted", logs: [] },
      ],
    });

    await assert.rejects(
      () => batchGrantAccess(REGISTRY, 1n, "production", members, wallet, pub),
      (err) => {
        assert.match(err.message, new RegExp(hash2));
        return true;
      },
    );
  });

  it("createProject parses ProjectCreated log matching registryAddress case-insensitively", async function () {
    const wallet = makeWalletClient([TX_HASH]);
    const pub = makePublicClient({
      receipt: {
        status: "success",
        logs: [
          {
            address: REGISTRY.toUpperCase().replace("0X", "0x"),
            topics: [
              PROJECT_CREATED_TOPIC,
              "0x000000000000000000000000000000000000000000000000000000000000002a",
            ],
          },
        ],
      },
    });

    const projectId = await createProject(REGISTRY, "my-app", wallet, pub);
    assert.equal(projectId, 42n);
  });

  it("createProject ignores ProjectCreated logs from another address and throws without fallback", async function () {
    let readCalled = false;
    const wallet = makeWalletClient([TX_HASH]);
    const pub = makePublicClient({
      receipt: {
        status: "success",
        logs: [
          {
            address: OTHER_CONTRACT,
            topics: [
              PROJECT_CREATED_TOPIC,
              "0x000000000000000000000000000000000000000000000000000000000000002a",
            ],
          },
        ],
      },
      onReadContract: async () => {
        readCalled = true;
        return 99n;
      },
    });

    await assert.rejects(
      () => createProject(REGISTRY, "my-app", wallet, pub),
      (err) => {
        assert.match(err.message, /ProjectCreated/);
        assert.match(err.message, new RegExp(TX_HASH));
        return true;
      },
    );
    assert.equal(readCalled, false);
  });

  it("createProject throws with tx hash when ProjectCreated log is missing", async function () {
    let readCalled = false;
    const wallet = makeWalletClient([TX_HASH]);
    const pub = makePublicClient({
      receipt: { status: "success", logs: [] },
      onReadContract: async () => {
        readCalled = true;
        return 99n;
      },
    });

    await assert.rejects(
      () => createProject(REGISTRY, "my-app", wallet, pub),
      (err) => {
        assert.match(err.message, /ProjectCreated/);
        assert.match(err.message, new RegExp(TX_HASH));
        return true;
      },
    );
    assert.equal(readCalled, false);
  });
});
