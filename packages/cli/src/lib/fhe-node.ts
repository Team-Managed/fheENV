import { createCofheConfig, createCofheClient } from "@cofhe/sdk/node";
import { getChainById } from "@cofhe/sdk/chains";
import { Encryptable, FheTypes } from "@cofhe/sdk";
import { type PublicClient, type WalletClient } from "viem";
import { type InEuint128 } from "./contracts-node";

// Re-export for command use
export { Encryptable, FheTypes };

export interface FheEncryptedUint128 {
  ctHash: bigint;
  securityZone: number;
  utype: number;
  signature: `0x${string}`;
}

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

function normalizeEncryptedUint128(encrypted: {
  ctHash: bigint;
  securityZone: number;
  utype: number | bigint;
  signature: string;
}): FheEncryptedUint128 {
  return {
    ctHash: encrypted.ctHash,
    securityZone: encrypted.securityZone,
    utype: Number(encrypted.utype),
    signature: encrypted.signature as `0x${string}`,
  };
}

export async function fheEncryptUint128(
  client: NodeCofheClient,
  value: bigint,
  account: `0x${string}`,
  chainId: number,
): Promise<FheEncryptedUint128> {
  const [encrypted] = await client
    .encryptInputs([Encryptable.uint128(value)])
    .setAccount(account)
    .setChainId(chainId)
    .execute();
  return normalizeEncryptedUint128(encrypted);
}

export async function fheEncryptUint128Pair(
  client: Pick<NodeCofheClient, "encryptInputs">,
  high: bigint,
  low: bigint,
  account: `0x${string}`,
  chainId: number,
): Promise<[FheEncryptedUint128, FheEncryptedUint128]> {
  const [encHigh, encLow] = await client
    .encryptInputs([Encryptable.uint128(high), Encryptable.uint128(low)])
    .setAccount(account)
    .setChainId(chainId)
    .execute();
  return [normalizeEncryptedUint128(encHigh), normalizeEncryptedUint128(encLow)];
}

export async function fheDecryptUint128(
  client: NodeCofheClient,
  ctHash: bigint,
  chainId: number,
  _publicClient: PublicClient,
  _walletClient: WalletClient,
): Promise<bigint> {
  // getOrCreateSelfPermit uses the already-connected client — no args needed
  await client.permits.getOrCreateSelfPermit();
  const value = await client.decryptForView(ctHash, FheTypes.Uint128).setChainId(chainId).execute();
  return value as bigint;
}

export async function fheDecryptUint128Pair(
  client: Pick<NodeCofheClient, "permits" | "decryptForView">,
  highHandle: bigint,
  lowHandle: bigint,
  chainId: number,
): Promise<[bigint, bigint]> {
  await client.permits.getOrCreateSelfPermit();
  const [high, low] = await Promise.all([
    client.decryptForView(highHandle, FheTypes.Uint128).setChainId(chainId).execute(),
    client.decryptForView(lowHandle, FheTypes.Uint128).setChainId(chainId).execute(),
  ]);
  return [high as bigint, low as bigint];
}

export function toInEuint128(enc: FheEncryptedUint128): InEuint128 {
  return {
    ctHash: enc.ctHash,
    securityZone: enc.securityZone,
    utype: enc.utype,
    signature: enc.signature,
  };
}
