import { createCofheConfig, createCofheClient } from "@cofhe/sdk/node";
import { getChainById } from "@cofhe/sdk/chains";
import { Encryptable, FheTypes } from "@cofhe/sdk";
import { type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { type EncryptedKeyPair } from "./contracts-node";

// Re-export for command use
export { Encryptable, FheTypes };

type NodeCofheClient = ReturnType<typeof createCofheClient>;

export async function createFheClient(
  chainId: number,
  publicClient: PublicClient,
  walletClient: WalletClient,
): Promise<NodeCofheClient> {
  const chain = getChainById(chainId);
  if (!chain) {
    throw new Error(`Unsupported chain ${chainId}.`);
  }
  const config = createCofheConfig({ supportedChains: [chain] });
  const client = createCofheClient(config);
  await client.connect(
    publicClient as unknown as Parameters<typeof client.connect>[0],
    walletClient as unknown as Parameters<typeof client.connect>[1],
  );
  return client;
}

export async function fheEncryptUint128Pair(
  client: Pick<NodeCofheClient, "encryptInputs">,
  high: bigint,
  low: bigint,
  account: Address,
  chainId: number,
  consumingContract: Address,
): Promise<EncryptedKeyPair> {
  const [inKeyHigh, inKeyLow, inputProof] = await client
    .encryptInputs([Encryptable.uint128(high), Encryptable.uint128(low)])
    .setAccount(account)
    .setChainId(chainId)
    .setConsumingContract(consumingContract)
    .execute();
  return {
    inKeyHigh: inKeyHigh as Hex,
    inKeyLow: inKeyLow as Hex,
    inputProof: inputProof as Hex,
  };
}

export async function fheDecryptUint128(
  client: NodeCofheClient,
  ctHash: bigint,
  chainId: number,
): Promise<bigint> {
  await client.acp.getOrCreateSelfACP(chainId);
  const value = await client
    .decryptForView(ctHash, FheTypes.Uint128)
    .withACP()
    .setChainId(chainId)
    .execute();
  return value as bigint;
}

export async function fheDecryptUint128Pair(
  client: Pick<NodeCofheClient, "acp" | "decryptForView">,
  highHandle: bigint,
  lowHandle: bigint,
  chainId: number,
): Promise<[bigint, bigint]> {
  await client.acp.getOrCreateSelfACP(chainId);
  const [high, low] = await Promise.all([
    client.decryptForView(highHandle, FheTypes.Uint128).withACP().setChainId(chainId).execute(),
    client.decryptForView(lowHandle, FheTypes.Uint128).withACP().setChainId(chainId).execute(),
  ]);
  return [high as bigint, low as bigint];
}
