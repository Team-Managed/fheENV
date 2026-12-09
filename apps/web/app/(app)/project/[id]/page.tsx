"use client";
import { use, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { CHAIN_ID, REGISTRY_ABI, REGISTRY_ADDRESS, REGISTRY_DEPLOY_BLOCK } from "@/lib/contracts";
import { fetchOwnedProjectsFromLogs, type ChunkedLogClient } from "@/lib/logs";
import type { OwnedProject } from "@/lib/project-ownership";
import { AuditLog } from "@/components/AuditLog";
import {
  ArrowLeft,
  ChevronRight,
  FolderLock,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Plus,
} from "lucide-react";

type Props = { params: Promise<{ id: string }> };

const DEFAULT_ENVIRONMENTS = ["production", "staging", "development"] as const;

export default function ProjectPage({ params }: Props) {
  const { id } = use(params);
  const projectId = BigInt(id);
  const router = useRouter();
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: CHAIN_ID });

  type ProjectTuple = readonly [string, string, bigint, boolean];
  const { data: raw, isLoading } = useReadContract({
    address: REGISTRY_ADDRESS,
    abi: REGISTRY_ABI,
    functionName: "projects",
    args: [projectId],
    chainId: CHAIN_ID,
  });
  const project = raw as unknown as ProjectTuple | undefined;

  const [ownedProjects, setOwnedProjects] = useState<OwnedProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [customEnv, setCustomEnv] = useState("");
  const [customEnvError, setCustomEnvError] = useState<string | null>(null);

  useEffect(() => {
    if (!address || !publicClient || REGISTRY_DEPLOY_BLOCK === null) return;
    const account = address;
    const client = publicClient as unknown as ChunkedLogClient;
    const deployBlock = REGISTRY_DEPLOY_BLOCK;
    const controller = new AbortController();

    async function loadOwned() {
      setProjectsLoading(true);
      try {
        const projects = await fetchOwnedProjectsFromLogs(
          client,
          REGISTRY_ADDRESS,
          account,
          deployBlock,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setOwnedProjects(projects);
        }
      } catch {
        // Keep sidebar non-blocking if event log lookup fails.
      } finally {
        if (!controller.signal.aborted) {
          setProjectsLoading(false);
        }
      }
    }

    void loadOwned();
    return () => controller.abort();
  }, [address, publicClient]);

  function handleOpenCustomEnv(event: FormEvent) {
    event.preventDefault();
    const normalized = customEnv.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized)) {
      setCustomEnvError("Use 1-64 lowercase letters, digits, ., _, or -.");
      return;
    }
    setCustomEnvError(null);
    router.push(`/project/${projectId}/env/${encodeURIComponent(normalized)}`);
  }

  const activeInOwned = ownedProjects.some((item) => item.id === projectId);
  const sidebarProjects: OwnedProject[] =
    !activeInOwned && project?.[3]
      ? [...ownedProjects, { id: projectId, name: project[0] }].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
        )
      : ownedProjects;

  return (
    <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <Link
          href="/dashboard"
          className="flex items-center gap-2 text-sm font-medium text-slate-300 transition-colors hover:text-white"
        >
          <ArrowLeft className="size-4" />
          Back to dashboard
        </Link>

        <div
          className="mt-5 rounded-lg border p-2"
          style={{ background: "var(--surface)", borderColor: "var(--surface-border)" }}
        >
          <div
            className="flex items-center gap-2 px-2 py-2 text-xs font-bold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            <LayoutDashboard className="size-3.5" />
            Projects
          </div>
          <div className="mt-1 flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
            {projectsLoading ? (
              <div className="flex items-center gap-2 px-2 py-3 text-xs text-slate-500">
                <Loader2 className="size-3.5 animate-spin" />
                Loading projects
              </div>
            ) : (
              sidebarProjects.map((item) => {
                const active = item.id === projectId;
                return (
                  <Link
                    key={item.id.toString()}
                    href={`/project/${item.id}`}
                    aria-current={active ? "page" : undefined}
                    className="flex min-w-40 items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors lg:min-w-0"
                    style={{
                      background: active ? "rgba(45,212,191,0.1)" : "transparent",
                      color: active ? "var(--brand-blue)" : "var(--text-muted)",
                    }}
                  >
                    <FolderLock className="size-3.5 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </Link>
                );
              })
            )}
          </div>
        </div>
      </aside>

      <section className="min-w-0 space-y-10">
        <div>
          <nav
            className="flex items-center gap-1.5 text-sm mb-8"
            style={{ color: "var(--text-muted)" }}
          >
            <Link href="/dashboard" className="hover:text-slate-200 transition-colors">
              Projects
            </Link>
            <ChevronRight className="size-3.5" />
            <span className="text-slate-200 font-medium">
              {isLoading ? "…" : (project?.[0] ?? `#${id}`)}
            </span>
          </nav>

          {project && project[3] && (
            <div className="pb-8" style={{ borderBottom: "1px solid var(--surface-border)" }}>
              <h1 className="text-2xl font-bold text-slate-100 tracking-tight">{project[0]}</h1>
              <p className="text-xs font-mono mt-2" style={{ color: "var(--text-muted)" }}>
                Owner:{" "}
                <span className="text-slate-300">
                  {project[1].slice(0, 10)}…{project[1].slice(-8)}
                </span>
              </p>
              <p className="mt-3 text-sm" style={{ color: "var(--text-muted)" }}>
                Manage encrypted environments, team permissions, and on-chain audit evidence for
                Project #{projectId.toString()}.
              </p>
            </div>
          )}
        </div>

        {/* Environments */}
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">
                Environments
              </h2>
              <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>
                Open an environment to decrypt, edit, push, or manage team access.
              </p>
            </div>
            <form onSubmit={handleOpenCustomEnv} className="flex items-center gap-2">
              <input
                type="text"
                placeholder="custom-env"
                value={customEnv}
                onChange={(e) => {
                  setCustomEnv(e.target.value);
                  setCustomEnvError(null);
                }}
                className="rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 outline-none"
                style={{
                  background: "rgba(3,7,18,0.6)",
                  border: "1px solid var(--surface-border)",
                }}
              />
              <button
                type="submit"
                disabled={!customEnv.trim()}
                className="inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-bold transition-all disabled:opacity-40"
                style={{ background: "var(--brand-blue)", color: "#030712" }}
              >
                <Plus className="size-3.5" /> Open
              </button>
            </form>
          </div>
          {customEnvError && (
            <p className="text-xs font-mono text-red-400 mb-3">{customEnvError}</p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {DEFAULT_ENVIRONMENTS.map((envName) => (
              <EnvironmentCard key={envName} projectId={projectId} envName={envName} />
            ))}
          </div>
        </div>

        <AuditLog projectId={projectId} />
      </section>
    </div>
  );
}

function EnvironmentCard({ projectId, envName }: { projectId: bigint; envName: string }) {
  type EnvTuple = readonly [bigint, bigint, string, bigint, bigint];
  const { data: rawEnvData, isLoading } = useReadContract({
    address: REGISTRY_ADDRESS,
    abi: REGISTRY_ABI,
    functionName: "getEnvironment",
    args: [projectId, envName],
    chainId: CHAIN_ID,
  });
  const envData = rawEnvData as unknown as EnvTuple | undefined;
  const version = envData?.[3];
  const initialized = Boolean(envData?.[2]);

  return (
    <Link
      href={`/project/${projectId}/env/${envName}`}
      className="group rounded-xl p-4 transition-all block"
      style={{
        background: "var(--surface)",
        border: "1px solid var(--surface-border)",
      }}
    >
      <div className="flex items-center justify-between mb-3">
        <div
          className="size-8 rounded-lg flex items-center justify-center"
          style={{ background: "rgba(45,212,191,0.1)" }}
        >
          <KeyRound className="size-4" style={{ color: "var(--brand-blue)" }} />
        </div>
        <span
          className="text-xs font-mono px-2 py-0.5 rounded-full"
          style={{
            background: initialized ? "rgba(45,212,191,0.12)" : "rgba(148,163,184,0.1)",
            color: initialized ? "var(--brand-blue)" : "var(--text-muted)",
          }}
        >
          {isLoading ? "…" : initialized && version !== undefined ? `v${version}` : "Empty"}
        </span>
      </div>
      <p className="text-sm font-mono font-semibold text-slate-100">{envName}</p>
      <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>
        {initialized ? "Manage secrets & team →" : "Push initial secrets →"}
      </p>
    </Link>
  );
}
