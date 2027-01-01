import hre, { upgrades } from "hardhat";
import { expect } from "chai";
import { createPublicClient, createWalletClient, custom, type Address } from "viem";
import type { FheENVRegistry } from "../typechain-types/contracts";
import { createProject, revokeAccess } from "../packages/cli/src/lib/contracts-node";

describe("contracts-node on-chain receipt verification", function () {
  this.timeout(60000);

  let registry: FheENVRegistry;
  let registryAddress: Address;
  let ownerAddress: Address;
  let strangerAddress: Address;

  beforeEach(async function () {
    const [owner, stranger] = await hre.ethers.getSigners();
    ownerAddress = (await owner.getAddress()) as Address;
    strangerAddress = (await stranger.getAddress()) as Address;

    const Factory = await hre.ethers.getContractFactory("fheENVRegistry");
    registry = (await upgrades.deployProxy(Factory, [ownerAddress], {
      kind: "uups",
      initializer: "initialize",
    })) as unknown as FheENVRegistry;
    await registry.waitForDeployment();
    registryAddress = (await registry.getAddress()) as Address;
  });

  function createHardhatViemClients(account: Address, forceGas?: string) {
    const transport = custom({
      async request({ method, params }) {
        if (forceGas && method === "eth_sendTransaction" && Array.isArray(params) && params[0]) {
          const tx = { ...(params[0] as Record<string, unknown>), gas: forceGas };
          try {
            return await hre.network.provider.request({ method, params: [tx] });
          } catch (err) {
            // Hardhat mines reverting txs when gas is provided, but throws by default
            // (throwOnTransactionFailures: true). Return the mined tx hash so viem's
            // waitForTransactionReceipt reads the real on-chain reverted receipt (status 0x0).
            const block = (await hre.network.provider.request({
              method: "eth_getBlockByNumber",
              params: ["latest", false],
            })) as { transactions?: string[] } | null;
            const lastHash = block?.transactions?.[block.transactions.length - 1];
            if (lastHash) return lastHash;
            throw err;
          }
        }
        return hre.network.provider.request({ method, params });
      },
    });

    const publicClient = createPublicClient({ transport });
    const walletClient = createWalletClient({ account, transport });
    return { publicClient, walletClient };
  }

  it("createProject reads projectId from the real ProjectCreated log", async function () {
    const { publicClient, walletClient } = createHardhatViemClients(ownerAddress);
    const projectId = await createProject(registryAddress, "viem-app", walletClient, publicClient);
    expect(projectId).to.equal(0n);
  });

  it("revokeAccess throws with tx hash when a real on-chain transaction reverts", async function () {
    // Create project 0 as owner; stranger is not an owner so revokeAccess reverts on-chain.
    await registry.createProject("revert-test");

    // Hardhat's default eth_sendTransaction rejects reverting calls during gas estimation.
    // Supply a fixed gas limit so the transaction is mined with status 0x0 ("reverted").
    const { publicClient, walletClient } = createHardhatViemClients(strangerAddress, "0x7a120");

    let caught: Error | undefined;
    try {
      await revokeAccess(
        registryAddress,
        0n,
        "production",
        ownerAddress,
        walletClient,
        publicClient,
      );
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).to.be.an("error");
    expect(caught!.message).to.match(
      /revokeAccess transaction reverted on-chain \(tx: 0x[0-9a-f]{64}\)\./,
    );

    const txHashMatch = caught!.message.match(/0x[0-9a-f]{64}/);
    const receipt = await publicClient.getTransactionReceipt({
      hash: txHashMatch![0] as `0x${string}`,
    });
    expect(receipt.status).to.equal("reverted");
  });
});
