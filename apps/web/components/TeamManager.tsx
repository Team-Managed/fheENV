"use client";
import { useEffect, useState } from "react";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { REGISTRY_ABI, REGISTRY_ADDRESS, REGISTRY_DEPLOY_BLOCK } from "@/lib/contracts";
import { fetchActiveMembersFromLogs, normalizeEnvName, type ChunkedLogClient } from "@/lib/logs";
import { Users, Loader2, AlertTriangle } from "lucide-react";
import { isAddress, type Address } from "viem";

type Props = { projectId: bigint; envName: string; refreshKey?: number };

const inputStyle = {
  background: "rgba(3,7,18,0.6)",
  border: "1px solid var(--surface-border)",
  borderRadius: "0.75rem",
  padding: "0.625rem 0.875rem",
  fontSize: "0.75rem",
  fontFamily: "var(--font-mono)",
  color: "#cbd5e1",
  outline: "none",
  transition: "border-color 0.15s",
  width: "100%",
};

export function TeamManager({ projectId, envName, refreshKey = 0 }: Props) {
  const normalizedEnv = normalizeEnvName(envName);
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();

  const [activeMembers, setActiveMembers] = useState<Address[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [grantAddr, setGrantAddr] = useState("");
  const [grantLoading, setGrantLoading] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [grantSuccess, setGrantSuccess] = useState(false);

  const [batchRaw, setBatchRaw] = useState("");
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchSuccess, setBatchSuccess] = useState(false);

  const [revokeAddr, setRevokeAddr] = useState("");
  const [revokeLoading, setRevokeLoading] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeSuccess, setRevokeSuccess] = useState(false);

  const [removeOwnerAddr, setRemoveOwnerAddr] = useState("");
  const [removeOwnerLoading, setRemoveOwnerLoading] = useState(false);
  const [removeOwnerError, setRemoveOwnerError] = useState<string | null>(null);
  const [removeOwnerSuccess, setRemoveOwnerSuccess] = useState(false);

  useEffect(() => {
    if (!publicClient || REGISTRY_DEPLOY_BLOCK === null) return;
    const client = publicClient as unknown as ChunkedLogClient;
    const deployBlock = REGISTRY_DEPLOY_BLOCK;
    const controller = new AbortController();

    async function loadMembers() {
      setMembersLoading(true);
      setMembersError(null);
      try {
        const list = await fetchActiveMembersFromLogs(
          client,
          REGISTRY_ADDRESS,
          projectId,
          normalizedEnv,
          deployBlock,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setActiveMembers(list);
        }
      } catch (err: unknown) {
        if (!controller.signal.aborted) {
          setMembersError(err instanceof Error ? err.message : "Could not load active members.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setMembersLoading(false);
        }
      }
    }

    void loadMembers();
    return () => controller.abort();
  }, [publicClient, projectId, normalizedEnv, refreshKey, reloadTick]);

  async function handleGrant() {
    if (!walletClient || !publicClient || !address) return;
    const target = grantAddr.trim();
    if (!isAddress(target)) {
      setGrantError("Enter a valid Ethereum address");
      return;
    }
    setGrantLoading(true);
    setGrantError(null);
    setGrantSuccess(false);
    try {
      const { request } = await publicClient.simulateContract({
        address: REGISTRY_ADDRESS,
        abi: REGISTRY_ABI,
        functionName: "grantAccess",
        args: [projectId, normalizedEnv, target],
        account: address,
      });
      await publicClient.waitForTransactionReceipt({
        hash: await walletClient.writeContract(request),
      });
      setGrantSuccess(true);
      setGrantAddr("");
      setReloadTick((t) => t + 1);
    } catch (e: unknown) {
      setGrantError(e instanceof Error ? e.message : String(e));
    } finally {
      setGrantLoading(false);
    }
  }

  async function handleBatchGrant() {
    if (!walletClient || !publicClient || !address) return;
    const tokens = batchRaw
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const invalid = tokens.filter((s) => !isAddress(s));
    if (tokens.length === 0 || invalid.length > 0) {
      setBatchError(
        invalid.length > 0 ? `Invalid address: ${invalid[0]}` : "No valid Ethereum addresses found",
      );
      return;
    }
    if (tokens.length > 100) {
      setBatchError("Maximum 100 addresses per batch");
      return;
    }
    setBatchLoading(true);
    setBatchError(null);
    setBatchSuccess(false);
    try {
      const { request } = await publicClient.simulateContract({
        address: REGISTRY_ADDRESS,
        abi: REGISTRY_ABI,
        functionName: "batchGrantAccess",
        args: [projectId, normalizedEnv, tokens as Address[]],
        account: address,
      });
      await publicClient.waitForTransactionReceipt({
        hash: await walletClient.writeContract(request),
      });
      setBatchSuccess(true);
      setBatchRaw("");
      setReloadTick((t) => t + 1);
    } catch (e: unknown) {
      setBatchError(e instanceof Error ? e.message : String(e));
    } finally {
      setBatchLoading(false);
    }
  }

  async function handleRevoke() {
    if (!walletClient || !publicClient || !address) return;
    const target = revokeAddr.trim();
    if (!isAddress(target)) {
      setRevokeError("Enter a valid Ethereum address");
      return;
    }
    setRevokeLoading(true);
    setRevokeError(null);
    setRevokeSuccess(false);
    try {
      const { request } = await publicClient.simulateContract({
        address: REGISTRY_ADDRESS,
        abi: REGISTRY_ABI,
        functionName: "revokeAccess",
        args: [projectId, normalizedEnv, target],
        account: address,
      });
      await publicClient.waitForTransactionReceipt({
        hash: await walletClient.writeContract(request),
      });
      setRevokeSuccess(true);
      setRevokeAddr("");
      setReloadTick((t) => t + 1);
    } catch (e: unknown) {
      setRevokeError(e instanceof Error ? e.message : String(e));
    } finally {
      setRevokeLoading(false);
    }
  }

  async function handleRemoveOwner() {
    if (!walletClient || !publicClient || !address) return;
    const target = removeOwnerAddr.trim();
    if (!isAddress(target)) {
      setRemoveOwnerError("Enter a valid Ethereum address");
      return;
    }
    if (
      !window.confirm(
        `Remove ${target} as a project co-owner? This does not revoke existing environment decrypt access.`,
      )
    ) {
      return;
    }
    setRemoveOwnerLoading(true);
    setRemoveOwnerError(null);
    setRemoveOwnerSuccess(false);
    try {
      const { request } = await publicClient.simulateContract({
        address: REGISTRY_ADDRESS,
        abi: REGISTRY_ABI,
        functionName: "removeOwner",
        args: [projectId, target],
        account: address,
      });
      await publicClient.waitForTransactionReceipt({
        hash: await walletClient.writeContract(request),
      });
      setRemoveOwnerSuccess(true);
      setRemoveOwnerAddr("");
    } catch (e: unknown) {
      setRemoveOwnerError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoveOwnerLoading(false);
    }
  }

  return (
    <div
      style={{
        background: "var(--surface)",
        border: "1px solid var(--surface-border)",
        borderRadius: "0.875rem",
        padding: "1.5rem",
      }}
    >
      <div className="flex items-center gap-2.5 mb-6">
        <div
          className="size-8 rounded-lg flex items-center justify-center"
          style={{ background: "rgba(45,212,191,0.1)" }}
        >
          <Users className="size-4" style={{ color: "var(--brand-blue)" }} />
        </div>
        <div>
          <p className="text-sm font-semibold text-slate-200">Team Access</p>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Manage who can decrypt <span className="font-mono">{normalizedEnv}</span>
          </p>
        </div>
      </div>

      <div className="space-y-6">
        {/* Active members */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <span
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Active members ({activeMembers.length})
            </span>
            {membersLoading && <Loader2 className="size-3.5 animate-spin text-slate-400" />}
          </div>
          {REGISTRY_DEPLOY_BLOCK === null ? (
            <p className="text-xs font-mono text-amber-400">
              Set NEXT_PUBLIC_REGISTRY_DEPLOY_BLOCK to list active members.
            </p>
          ) : membersError ? (
            <p className="text-xs font-mono text-red-400">{membersError}</p>
          ) : activeMembers.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              No active members recorded for this environment yet.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-36 overflow-y-auto">
              {activeMembers.map((member) => (
                <li
                  key={member}
                  className="flex items-center justify-between rounded-lg px-3 py-1.5 text-xs font-mono text-slate-300"
                  style={{
                    background: "rgba(3,7,18,0.5)",
                    border: "1px solid var(--surface-border)",
                  }}
                >
                  <span className="truncate">{member}</span>
                  <button
                    type="button"
                    onClick={() => setRevokeAddr(member)}
                    className="ml-2 shrink-0 text-[11px] text-red-400 hover:underline"
                  >
                    Select
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Single grant */}
        <section style={{ paddingTop: "1.5rem", borderTop: "1px solid var(--surface-border)" }}>
          <label
            className="text-xs font-semibold uppercase tracking-wider mb-2 block"
            style={{ color: "var(--text-muted)" }}
          >
            Grant access
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="0xabc…def"
              value={grantAddr}
              onChange={(e) => {
                setGrantAddr(e.target.value);
                setGrantError(null);
                setGrantSuccess(false);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleGrant()}
              style={inputStyle}
              onFocus={(e) => (e.target.style.borderColor = "var(--brand-blue)")}
              onBlur={(e) => (e.target.style.borderColor = "var(--surface-border)")}
            />
            <button
              onClick={handleGrant}
              disabled={grantLoading}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all disabled:opacity-40"
              style={{ background: "var(--brand-blue)", color: "#030712" }}
            >
              {grantLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {grantLoading ? "…" : "Grant"}
            </button>
          </div>
          {grantError && <p className="text-xs text-red-400 mt-1.5 font-mono">{grantError}</p>}
          {grantSuccess && (
            <p className="text-xs mt-1.5 font-medium" style={{ color: "var(--brand-blue)" }}>
              Access granted ✓
            </p>
          )}
        </section>

        {/* Batch grant */}
        <section>
          <label
            className="text-xs font-semibold uppercase tracking-wider mb-1.5 block"
            style={{ color: "var(--text-muted)" }}
          >
            Batch grant{" "}
            <span className="normal-case font-normal">(one address per line · max 100)</span>
          </label>
          <textarea
            value={batchRaw}
            onChange={(e) => {
              setBatchRaw(e.target.value);
              setBatchError(null);
              setBatchSuccess(false);
            }}
            placeholder={"0xaaa...111\n0xbbb...222"}
            rows={4}
            style={{ ...inputStyle, resize: "none", display: "block", marginBottom: "0.5rem" }}
            onFocus={(e) => (e.target.style.borderColor = "var(--brand-blue)")}
            onBlur={(e) => (e.target.style.borderColor = "var(--surface-border)")}
          />
          <button
            onClick={handleBatchGrant}
            disabled={batchLoading || !batchRaw.trim()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold transition-all disabled:opacity-40"
            style={{ background: "var(--brand-blue)", color: "#030712" }}
          >
            {batchLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {batchLoading ? "Granting…" : "Batch Grant"}
          </button>
          {batchError && <p className="text-xs text-red-400 mt-1.5 font-mono">{batchError}</p>}
          {batchSuccess && (
            <p className="text-xs mt-1.5 font-medium" style={{ color: "var(--brand-blue)" }}>
              Batch access granted ✓
            </p>
          )}
        </section>

        {/* Revoke */}
        <section style={{ paddingTop: "1.5rem", borderTop: "1px solid var(--surface-border)" }}>
          <label
            className="text-xs font-semibold uppercase tracking-wider mb-2 block"
            style={{ color: "var(--text-muted)" }}
          >
            Revoke access
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="0xabc…def"
              value={revokeAddr}
              onChange={(e) => {
                setRevokeAddr(e.target.value);
                setRevokeError(null);
                setRevokeSuccess(false);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleRevoke()}
              style={inputStyle}
              onFocus={(e) => (e.target.style.borderColor = "#f87171")}
              onBlur={(e) => (e.target.style.borderColor = "var(--surface-border)")}
            />
            <button
              onClick={handleRevoke}
              disabled={revokeLoading}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all disabled:opacity-40"
              style={{
                background: "rgba(239,68,68,0.15)",
                border: "1px solid rgba(239,68,68,0.3)",
                color: "#f87171",
              }}
            >
              {revokeLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {revokeLoading ? "…" : "Revoke"}
            </button>
          </div>
          {revokeError && <p className="text-xs text-red-400 mt-1.5 font-mono">{revokeError}</p>}
          {revokeSuccess && (
            <div
              className="mt-3 flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
              style={{
                background: "rgba(234,179,8,0.07)",
                border: "1px solid rgba(234,179,8,0.25)",
              }}
            >
              <AlertTriangle className="size-3.5 text-yellow-400 mt-0.5 shrink-0" />
              <div style={{ color: "#fbbf24" }}>
                <p className="font-semibold mb-0.5">Rotation required</p>
                <p className="font-normal" style={{ color: "rgba(251,191,36,0.7)" }}>
                  The removed member may still hold a cached AES key. Re-save or run{" "}
                  <code className="font-mono">fheenv rotate --env {normalizedEnv}</code> to issue
                  new ciphertexts they cannot decrypt.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* Remove co-owner */}
        <section style={{ paddingTop: "1.5rem", borderTop: "1px solid var(--surface-border)" }}>
          <label
            className="text-xs font-semibold uppercase tracking-wider mb-2 block"
            style={{ color: "var(--text-muted)" }}
          >
            Remove co-owner <span className="normal-case font-normal">(primary owner only)</span>
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="0xabc…def"
              value={removeOwnerAddr}
              onChange={(e) => {
                setRemoveOwnerAddr(e.target.value);
                setRemoveOwnerError(null);
                setRemoveOwnerSuccess(false);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleRemoveOwner()}
              style={inputStyle}
              onFocus={(e) => (e.target.style.borderColor = "#f87171")}
              onBlur={(e) => (e.target.style.borderColor = "var(--surface-border)")}
            />
            <button
              onClick={handleRemoveOwner}
              disabled={removeOwnerLoading}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all disabled:opacity-40"
              style={{
                background: "rgba(239,68,68,0.15)",
                border: "1px solid rgba(239,68,68,0.3)",
                color: "#f87171",
              }}
            >
              {removeOwnerLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {removeOwnerLoading ? "…" : "Remove"}
            </button>
          </div>
          {removeOwnerError && (
            <p className="text-xs text-red-400 mt-1.5 font-mono">{removeOwnerError}</p>
          )}
          {removeOwnerSuccess && (
            <p className="text-xs mt-1.5 font-medium" style={{ color: "var(--aqua)" }}>
              Co-owner removed ✓
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
