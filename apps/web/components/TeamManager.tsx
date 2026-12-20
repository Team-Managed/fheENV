"use client";
import { useEffect, useState } from "react";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { aesDecrypt, joinUint128ToAesKey } from "@/lib/aes";
import { unwrapBlobEnvelope } from "@/lib/blob-envelope";
import {
  PartialRotationError,
  rotateAndCommitEnv,
  type SnapshotRotationResult,
} from "@/lib/env-rotation";
import { fetchFromIPFS } from "@/lib/ipfs";
import { CHAIN_ID, REGISTRY_ABI, REGISTRY_ADDRESS, REGISTRY_DEPLOY_BLOCK } from "@/lib/contracts";
import { fetchActiveMembersFromLogs, normalizeEnvName, type ChunkedLogClient } from "@/lib/logs";
import { Users, Loader2, AlertTriangle, ShieldCheck } from "lucide-react";
import { isAddress, type Address } from "viem";

type Props = {
  projectId: bigint;
  envName: string;
  refreshKey?: number;
  onUpdated?: () => void;
};

type EnvTuple = readonly [bigint, bigint, string, bigint, bigint];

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

export function TeamManager({ projectId, envName, refreshKey = 0, onUpdated }: Props) {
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
  const [rotateOnRevoke, setRotateOnRevoke] = useState(true);
  const [revokeLoading, setRevokeLoading] = useState(false);
  const [revokeProgress, setRevokeProgress] = useState("");
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeRecoveryCmd, setRevokeRecoveryCmd] = useState<string | null>(null);
  const [revokeSuccess, setRevokeSuccess] = useState(false);
  const [revokeRotationResult, setRevokeRotationResult] = useState<SnapshotRotationResult | null>(
    null,
  );

  const [removeOwnerAddr, setRemoveOwnerAddr] = useState("");
  const [alsoRevokeEnv, setAlsoRevokeEnv] = useState(false);
  const [removeOwnerLoading, setRemoveOwnerLoading] = useState(false);
  const [removeOwnerProgress, setRemoveOwnerProgress] = useState("");
  const [removeOwnerError, setRemoveOwnerError] = useState<string | null>(null);
  const [removeOwnerRecoveryCmd, setRemoveOwnerRecoveryCmd] = useState<string | null>(null);
  const [removeOwnerSuccess, setRemoveOwnerSuccess] = useState(false);
  const [lastRemovedOwner, setLastRemovedOwner] = useState<string | null>(null);
  const [removeOwnerRotationResult, setRemoveOwnerRotationResult] =
    useState<SnapshotRotationResult | null>(null);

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

  async function revokeAndMaybeRotate(
    target: Address,
    shouldRotate: boolean,
    onProgress: (msg: string) => void,
  ): Promise<SnapshotRotationResult | null> {
    if (!walletClient || !publicClient || !address) {
      throw new Error("Wallet is not connected.");
    }

    onProgress("Revoking on-chain access…");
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

    if (!shouldRotate) {
      return null;
    }

    onProgress("Reading current environment state…");
    const rawEnvData = await publicClient.readContract({
      address: REGISTRY_ADDRESS,
      abi: REGISTRY_ABI,
      functionName: "getEnvironment",
      args: [projectId, normalizedEnv],
    });
    const envData = rawEnvData as unknown as EnvTuple;
    const [aesKeyHighHandle, aesKeyLowHandle, blobCid, version] = envData;

    if (!blobCid || (aesKeyHighHandle === 0n && aesKeyLowHandle === 0n)) {
      return null;
    }

    onProgress("Connecting to CoFHE…");
    const { cofheClient, FheTypes } = await import("@/lib/cofhe");
    await cofheClient.connect(
      publicClient as unknown as Parameters<typeof cofheClient.connect>[0],
      walletClient as unknown as Parameters<typeof cofheClient.connect>[1],
    );

    onProgress("Creating FHE access control permission…");
    await cofheClient.acp.getOrCreateSelfACP(CHAIN_ID);

    onProgress("Decrypting AES key halves…");
    const [highDecrypted, lowDecrypted] = await Promise.all([
      cofheClient.decryptForView(aesKeyHighHandle, FheTypes.Uint128).withACP().execute(),
      cofheClient.decryptForView(aesKeyLowHandle, FheTypes.Uint128).withACP().execute(),
    ]);

    onProgress("Fetching & verifying encrypted blob from IPFS…");
    const encryptedBlob = await fetchFromIPFS(blobCid);
    const { ciphertext } = await unwrapBlobEnvelope(encryptedBlob);

    onProgress("Decrypting .env in memory…");
    const aesKey = joinUint128ToAesKey(highDecrypted as bigint, lowDecrypted as bigint);
    const plaintext = await aesDecrypt(ciphertext, aesKey);

    return rotateAndCommitEnv({
      projectId,
      envName: normalizedEnv,
      currentVersion: version,
      previousCid: blobCid,
      plaintext,
      excludeMembers: [target],
      unpinPrevious: true,
      address,
      publicClient,
      walletClient,
      onProgress,
    });
  }

  async function handleRevoke() {
    if (!walletClient || !publicClient || !address) return;
    const target = revokeAddr.trim();
    if (!isAddress(target)) {
      setRevokeError("Enter a valid Ethereum address");
      return;
    }
    setRevokeLoading(true);
    setRevokeProgress("");
    setRevokeError(null);
    setRevokeRecoveryCmd(null);
    setRevokeSuccess(false);
    setRevokeRotationResult(null);
    try {
      const rotationResult = await revokeAndMaybeRotate(target, rotateOnRevoke, (msg) =>
        setRevokeProgress(msg),
      );
      setRevokeRotationResult(rotationResult);
      setRevokeSuccess(true);
      setRevokeAddr("");
      setReloadTick((t) => t + 1);
      onUpdated?.();
    } catch (e: unknown) {
      if (e instanceof PartialRotationError) {
        setRevokeError(e.message);
        setRevokeRecoveryCmd(e.recoveryCommand);
        setReloadTick((t) => t + 1);
        onUpdated?.();
      } else {
        setRevokeError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setRevokeLoading(false);
      setRevokeProgress("");
    }
  }

  async function handleRemoveOwner() {
    if (!walletClient || !publicClient || !address) return;
    const target = removeOwnerAddr.trim();
    if (!isAddress(target)) {
      setRemoveOwnerError("Enter a valid Ethereum address");
      return;
    }
    const confirmMsg = alsoRevokeEnv
      ? `Remove ${target} as a project co-owner, revoke access to ${normalizedEnv}, and rotate the environment key?`
      : `Remove ${target} as a project co-owner? This does not revoke existing environment decrypt access.`;
    if (!window.confirm(confirmMsg)) {
      return;
    }
    setRemoveOwnerLoading(true);
    setRemoveOwnerProgress("");
    setRemoveOwnerError(null);
    setRemoveOwnerRecoveryCmd(null);
    setRemoveOwnerSuccess(false);
    setRemoveOwnerRotationResult(null);
    setLastRemovedOwner(null);
    try {
      setRemoveOwnerProgress("Removing co-owner on-chain…");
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

      setLastRemovedOwner(target);
      if (alsoRevokeEnv) {
        const rotationResult = await revokeAndMaybeRotate(target, true, (msg) =>
          setRemoveOwnerProgress(msg),
        );
        setRemoveOwnerRotationResult(rotationResult);
        setReloadTick((t) => t + 1);
        onUpdated?.();
      }

      setRemoveOwnerSuccess(true);
      setRemoveOwnerAddr("");
    } catch (e: unknown) {
      if (e instanceof PartialRotationError) {
        setRemoveOwnerError(e.message);
        setRemoveOwnerRecoveryCmd(e.recoveryCommand);
        setReloadTick((t) => t + 1);
        onUpdated?.();
      } else {
        setRemoveOwnerError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setRemoveOwnerLoading(false);
      setRemoveOwnerProgress("");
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
          <label className="mt-2.5 flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rotateOnRevoke}
              onChange={(e) => setRotateOnRevoke(e.target.checked)}
              className="accent-teal-400"
            />
            Rotate key &amp; re-encrypt after revoking (recommended)
          </label>
          {revokeLoading && revokeProgress && (
            <p
              className="text-xs font-mono mt-2 animate-pulse"
              style={{ color: "var(--brand-blue)" }}
            >
              {revokeProgress}
            </p>
          )}
          {revokeError && (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-red-400 font-mono break-all">{revokeError}</p>
              {revokeRecoveryCmd && (
                <p className="text-xs font-mono text-amber-400">
                  Recovery command: <code>{revokeRecoveryCmd}</code>
                </p>
              )}
            </div>
          )}
          {revokeSuccess && !revokeRotationResult && (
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
                <p className="font-normal" style={{ color: "rgba(251,191,36,0.75)" }}>
                  The revoked member retains FHE access on the current handles until a new key is
                  committed. Run{" "}
                  <code className="font-mono">fheenv rotate --env {normalizedEnv}</code> to issue
                  new ciphertexts they cannot decrypt.
                </p>
              </div>
            </div>
          )}
          {revokeSuccess && revokeRotationResult && (
            <div className="mt-3 space-y-2.5">
              <div
                className="flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
                style={{
                  background: "rgba(45,212,191,0.07)",
                  border: "1px solid rgba(45,212,191,0.25)",
                }}
              >
                <ShieldCheck
                  className="size-3.5 mt-0.5 shrink-0"
                  style={{ color: "var(--brand-blue)" }}
                />
                <div>
                  <p className="font-semibold" style={{ color: "var(--brand-blue)" }}>
                    Revoked &amp; rotated to v{revokeRotationResult.newVersion.toString()}
                  </p>
                  <p className="mt-0.5" style={{ color: "var(--text-muted)" }}>
                    Re-granted {revokeRotationResult.membersRegranted.length} active member(s)
                    {revokeRotationResult.unpinnedPrevious ? " · previous blob unpinned" : ""}.
                  </p>
                </div>
              </div>
              {revokeRotationResult.unpinWarning && (
                <div
                  className="flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
                  style={{
                    background: "rgba(234,179,8,0.07)",
                    border: "1px solid rgba(234,179,8,0.25)",
                  }}
                >
                  <AlertTriangle className="size-3.5 text-yellow-400 mt-0.5 shrink-0" />
                  <p style={{ color: "#fbbf24" }} className="break-all">
                    {revokeRotationResult.unpinWarning}
                    {revokeRotationResult.previousCid && (
                      <>
                        {" "}
                        Old CID:{" "}
                        <code className="font-mono">{revokeRotationResult.previousCid}</code>
                      </>
                    )}
                  </p>
                </div>
              )}
              {revokeRotationResult.secretKeyNames.length > 0 && (
                <div
                  className="rounded-xl px-4 py-3 text-xs"
                  style={{
                    background: "rgba(234,179,8,0.05)",
                    border: "1px solid rgba(234,179,8,0.2)",
                  }}
                >
                  <p className="font-semibold mb-1" style={{ color: "#fbbf24" }}>
                    Post-revoke credential rotation checklist (key names only)
                  </p>
                  <p className="mb-2" style={{ color: "rgba(251,191,36,0.75)" }}>
                    Rotate these upstream credentials at their providers and re-save this
                    environment:
                  </p>
                  <ul className="space-y-1 font-mono text-slate-300">
                    {revokeRotationResult.secretKeyNames.map((keyName) => (
                      <li key={keyName}>• {keyName}</li>
                    ))}
                  </ul>
                </div>
              )}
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
          <label className="mt-2.5 flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={alsoRevokeEnv}
              onChange={(e) => setAlsoRevokeEnv(e.target.checked)}
              className="accent-teal-400"
            />
            Also revoke from <span className="font-mono">{normalizedEnv}</span> and rotate
          </label>
          {removeOwnerLoading && removeOwnerProgress && (
            <p
              className="text-xs font-mono mt-2 animate-pulse"
              style={{ color: "var(--brand-blue)" }}
            >
              {removeOwnerProgress}
            </p>
          )}
          {removeOwnerError && (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-red-400 font-mono break-all">{removeOwnerError}</p>
              {removeOwnerRecoveryCmd && (
                <p className="text-xs font-mono text-amber-400">
                  Recovery command: <code>{removeOwnerRecoveryCmd}</code>
                </p>
              )}
            </div>
          )}
          {removeOwnerSuccess && (
            <div className="mt-2.5 space-y-2.5">
              <p className="text-xs font-medium" style={{ color: "var(--aqua)" }}>
                Co-owner removed ✓
              </p>
              {!removeOwnerRotationResult && lastRemovedOwner && (
                <div
                  className="flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
                  style={{
                    background: "rgba(234,179,8,0.07)",
                    border: "1px solid rgba(234,179,8,0.25)",
                  }}
                >
                  <AlertTriangle className="size-3.5 text-yellow-400 mt-0.5 shrink-0" />
                  <p style={{ color: "#fbbf24" }}>
                    Environment-level decrypt access persists for this address. Run{" "}
                    <code className="font-mono">
                      fheenv team remove -m {lastRemovedOwner} --env {normalizedEnv}
                    </code>{" "}
                    to revoke and rotate.
                  </p>
                </div>
              )}
              {removeOwnerRotationResult && (
                <>
                  <div
                    className="flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
                    style={{
                      background: "rgba(45,212,191,0.07)",
                      border: "1px solid rgba(45,212,191,0.25)",
                    }}
                  >
                    <ShieldCheck
                      className="size-3.5 mt-0.5 shrink-0"
                      style={{ color: "var(--brand-blue)" }}
                    />
                    <div>
                      <p className="font-semibold" style={{ color: "var(--brand-blue)" }}>
                        Revoked from {normalizedEnv} &amp; rotated to v
                        {removeOwnerRotationResult.newVersion.toString()}
                      </p>
                      <p className="mt-0.5" style={{ color: "var(--text-muted)" }}>
                        Re-granted {removeOwnerRotationResult.membersRegranted.length} active
                        member(s)
                        {removeOwnerRotationResult.unpinnedPrevious
                          ? " · previous blob unpinned"
                          : ""}
                        .
                      </p>
                    </div>
                  </div>
                  {removeOwnerRotationResult.unpinWarning && (
                    <div
                      className="flex items-start gap-2 rounded-xl px-4 py-3 text-xs"
                      style={{
                        background: "rgba(234,179,8,0.07)",
                        border: "1px solid rgba(234,179,8,0.25)",
                      }}
                    >
                      <AlertTriangle className="size-3.5 text-yellow-400 mt-0.5 shrink-0" />
                      <p style={{ color: "#fbbf24" }} className="break-all">
                        {removeOwnerRotationResult.unpinWarning}
                        {removeOwnerRotationResult.previousCid && (
                          <>
                            {" "}
                            Old CID:{" "}
                            <code className="font-mono">
                              {removeOwnerRotationResult.previousCid}
                            </code>
                          </>
                        )}
                      </p>
                    </div>
                  )}
                  {removeOwnerRotationResult.secretKeyNames.length > 0 && (
                    <div
                      className="rounded-xl px-4 py-3 text-xs"
                      style={{
                        background: "rgba(234,179,8,0.05)",
                        border: "1px solid rgba(234,179,8,0.2)",
                      }}
                    >
                      <p className="font-semibold mb-1" style={{ color: "#fbbf24" }}>
                        Post-revoke credential rotation checklist (key names only)
                      </p>
                      <p className="mb-2" style={{ color: "rgba(251,191,36,0.75)" }}>
                        Rotate these upstream credentials at their providers and re-save this
                        environment:
                      </p>
                      <ul className="space-y-1 font-mono text-slate-300">
                        {removeOwnerRotationResult.secretKeyNames.map((keyName) => (
                          <li key={keyName}>• {keyName}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
