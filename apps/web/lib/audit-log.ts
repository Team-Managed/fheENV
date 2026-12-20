import { decodeEventLog, parseAbiItem, type AbiEvent, type Hex } from "viem";
import { REGISTRY_ABI } from "./contracts";

export type AuditEventName =
  | "ProjectCreated"
  | "EnvironmentUpdated"
  | "AccessGranted"
  | "AccessRevoked"
  | "OwnerAdded"
  | "OwnerRemoved"
  | "ProjectOwnershipTransferred";

export const AUDIT_EVENT_ITEMS: readonly AbiEvent[] = [
  parseAbiItem(
    "event ProjectCreated(uint256 indexed projectId, address indexed owner, string name)",
  ),
  parseAbiItem(
    "event EnvironmentUpdated(uint256 indexed projectId, bytes32 indexed envHash, string blobCid, uint256 version)",
  ),
  parseAbiItem(
    "event AccessGranted(uint256 indexed projectId, bytes32 indexed envHash, address indexed member)",
  ),
  parseAbiItem(
    "event AccessRevoked(uint256 indexed projectId, bytes32 indexed envHash, address indexed member)",
  ),
  parseAbiItem("event OwnerAdded(uint256 indexed projectId, address indexed newOwner)"),
  parseAbiItem("event OwnerRemoved(uint256 indexed projectId, address indexed removedOwner)"),
  parseAbiItem(
    "event ProjectOwnershipTransferred(uint256 indexed projectId, address indexed previousPrimaryOwner, address indexed newPrimaryOwner)",
  ),
];

export const AUDIT_EVENT_STYLES: Record<
  AuditEventName,
  { label: string; color: string; dot: string }
> = {
  ProjectCreated: { label: "Project Created", color: "text-brand-blue", dot: "bg-brand-blue" },
  EnvironmentUpdated: {
    label: "Key Rotated",
    color: "text-indigo-400",
    dot: "bg-indigo-400",
  },
  AccessGranted: { label: "Access Granted", color: "text-green-400", dot: "bg-green-400" },
  AccessRevoked: { label: "Access Revoked", color: "text-red-400", dot: "bg-red-400" },
  OwnerAdded: { label: "Owner Added", color: "text-cyan-400", dot: "bg-cyan-400" },
  OwnerRemoved: { label: "Owner Removed", color: "text-orange-400", dot: "bg-orange-400" },
  ProjectOwnershipTransferred: {
    label: "Ownership Transferred",
    color: "text-amber-400",
    dot: "bg-amber-400",
  },
};

export const AUDIT_EVENT_TYPES: Record<AuditEventName, string> = {
  ProjectCreated: "project_created",
  EnvironmentUpdated: "rotation",
  AccessGranted: "access_granted",
  AccessRevoked: "access_revoked",
  OwnerAdded: "owner_added",
  OwnerRemoved: "owner_removed",
  ProjectOwnershipTransferred: "ownership_transferred",
};

export interface RawRegistryLog {
  blockNumber: bigint | number | null;
  logIndex: number | null;
  transactionHash: Hex | null;
  data: Hex;
  topics: readonly (Hex | null)[];
  timestamp?: string;
}

export interface AuditEntry {
  eventName: AuditEventName;
  label: string;
  color: string;
  dot: string;
  blockNumber: number;
  timestamp: string;
  transactionHash: Hex;
  logIndex: number;
  actor: string;
  target: string;
  environment: string;
  newCid: string;
  version: string;
  expiresAt: string;
}

export function decodeRegistryAuditLog(log: RawRegistryLog, projectId: bigint): AuditEntry | null {
  if (log.blockNumber === null || log.logIndex === null || log.transactionHash === null) {
    return null;
  }
  const topics = log.topics.filter((topic): topic is Hex => topic !== null);
  if (topics.length === 0) return null;

  try {
    const decoded = decodeEventLog({
      abi: REGISTRY_ABI,
      data: log.data,
      topics: topics as [Hex, ...Hex[]],
      strict: true,
    });

    if (!("projectId" in decoded.args) || decoded.args.projectId !== projectId) return null;
    if (!(decoded.eventName in AUDIT_EVENT_STYLES)) return null;

    const eventName = decoded.eventName as AuditEventName;
    let actor = "";
    let target = "";
    let environment = "";
    let newCid = "";
    let version = "";

    switch (decoded.eventName) {
      case "ProjectCreated":
        actor = decoded.args.owner;
        target = decoded.args.owner;
        break;
      case "EnvironmentUpdated":
        environment = decoded.args.envHash;
        newCid = decoded.args.blobCid;
        version = decoded.args.version.toString();
        break;
      case "AccessGranted":
      case "AccessRevoked":
        environment = decoded.args.envHash;
        target = decoded.args.member;
        break;
      case "OwnerAdded":
        target = decoded.args.newOwner;
        break;
      case "OwnerRemoved":
        target = decoded.args.removedOwner;
        break;
      case "ProjectOwnershipTransferred":
        actor = decoded.args.previousPrimaryOwner;
        target = decoded.args.newPrimaryOwner;
        break;
      default:
        return null;
    }

    return {
      eventName,
      ...AUDIT_EVENT_STYLES[eventName],
      blockNumber: Number(log.blockNumber),
      timestamp: log.timestamp ?? "",
      transactionHash: log.transactionHash,
      logIndex: log.logIndex,
      actor,
      target,
      environment,
      newCid,
      version,
      expiresAt: "",
    };
  } catch {
    return null;
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const concurrency = Math.max(1, Math.min(limit, items.length || 1));
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await worker(items[current] as T);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
