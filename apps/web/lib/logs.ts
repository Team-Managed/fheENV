import {
  keccak256,
  parseAbiItem,
  toBytes,
  type AbiEvent,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem";
import { REGISTRY_ABI } from "./contracts";
import {
  reconstructOwnedProjects,
  type OwnedProject,
  type ProjectOwnershipEvent,
} from "./project-ownership";

export function normalizeEnvName(envName: string): string {
  const normalized = envName.trim().toLowerCase();
  if (!normalized) {
    throw new Error("Environment name cannot be empty.");
  }
  return normalized;
}

export interface ChunkedLogClient {
  getBlockNumber(): Promise<bigint>;
  getLogs(params: {
    address: Address;
    event: AbiEvent;
    args?: Record<string, unknown>;
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<readonly unknown[]>;
}

const PROJECT_CREATED_EVENT = parseAbiItem(
  "event ProjectCreated(uint256 indexed projectId, address indexed owner, string name)",
);
const OWNER_ADDED_EVENT = parseAbiItem(
  "event OwnerAdded(uint256 indexed projectId, address indexed newOwner)",
);
const OWNER_REMOVED_EVENT = parseAbiItem(
  "event OwnerRemoved(uint256 indexed projectId, address indexed removedOwner)",
);

export async function getLogsChunked<TLog = unknown>(params: {
  client: ChunkedLogClient;
  address: Address;
  event: AbiEvent;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  initialChunkSize?: bigint;
  signal?: AbortSignal;
}): Promise<TLog[]> {
  if (params.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  const latestBlock = params.toBlock ?? (await params.client.getBlockNumber());
  if (params.fromBlock > latestBlock) return [];

  const minChunkSize = 100n;
  let chunkSize = params.initialChunkSize ?? 10_000n;
  if (chunkSize < minChunkSize) chunkSize = minChunkSize;

  const logs: TLog[] = [];
  let cursor = params.fromBlock;

  while (cursor <= latestBlock) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const end = cursor + chunkSize - 1n;
    const toBlock = end < latestBlock ? end : latestBlock;
    try {
      const batch = await params.client.getLogs({
        address: params.address,
        event: params.event,
        args: params.args,
        fromBlock: cursor,
        toBlock,
      });
      logs.push(...(batch as TLog[]));
      cursor = toBlock + 1n;
    } catch (error) {
      if (chunkSize <= minChunkSize) throw error;
      const halved = chunkSize / 2n;
      chunkSize = halved < minChunkSize ? minChunkSize : halved;
    }
  }

  return logs;
}

interface DecodedOwnershipLog {
  args: {
    projectId?: bigint;
    owner?: string;
    name?: string;
    newOwner?: string;
    removedOwner?: string;
  };
  blockNumber: bigint;
  logIndex: number;
}

export async function fetchOwnedProjectsFromLogs(
  client: ChunkedLogClient,
  registryAddress: Address,
  account: Address,
  deployBlock: bigint,
  signal?: AbortSignal,
): Promise<OwnedProject[]> {
  const latestBlock = await client.getBlockNumber();
  const [createdLogs, addedLogs, removedLogs] = await Promise.all([
    getLogsChunked<DecodedOwnershipLog>({
      client,
      address: registryAddress,
      event: PROJECT_CREATED_EVENT,
      fromBlock: deployBlock,
      toBlock: latestBlock,
      signal,
    }),
    getLogsChunked<DecodedOwnershipLog>({
      client,
      address: registryAddress,
      event: OWNER_ADDED_EVENT,
      args: { newOwner: account },
      fromBlock: deployBlock,
      toBlock: latestBlock,
      signal,
    }),
    getLogsChunked<DecodedOwnershipLog>({
      client,
      address: registryAddress,
      event: OWNER_REMOVED_EVENT,
      args: { removedOwner: account },
      fromBlock: deployBlock,
      toBlock: latestBlock,
      signal,
    }),
  ]);

  const events: ProjectOwnershipEvent[] = [];
  for (const log of createdLogs) {
    const { projectId, owner, name } = log.args;
    if (projectId === undefined || owner === undefined || name === undefined) continue;
    events.push({
      kind: "created",
      projectId,
      owner,
      name,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
    });
  }
  for (const log of addedLogs) {
    const { projectId, newOwner } = log.args;
    if (projectId === undefined || newOwner === undefined) continue;
    events.push({
      kind: "added",
      projectId,
      owner: newOwner,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
    });
  }
  for (const log of removedLogs) {
    const { projectId, removedOwner } = log.args;
    if (projectId === undefined || removedOwner === undefined) continue;
    events.push({
      kind: "removed",
      projectId,
      owner: removedOwner,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
    });
  }

  return reconstructOwnedProjects(events, account);
}

const ACCESS_GRANTED_EVENT = parseAbiItem(
  "event AccessGranted(uint256 indexed projectId, bytes32 indexed envHash, address indexed member)",
);
const ACCESS_REVOKED_EVENT = parseAbiItem(
  "event AccessRevoked(uint256 indexed projectId, bytes32 indexed envHash, address indexed member)",
);

export interface AccessMembershipEvent {
  kind: "grant" | "revoke";
  member: Address;
  blockNumber: bigint;
  logIndex: number;
}

export function reduceActiveMembers(events: readonly AccessMembershipEvent[]): Address[] {
  const state = new Map<string, { address: Address; active: boolean }>();
  const ordered = [...events].sort((left, right) =>
    left.blockNumber === right.blockNumber
      ? left.logIndex - right.logIndex
      : left.blockNumber < right.blockNumber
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

interface DecodedAccessLog {
  args: {
    member?: Address;
  };
  blockNumber: bigint;
  logIndex: number;
}

export async function fetchActiveMembersFromLogs(
  client: ChunkedLogClient,
  registryAddress: Address,
  projectId: bigint,
  envName: string,
  deployBlock: bigint,
  signal?: AbortSignal,
): Promise<Address[]> {
  const envHash = keccak256(toBytes(normalizeEnvName(envName)));
  const latestBlock = await client.getBlockNumber();
  const [grantedLogs, revokedLogs] = await Promise.all([
    getLogsChunked<DecodedAccessLog>({
      client,
      address: registryAddress,
      event: ACCESS_GRANTED_EVENT,
      args: { projectId, envHash },
      fromBlock: deployBlock,
      toBlock: latestBlock,
      signal,
    }),
    getLogsChunked<DecodedAccessLog>({
      client,
      address: registryAddress,
      event: ACCESS_REVOKED_EVENT,
      args: { projectId, envHash },
      fromBlock: deployBlock,
      toBlock: latestBlock,
      signal,
    }),
  ]);

  const events: AccessMembershipEvent[] = [];
  for (const log of grantedLogs) {
    if (!log.args.member) continue;
    events.push({
      kind: "grant",
      member: log.args.member,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
    });
  }
  for (const log of revokedLogs) {
    if (!log.args.member) continue;
    events.push({
      kind: "revoke",
      member: log.args.member,
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
    });
  }

  return reduceActiveMembers(events);
}

export async function regrantMembersInBatches(params: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  account: Address;
  registryAddress: Address;
  projectId: bigint;
  envName: string;
  members: readonly Address[];
}): Promise<void> {
  if (params.members.length === 0) return;
  const normalizedEnv = normalizeEnvName(params.envName);

  for (let offset = 0; offset < params.members.length; offset += 100) {
    const chunk = params.members.slice(offset, offset + 100);
    const { request } = await params.publicClient.simulateContract({
      address: params.registryAddress,
      abi: REGISTRY_ABI,
      functionName: "batchGrantAccess",
      args: [params.projectId, normalizedEnv, chunk],
      account: params.account,
    });
    const hash = await params.walletClient.writeContract(request);
    await params.publicClient.waitForTransactionReceipt({ hash });
  }
}
