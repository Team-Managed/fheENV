"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { usePublicClient } from "wagmi";
import { type Hex } from "viem";
import { CHAIN_ID, REGISTRY_ADDRESS, REGISTRY_DEPLOY_BLOCK } from "@/lib/contracts";
import { getLogsChunked, type ChunkedLogClient } from "@/lib/logs";
import {
  AUDIT_EVENT_ITEMS,
  AUDIT_EVENT_TYPES,
  decodeRegistryAuditLog,
  mapWithConcurrency,
  type AuditEntry,
  type RawRegistryLog,
} from "@/lib/audit-log";

type Props = { projectId: bigint };

const CONCURRENCY_LIMIT = 5;

function shortHex(value: string) {
  return value ? `${value.slice(0, 8)}...${value.slice(-6)}` : "";
}

function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export function AuditLog({ projectId }: Props) {
  const publicClient = usePublicClient({ chainId: CHAIN_ID });
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(() => REGISTRY_DEPLOY_BLOCK !== null);
  const [error, setError] = useState<string | null>(null);

  const configurationError =
    REGISTRY_DEPLOY_BLOCK === null
      ? "NEXT_PUBLIC_REGISTRY_DEPLOY_BLOCK must be set to the registry deployment block."
      : null;
  const displayError = configurationError ?? error;

  useEffect(() => {
    if (!publicClient || REGISTRY_DEPLOY_BLOCK === null) return;
    const client = publicClient;
    const chunkClient = publicClient as unknown as ChunkedLogClient;
    const deployBlock = REGISTRY_DEPLOY_BLOCK;
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      setError(null);

      try {
        const latestBlock = await client.getBlockNumber();
        const perEventLogs = await Promise.all(
          AUDIT_EVENT_ITEMS.map((event) =>
            getLogsChunked<RawRegistryLog>({
              client: chunkClient,
              address: REGISTRY_ADDRESS,
              event,
              args: { projectId },
              fromBlock: deployBlock,
              toBlock: latestBlock,
              signal: controller.signal,
            }),
          ),
        );

        if (controller.signal.aborted) return;

        const entries = perEventLogs
          .flat()
          .map((log) => decodeRegistryAuditLog(log, projectId))
          .filter((entry): entry is AuditEntry => entry !== null)
          .sort(
            (left, right) => right.blockNumber - left.blockNumber || right.logIndex - left.logIndex,
          );

        const uniqueBlocks = [...new Set(entries.map((entry) => entry.blockNumber))];
        const blockTimestampPairs = await mapWithConcurrency(
          uniqueBlocks,
          CONCURRENCY_LIMIT,
          async (blockNumber) => {
            if (controller.signal.aborted) return [blockNumber, ""] as const;
            try {
              const block = await client.getBlock({ blockNumber: BigInt(blockNumber) });
              return [blockNumber, new Date(Number(block.timestamp) * 1000).toISOString()] as const;
            } catch {
              return [blockNumber, ""] as const;
            }
          },
        );
        const timestampsByBlock = new Map(blockTimestampPairs);

        const missingActorTxs = [
          ...new Set(entries.filter((entry) => !entry.actor).map((entry) => entry.transactionHash)),
        ];
        const actorPairs = await mapWithConcurrency(
          missingActorTxs,
          CONCURRENCY_LIMIT,
          async (hash: Hex) => {
            if (controller.signal.aborted) return [hash, ""] as const;
            try {
              const tx = await client.getTransaction({ hash });
              return [hash, tx.from] as const;
            } catch {
              return [hash, ""] as const;
            }
          },
        );
        const actorsByTransaction = new Map(actorPairs);

        if (controller.signal.aborted) return;

        setLogs(
          entries.map((entry) => ({
            ...entry,
            timestamp: entry.timestamp || timestampsByBlock.get(entry.blockNumber) || "",
            actor: entry.actor || actorsByTransaction.get(entry.transactionHash) || "",
          })),
        );
      } catch (caught: unknown) {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load audit events.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [projectId, publicClient]);

  function downloadCsv() {
    const headers = [
      "Timestamp",
      "Event type",
      "Actor address",
      "Subject address",
      "Environment hash",
      "New CID",
      "Version",
      "Tx hash",
      "Project ID",
    ];
    const rows = logs.map((log) =>
      [
        log.timestamp,
        AUDIT_EVENT_TYPES[log.eventName],
        log.actor,
        log.target,
        log.environment,
        log.newCid,
        log.version,
        log.transactionHash,
        projectId.toString(),
      ]
        .map(csvCell)
        .join(","),
    );
    const blob = new Blob([[headers.join(","), ...rows].join("\n") + "\n"], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `fheenv-project-${projectId}-audit.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      className="rounded-xl border border-white/8 bg-white/3 p-6"
      aria-labelledby="audit-log-heading"
    >
      <div className="mb-5 flex items-center justify-between gap-4">
        <h2
          id="audit-log-heading"
          className="text-xs font-semibold uppercase tracking-widest text-slate-400"
        >
          On-chain Audit Evidence
        </h2>
        <button
          type="button"
          onClick={downloadCsv}
          disabled={logs.length === 0}
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-300 transition-colors hover:border-brand-blue/60 hover:text-brand-blue disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="size-3.5" /> Export CSV
        </button>
      </div>

      {loading && (
        <p className="animate-pulse font-mono text-xs text-brand-blue">
          Loading indexed on-chain events...
        </p>
      )}
      {displayError && <p className="font-mono text-xs text-red-400">{displayError}</p>}
      {!loading && !displayError && logs.length === 0 && (
        <p className="text-xs text-slate-500">No on-chain events recorded for this project.</p>
      )}

      {!loading && !displayError && logs.length > 0 && (
        <ol className="space-y-3">
          {logs.map((log) => (
            <li key={`${log.transactionHash}-${log.logIndex}`} className="flex items-start gap-3">
              <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${log.dot}`} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={`text-xs font-semibold ${log.color}`}>{log.label}</span>
                  {log.version && (
                    <span className="font-mono text-xs text-slate-500">v{log.version}</span>
                  )}
                  {log.target && (
                    <span className="font-mono text-xs text-slate-500">{shortHex(log.target)}</span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  {log.timestamp && (
                    <time dateTime={log.timestamp}>{new Date(log.timestamp).toLocaleString()}</time>
                  )}
                  <span className="font-mono">#{log.blockNumber}</span>
                  {log.actor && <span className="font-mono">by {shortHex(log.actor)}</span>}
                  <a
                    href={`https://sepolia.etherscan.io/tx/${log.transactionHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand-blue transition-colors hover:text-brand-sand"
                  >
                    View transaction
                  </a>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
