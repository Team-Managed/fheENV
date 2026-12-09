const assert = require("node:assert/strict");
const { initProject } = require("../src/commands/init");

describe("init service", function () {
  it("creates project, pins interactive signer address, and writes v2 config", async function () {
    const signerAddress = "0x1111111111111111111111111111111111111111";
    const registry = "0x2222222222222222222222222222222222222222";
    let writtenConfig;

    const result = await initProject(
      {
        name: "my-app",
        registry,
        rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
        chainId: 11155111,
        storageCredential: "keyring://storage/pinata/default",
        signer: {
          type: "walletconnect",
          credentialRef: "keyring://walletconnect/project-id",
        },
        securityMode: "production",
      },
      {
        verifyStorageCredential: async () => "jwt-token",
        createProject: async (name) => {
          assert.equal(name, "my-app");
          return 7n;
        },
        getBlockNumber: async () => 5_000_000n,
        signerAddress,
        writeConfig: (config) => {
          writtenConfig = config;
        },
      },
    );

    assert.equal(result.projectId, 7n);
    assert.equal(writtenConfig.projectId, 7);
    assert.equal(writtenConfig.deployedAtBlock, 5_000_000);
    assert.equal(writtenConfig.signer.expectedAddress, signerAddress);
    assert.equal(writtenConfig.storage.credentialRef, "keyring://storage/pinata/default");
  });
});
