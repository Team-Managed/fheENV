"use client";
import { use, useState } from "react";
import Link from "next/link";
import { useAccount, useReadContract } from "wagmi";
import { CHAIN_ID, REGISTRY_ABI, REGISTRY_ADDRESS } from "@/lib/contracts";
import { normalizeEnvName } from "@/lib/logs";
import { SecretsTable } from "@/components/SecretsTable";
import { PushEnvForm } from "@/components/PushEnvForm";
import { TeamManager } from "@/components/TeamManager";
import { ArrowLeft, ChevronRight, FolderLock } from "lucide-react";

type Props = { params: Promise<{ id: string; env: string }> };

const STANDARD_ENVS = ["production", "staging", "development"] as const;

export default function EnvironmentPage({ params }: Props) {
  const { id, env } = use(params);
  const projectId = BigInt(id);
  const envName = normalizeEnvName(decodeURIComponent(env));
  const { isConnected } = useAccount();
  const [refreshKey, setRefreshKey] = useState(0);

  type ProjectTuple = readonly [string, string, bigint, boolean];
  const { data: rawProject } = useReadContract({
    address: REGISTRY_ADDRESS,
    abi: REGISTRY_ABI,
    functionName: "projects",
    args: [projectId],
    chainId: CHAIN_ID,
  });
  const project = rawProject as unknown as ProjectTuple | undefined;

  const envTabs = STANDARD_ENVS.includes(envName as (typeof STANDARD_ENVS)[number])
    ? [...STANDARD_ENVS]
    : [...STANDARD_ENVS, envName];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <nav
            className="flex items-center gap-1.5 text-sm mb-3"
            style={{ color: "var(--text-muted)" }}
          >
            <Link href="/dashboard" className="hover:text-slate-200 transition-colors">
              Projects
            </Link>
            <ChevronRight className="size-3.5" />
            <Link href={`/project/${id}`} className="hover:text-slate-200 transition-colors">
              {project?.[0] ?? `#${id}`}
            </Link>
            <ChevronRight className="size-3.5" />
            <span className="font-mono text-slate-200 font-medium">{envName}</span>
          </nav>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold font-mono text-slate-100 tracking-tight">
              {envName}
            </h1>
            <Link
              href={`/project/${id}`}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full transition-colors"
              style={{ color: "var(--text-muted)", border: "1px solid var(--surface-border)" }}
            >
              <ArrowLeft className="size-3" /> Project overview
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {envTabs.map((tab) => {
            const active = tab === envName;
            return (
              <Link
                key={tab}
                href={`/project/${id}/env/${encodeURIComponent(tab)}`}
                className="px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold transition-all"
                style={{
                  background: active ? "var(--brand-blue)" : "var(--surface)",
                  color: active ? "#030712" : "var(--text-muted)",
                  border: active ? "1px solid transparent" : "1px solid var(--surface-border)",
                }}
              >
                {tab}
              </Link>
            );
          })}
        </div>
      </div>

      {!isConnected ? (
        <div
          className="rounded-xl p-10 text-center flex flex-col items-center gap-3"
          style={{ background: "var(--surface)", border: "1px solid var(--surface-border)" }}
        >
          <FolderLock className="size-6" style={{ color: "var(--brand-blue)" }} />
          <p className="text-sm font-semibold text-slate-200">Connect your wallet</p>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Connect an authorized member or owner wallet to decrypt secrets and manage access.
          </p>
        </div>
      ) : (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-start">
          <div className="space-y-8 min-w-0">
            <SecretsTable
              projectId={projectId}
              envName={envName}
              refreshKey={refreshKey}
              onUpdated={() => setRefreshKey((k) => k + 1)}
            />
            <PushEnvForm
              projectId={projectId}
              envName={envName}
              onUpdated={() => setRefreshKey((k) => k + 1)}
            />
          </div>
          <TeamManager
            projectId={projectId}
            envName={envName}
            refreshKey={refreshKey}
            onUpdated={() => setRefreshKey((k) => k + 1)}
          />
        </div>
      )}
    </div>
  );
}
