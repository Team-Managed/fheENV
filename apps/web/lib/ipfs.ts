import { type Address, type WalletClient } from "viem";
import { buildIpfsUnpinMessage, buildIpfsUploadMessage, SAFE_CID_PATTERN } from "./ipfs-auth";

const DEFAULT_IPFS_GATEWAYS = [
  "https://gateway.pinata.cloud/ipfs",
  "https://dweb.link/ipfs",
  "https://ipfs.io/ipfs",
] as const;

const FETCH_TIMEOUT_MS = 15_000;

function getFrontendGateways(): string[] {
  const custom = process.env.NEXT_PUBLIC_IPFS_GATEWAY?.trim();
  const gateways: string[] = [];
  if (custom && custom.startsWith("https://")) {
    gateways.push(custom.replace(/\/+$/, ""));
  }
  for (const gateway of DEFAULT_IPFS_GATEWAYS) {
    if (!gateways.includes(gateway)) {
      gateways.push(gateway);
    }
  }
  return gateways;
}

async function sha256HexBrowser(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface UploadToIPFSOptions {
  name: string;
  projectId: bigint;
  envName: string;
  walletClient: WalletClient;
  account: Address;
}

export async function uploadToIPFS(content: string, options: UploadToIPFSOptions): Promise<string> {
  const normalizedEnv = options.envName.trim().toLowerCase();
  const projectId = options.projectId.toString();
  const timestamp = Date.now();
  const nonce = crypto.randomUUID();
  const contentSha256 = await sha256HexBrowser(content);

  const message = buildIpfsUploadMessage({
    projectId,
    envName: normalizedEnv,
    contentSha256,
    timestamp,
    nonce,
  });
  const signature = await options.walletClient.signMessage({
    account: options.account,
    message,
  });

  const blob = new Blob([content], { type: "application/octet-stream" });
  const formData = new FormData();
  formData.append("file", blob, options.name);
  formData.append("name", options.name);
  formData.append("projectId", projectId);
  formData.append("envName", normalizedEnv);
  formData.append("timestamp", String(timestamp));
  formData.append("nonce", nonce);
  formData.append("signature", signature);

  const res = await fetch("/api/ipfs", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(`IPFS upload failed: ${err.error || res.statusText}`);
  }
  const data = (await res.json()) as { cid: string };
  return data.cid;
}

export interface UnpinFromIPFSOptions {
  projectId: bigint;
  envName: string;
  walletClient: WalletClient;
  account: Address;
}

export async function unpinFromIPFS(cid: string, options: UnpinFromIPFSOptions): Promise<void> {
  const cleanCid = cid.trim().replace(/^\/+/, "");
  if (!cleanCid || !SAFE_CID_PATTERN.test(cleanCid)) {
    throw new Error("Invalid IPFS CID format.");
  }

  const normalizedEnv = options.envName.trim().toLowerCase();
  const projectId = options.projectId.toString();
  const timestamp = Date.now();
  const nonce = crypto.randomUUID();

  const message = buildIpfsUnpinMessage({
    projectId,
    envName: normalizedEnv,
    cid: cleanCid,
    timestamp,
    nonce,
  });
  const signature = await options.walletClient.signMessage({
    account: options.account,
    message,
  });

  const res = await fetch("/api/ipfs", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      envName: normalizedEnv,
      cid: cleanCid,
      timestamp,
      nonce,
      signature,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(`IPFS unpin failed: ${err.error || res.statusText}`);
  }
}

export async function fetchFromIPFS(cid: string): Promise<string> {
  const cleanCid = cid.trim().replace(/^\/+/, "");
  if (!cleanCid) throw new Error("IPFS CID cannot be empty");

  const errors: string[] = [];
  for (const gateway of getFrontendGateways()) {
    const url = `${gateway}/${cleanCid}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (res.ok) {
          return await res.text();
        }
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        errors.push(`${gateway}: HTTP ${res.status}`);
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        errors.push(`${gateway}: ${message}`);
      }
    }
  }

  throw new Error(`IPFS fetch failed for CID ${cleanCid} (${errors.join("; ")})`);
}
