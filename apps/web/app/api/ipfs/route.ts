import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, recoverMessageAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { REGISTRY_ABI, REGISTRY_ADDRESS } from "@/lib/contracts";
import {
  IpfsAuthError,
  RATE_LIMIT_MAX_UPLOADS,
  RATE_LIMIT_WINDOW_MS,
  verifyIpfsUnpinRequest,
  verifyIpfsUploadRequest,
} from "@/lib/ipfs-auth";

const PINATA_API = "https://api.pinata.cloud/pinning/pinFileToIPFS";
const PINATA_UNPIN_API = "https://api.pinata.cloud/pinning/unpin";
const PINATA_UPLOAD_TIMEOUT_MS = 15_000;
const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";

const seenNonces = new Map<string, number>();
const rateLimitWindows = new Map<string, number[]>();

function pruneExpiredNonces(now: number): void {
  if (seenNonces.size < 1_000) return;
  for (const [nonce, expiresAt] of seenNonces.entries()) {
    if (expiresAt <= now) {
      seenNonces.delete(nonce);
    }
  }
}

function hasSeenNonce(nonce: string): boolean {
  const expiresAt = seenNonces.get(nonce);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    seenNonces.delete(nonce);
    return false;
  }
  return true;
}

function markNonce(nonce: string, expiresAtMs: number): void {
  const now = Date.now();
  pruneExpiredNonces(now);
  seenNonces.set(nonce, expiresAtMs);
}

function checkRateLimit(signer: Address): boolean {
  const key = signer.toLowerCase();
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateLimitWindows.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_UPLOADS) {
    rateLimitWindows.set(key, recent);
    return false;
  }
  recent.push(now);
  rateLimitWindows.set(key, recent);
  return true;
}

function getServerPublicClient() {
  const rpcUrl =
    process.env.SEPOLIA_RPC_URL || process.env.NEXT_PUBLIC_SEPOLIA_RPC || DEFAULT_RPC_URL;
  return createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl),
  });
}

/**
 * Authenticated, size-capped, rate-limited server-side IPFS upload proxy.
 * Keeps PINATA_JWT on the server and requires an EIP-191 signature from a
 * current on-chain owner of the target project.
 */
export async function POST(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) {
    return NextResponse.json({ error: "PINATA_JWT not configured on server" }, { status: 500 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const name = String(formData.get("name") || "fheenv-blob").slice(0, 128);
    const projectId = String(formData.get("projectId") || "");
    const envName = String(formData.get("envName") || "");
    const timestamp = Number(formData.get("timestamp") || "");
    const nonce = String(formData.get("nonce") || "");
    const signature = String(formData.get("signature") || "") as Hex;

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const contentBytes = new Uint8Array(arrayBuffer);
    const contentText = Buffer.from(contentBytes).toString("utf8");
    const publicClient = getServerPublicClient();

    await verifyIpfsUploadRequest(
      {
        contentBytes,
        contentText,
        projectId,
        envName,
        timestamp,
        nonce,
        signature,
      },
      {
        sha256Hex: (bytes) => crypto.createHash("sha256").update(bytes).digest("hex"),
        recoverAddress: (message, sig) => recoverMessageAddress({ message, signature: sig }),
        hasSeenNonce,
        markNonce,
        checkRateLimit,
        isProjectOwner: (id, signer) =>
          publicClient.readContract({
            address: REGISTRY_ADDRESS,
            abi: REGISTRY_ABI,
            functionName: "owners",
            args: [id, signer],
          }),
      },
    );

    const pinataForm = new FormData();
    pinataForm.append("file", new Blob([contentBytes], { type: "application/octet-stream" }), name);
    pinataForm.append("pinataMetadata", JSON.stringify({ name: `fheenv-${name}-${Date.now()}` }));

    const res = await fetch(PINATA_API, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
      body: pinataForm,
      signal: AbortSignal.timeout(PINATA_UPLOAD_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text();
      return NextResponse.json(
        { error: `Pinata upload failed: ${res.status} ${text}` },
        { status: 502 },
      );
    }

    const data = (await res.json()) as { IpfsHash: string };
    return NextResponse.json({ cid: data.IpfsHash });
  } catch (err) {
    if (err instanceof IpfsAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: `Upload failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}

/**
 * Authenticated, rate-limited server-side IPFS unpin proxy.
 * Keeps PINATA_JWT on the server and requires an EIP-191 signature from a
 * current on-chain owner of the target project.
 */
export async function DELETE(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) {
    return NextResponse.json({ error: "PINATA_JWT not configured on server" }, { status: 500 });
  }

  try {
    let body: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = null;
    }

    const searchParams = req.nextUrl.searchParams;
    const readField = (key: string): string => {
      if (body && key in body && body[key] !== undefined && body[key] !== null) {
        return String(body[key]);
      }
      return searchParams.get(key) ?? "";
    };

    const projectId = readField("projectId");
    const envName = readField("envName");
    const cid = readField("cid");
    const timestamp = Number(readField("timestamp"));
    const nonce = readField("nonce");
    const signature = readField("signature") as Hex;

    const publicClient = getServerPublicClient();
    const verified = await verifyIpfsUnpinRequest(
      {
        projectId,
        envName,
        cid,
        timestamp,
        nonce,
        signature,
      },
      {
        recoverAddress: (message, sig) => recoverMessageAddress({ message, signature: sig }),
        hasSeenNonce,
        markNonce,
        checkRateLimit,
        isProjectOwner: (id, signer) =>
          publicClient.readContract({
            address: REGISTRY_ADDRESS,
            abi: REGISTRY_ABI,
            functionName: "owners",
            args: [id, signer],
          }),
      },
    );

    const res = await fetch(`${PINATA_UNPIN_API}/${encodeURIComponent(verified.cid)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${jwt}` },
      signal: AbortSignal.timeout(PINATA_UPLOAD_TIMEOUT_MS),
    });

    if (res.status === 404) {
      return NextResponse.json({ unpinned: true, alreadyMissing: true });
    }

    if (!res.ok) {
      const text = await res.text();
      return NextResponse.json(
        { error: `Pinata unpin failed: ${res.status} ${text}` },
        { status: 502 },
      );
    }

    return NextResponse.json({ unpinned: true, alreadyMissing: false });
  } catch (err) {
    if (err instanceof IpfsAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: `Unpin failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
