// ABI derived from compiled fheENVRegistry artifact (@fhenixprotocol/cofhe-contracts 1.0.0).
// externalEuint128 values are bytes32 handles verified with a single shared batch inputProof.
import { type PublicClient, type WalletClient, type Address, type Hex } from "viem";

// ── Types ──────────────────────────────────────────────────────────────────────

export interface EncryptedKeyPair {
  inKeyHigh: Hex; // bytes32 externalEuint128 handle
  inKeyLow: Hex; // bytes32 externalEuint128 handle
  inputProof: Hex; // single shared batch signature covering both handles
}

export interface EnvironmentData {
  aesKeyHigh: bigint; // ctHash of encrypted AES key high 128 bits
  aesKeyLow: bigint; // ctHash of encrypted AES key low 128 bits
  blobCid: string;
  version: bigint;
  updatedAt: bigint;
}

export interface AccessEvent {
  kind: "grant" | "revoke";
  member: Address;
  blockNumber: bigint;
  logIndex: number;
}

export function reduceAccessEvents(events: AccessEvent[]): Address[] {
  const state = new Map<string, { address: Address; active: boolean }>();
  const ordered = [...events].sort((a, b) =>
    a.blockNumber === b.blockNumber
      ? a.logIndex - b.logIndex
      : a.blockNumber < b.blockNumber
        ? -1
        : 1,
  );

  for (const event of ordered) {
    state.set(event.member.toLowerCase(), {
      address: event.member,
      active: event.kind === "grant",
    });
  }

  return [...state.values()].filter(({ active }) => active).map(({ address }) => address);
}

// ── ABI ───────────────────────────────────────────────────────────────────────

const REGISTRY_ABI = [
  {
    inputs: [{ internalType: "string", name: "name", type: "string" }],
    name: "createProject",
    outputs: [{ internalType: "uint256", name: "projectId", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
      { internalType: "externalEuint128", name: "inKeyHigh", type: "bytes32" },
      { internalType: "externalEuint128", name: "inKeyLow", type: "bytes32" },
      { internalType: "bytes", name: "inputProof", type: "bytes" },
      { internalType: "string", name: "blobCid", type: "string" },
      { internalType: "uint256", name: "expectedVersion", type: "uint256" },
    ],
    name: "updateEnvironment",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
    ],
    name: "getEnvironment",
    outputs: [
      { internalType: "euint128", name: "aesKeyHigh", type: "bytes32" },
      { internalType: "euint128", name: "aesKeyLow", type: "bytes32" },
      { internalType: "string", name: "blobCid", type: "string" },
      { internalType: "uint256", name: "version", type: "uint256" },
      { internalType: "uint256", name: "updatedAt", type: "uint256" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
      { internalType: "address", name: "member", type: "address" },
    ],
    name: "grantAccess",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
      { internalType: "address", name: "member", type: "address" },
    ],
    name: "revokeAccess",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
      { internalType: "address[]", name: "newMembers", type: "address[]" },
    ],
    name: "batchGrantAccess",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ internalType: "string", name: "envName", type: "string" }],
    name: "envNameToHash",
    outputs: [{ internalType: "bytes32", name: "", type: "bytes32" }],
    stateMutability: "pure",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "string", name: "envName", type: "string" },
      { internalType: "address", name: "member", type: "address" },
    ],
    name: "hasAccess",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "nextProjectId",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    name: "AccessGranted",
    type: "event",
    inputs: [
      { name: "projectId", type: "uint256", indexed: true },
      { name: "envHash", type: "bytes32", indexed: true },
      { name: "member", type: "address", indexed: true },
    ],
  },
  {
    name: "AccessRevoked",
    type: "event",
    inputs: [
      { name: "projectId", type: "uint256", indexed: true },
      { name: "envHash", type: "bytes32", indexed: true },
      { name: "member", type: "address", indexed: true },
    ],
  },
  {
    inputs: [
      { internalType: "uint256", name: "projectId", type: "uint256" },
      { internalType: "address", name: "ownerToRemove", type: "address" },
    ],
    name: "removeOwner",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    name: "OwnerRemoved",
    type: "event",
    inputs: [
      { name: "projectId", type: "uint256", indexed: true },
      { name: "removedOwner", type: "address", indexed: true },
    ],
  },
] as const;

export function normalizeEnvName(envName: string): string {
  const normalized = envName.trim().toLowerCase();
  if (!normalized) {
    throw new Error("Environment name cannot be empty.");
  }
  return normalized;
}

export interface ChunkedEventLog {
  blockNumber: bigint | null;
  logIndex: number | null;
  args?: Record<string, unknown>;
}

export async function getLogsChunked<
  TEvent extends { type: "event"; name: string; inputs: readonly unknown[] },
  TLog extends ChunkedEventLog = ChunkedEventLog,
>(params: {
  publicClient: PublicClient;
  address: Address;
  event: TEvent;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  initialChunkSize?: bigint;
}): Promise<TLog[]> {
  const latestBlock = params.toBlock ?? (await params.publicClient.getBlockNumber());
  if (params.fromBlock > latestBlock) return [];

  const minChunkSize = 100n;
  let chunkSize = params.initialChunkSize ?? 10_000n;
  if (chunkSize < minChunkSize) chunkSize = minChunkSize;

  const logs: TLog[] = [];
  let cursor = params.fromBlock;

  while (cursor <= latestBlock) {
    const end = cursor + chunkSize - 1n;
    const toBlock = end < latestBlock ? end : latestBlock;
    try {
      const batch = await params.publicClient.getLogs({
        address: params.address,
        event: params.event as never,
        args: params.args as never,
        fromBlock: cursor,
        toBlock,
      });
      logs.push(...(batch as unknown as TLog[]));
      cursor = toBlock + 1n;
    } catch (error) {
      if (chunkSize <= minChunkSize) throw error;
      const halved = chunkSize / 2n;
      chunkSize = halved < minChunkSize ? minChunkSize : halved;
    }
  }

  return logs;
}

// ── Read helpers ───────────────────────────────────────────────────────────────

export async function getEnvironment(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  publicClient: PublicClient,
): Promise<EnvironmentData> {
  const normalizedEnvName = normalizeEnvName(envName);
  const result = (await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "getEnvironment",
    args: [projectId, normalizedEnvName],
  })) as unknown as [bigint, bigint, string, bigint, bigint];

  return {
    aesKeyHigh: result[0],
    aesKeyLow: result[1],
    blobCid: result[2],
    version: result[3],
    updatedAt: result[4],
  };
}

/**
 * UX preflight check for whether an address is currently marked active on-chain.
 * Note: This is a UX guard only — not a cryptographic boundary. The real boundary
 * for the current version is the fresh AES-256 key and new FHE ciphertext handles.
 */
export async function hasAccess(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  member: Address,
  publicClient: PublicClient,
): Promise<boolean> {
  const normalizedEnvName = normalizeEnvName(envName);
  return (await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "hasAccess",
    args: [projectId, normalizedEnvName, member],
  })) as boolean;
}

// ── Write helpers ──────────────────────────────────────────────────────────────

async function waitForSuccessfulReceipt(publicClient: PublicClient, hash: Hex, action: string) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`${action} transaction reverted on-chain (tx: ${hash}).`);
  }
  return receipt;
}

export async function createProject(
  registryAddress: Address,
  name: string,
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<bigint> {
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");

  const hash = await walletClient.writeContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "createProject",
    args: [name],
    account,
    chain: walletClient.chain ?? null,
  });
  const receipt = await waitForSuccessfulReceipt(publicClient, hash, "createProject");

  // Parse ProjectCreated log to get projectId
  // keccak256("ProjectCreated(uint256,address,string)")
  const projectCreatedTopic =
    "0x9d9ec461f162f3f4fdb9f6d189bfe13c59e48d8acd23a4c3bfcf7cc0fe4e84ed" as Hex;
  const expectedRegistryAddress = registryAddress.toLowerCase();

  for (const log of receipt.logs) {
    if (
      log.address.toLowerCase() === expectedRegistryAddress &&
      log.topics[0] === projectCreatedTopic &&
      log.topics[1]
    ) {
      return BigInt(log.topics[1]);
    }
  }

  throw new Error(
    `createProject succeeded on-chain (tx: ${hash}) but ProjectCreated event from ${registryAddress} was missing.`,
  );
}

export async function updateEnvironment(
  registryAddress: Address,
  params: {
    projectId: bigint;
    envName: string;
    inKeyHigh: Hex;
    inKeyLow: Hex;
    inputProof: Hex;
    blobCid: string;
    expectedVersion: bigint;
  },
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<void> {
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");

  const normalizedEnvName = normalizeEnvName(params.envName);
  const hash = await walletClient.writeContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "updateEnvironment",
    args: [
      params.projectId,
      normalizedEnvName,
      params.inKeyHigh,
      params.inKeyLow,
      params.inputProof,
      params.blobCid,
      params.expectedVersion,
    ],
    account,
    chain: walletClient.chain ?? null,
  });
  await waitForSuccessfulReceipt(publicClient, hash, "updateEnvironment");
}

export async function grantAccess(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  member: Address,
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<void> {
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");
  const normalizedEnvName = normalizeEnvName(envName);

  const hash = await walletClient.writeContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "grantAccess",
    args: [projectId, normalizedEnvName, member],
    account,
    chain: walletClient.chain ?? null,
  });
  await waitForSuccessfulReceipt(publicClient, hash, "grantAccess");
}

export async function revokeAccess(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  member: Address,
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<void> {
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");
  const normalizedEnvName = normalizeEnvName(envName);

  const hash = await walletClient.writeContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "revokeAccess",
    args: [projectId, normalizedEnvName, member],
    account,
    chain: walletClient.chain ?? null,
  });
  await waitForSuccessfulReceipt(publicClient, hash, "revokeAccess");
}

export async function removeOwner(
  registryAddress: Address,
  projectId: bigint,
  ownerToRemove: Address,
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<void> {
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");

  const hash = await walletClient.writeContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "removeOwner",
    args: [projectId, ownerToRemove],
    account,
    chain: walletClient.chain ?? null,
  });
  await waitForSuccessfulReceipt(publicClient, hash, "removeOwner");
}

export async function batchGrantAccess(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  members: Address[],
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<void> {
  if (members.length === 0) return;
  const account = walletClient.account;
  if (!account) throw new Error("WalletClient has no account");
  const normalizedEnvName = normalizeEnvName(envName);

  // Contract caps batch at 100; split if needed
  for (let i = 0; i < members.length; i += 100) {
    const chunk = members.slice(i, i + 100);
    const hash = await walletClient.writeContract({
      address: registryAddress,
      abi: REGISTRY_ABI,
      functionName: "batchGrantAccess",
      args: [projectId, normalizedEnvName, chunk],
      account,
      chain: walletClient.chain ?? null,
    });
    await waitForSuccessfulReceipt(publicClient, hash, "batchGrantAccess");
  }
}

/**
 * Returns the set of addresses currently in the access list for an env
 * by replaying AccessGranted / AccessRevoked events from the chain.
 */
export async function getActiveMembers(
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  publicClient: PublicClient,
  fromBlock: bigint,
): Promise<Address[]> {
  const normalizedEnvName = normalizeEnvName(envName);
  const envHash = (await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "envNameToHash",
    args: [normalizedEnvName],
  })) as `0x${string}`;

  const grantedEvent = REGISTRY_ABI.find(
    (x) => x.type === "event" && x.name === "AccessGranted",
  ) as (typeof REGISTRY_ABI)[number] & { type: "event" };
  const revokedEvent = REGISTRY_ABI.find(
    (x) => x.type === "event" && x.name === "AccessRevoked",
  ) as (typeof REGISTRY_ABI)[number] & { type: "event" };

  const latestBlock = await publicClient.getBlockNumber();
  const [grantedLogs, revokedLogs] = await Promise.all([
    getLogsChunked({
      publicClient,
      address: registryAddress,
      event: grantedEvent,
      args: { projectId, envHash },
      fromBlock,
      toBlock: latestBlock,
    }),
    getLogsChunked({
      publicClient,
      address: registryAddress,
      event: revokedEvent,
      args: { projectId, envHash },
      fromBlock,
      toBlock: latestBlock,
    }),
  ]);

  const normalize = (log: ChunkedEventLog, kind: AccessEvent["kind"]): AccessEvent | null => {
    const member = (log.args ?? {}).member as Address | undefined;
    if (!member) return null;
    if (log.blockNumber === null || log.logIndex === null) {
      throw new Error("Access event is missing block ordering metadata.");
    }
    return { kind, member, blockNumber: log.blockNumber, logIndex: log.logIndex };
  };

  return reduceAccessEvents(
    [
      ...grantedLogs.map((log) => normalize(log, "grant")),
      ...revokedLogs.map((log) => normalize(log, "revoke")),
    ].filter((event): event is AccessEvent => event !== null),
  );
}
