import { type Address, type Hex } from "viem";
import { unwrapBlobEnvelope } from "./blob-envelope";

export const MAX_IPFS_UPLOAD_BYTES = 256 * 1024;
export const UPLOAD_SIGNATURE_TTL_MS = 5 * 60 * 1000;
export const RATE_LIMIT_MAX_UPLOADS = 20;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const SAFE_CID_PATTERN = /^[A-Za-z0-9]+$/;

export class IpfsAuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 413 | 429,
    message: string,
  ) {
    super(message);
    this.name = "IpfsAuthError";
  }
}

export function buildIpfsUploadMessage(params: {
  projectId: string;
  envName: string;
  contentSha256: string;
  timestamp: number;
  nonce: string;
}): string {
  return [
    "fheENV IPFS Upload Authorization",
    `Project ID: ${params.projectId}`,
    `Environment: ${params.envName}`,
    `Content SHA-256: ${params.contentSha256}`,
    `Timestamp: ${params.timestamp}`,
    `Nonce: ${params.nonce}`,
  ].join("\n");
}

export function buildIpfsUnpinMessage(params: {
  projectId: string;
  envName: string;
  cid: string;
  timestamp: number;
  nonce: string;
}): string {
  return [
    "fheENV IPFS Unpin Authorization",
    `Project ID: ${params.projectId}`,
    `Environment: ${params.envName}`,
    `CID: ${params.cid}`,
    `Timestamp: ${params.timestamp}`,
    `Nonce: ${params.nonce}`,
  ].join("\n");
}

export function isValidBase64Blob(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return false;

  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  const decodedLength = (trimmed.length * 3) / 4 - padding;
  // Minimum AES-256-GCM payload: 12-byte IV + 16-byte authentication tag.
  return decodedLength >= 28;
}

export async function isValidUploadPayload(text: string): Promise<boolean> {
  try {
    const unwrapped = await unwrapBlobEnvelope(text);
    return isValidBase64Blob(unwrapped.ciphertext);
  } catch {
    return false;
  }
}

export interface IpfsUploadAuthInput {
  contentBytes: Uint8Array;
  contentText: string;
  projectId: string;
  envName: string;
  timestamp: number;
  nonce: string;
  signature: Hex;
}

export interface IpfsUploadAuthDependencies {
  now?: () => number;
  sha256Hex(bytes: Uint8Array): Promise<string> | string;
  recoverAddress(message: string, signature: Hex): Promise<Address>;
  hasSeenNonce(nonce: string): boolean;
  markNonce(nonce: string, expiresAtMs: number): void;
  checkRateLimit(signer: Address): boolean;
  isProjectOwner(projectId: bigint, signer: Address): Promise<boolean>;
}

export interface IpfsUnpinAuthInput {
  projectId: string;
  envName: string;
  cid: string;
  timestamp: number;
  nonce: string;
  signature: Hex;
}

export interface IpfsUnpinAuthDependencies {
  now?: () => number;
  recoverAddress(message: string, signature: Hex): Promise<Address>;
  hasSeenNonce(nonce: string): boolean;
  markNonce(nonce: string, expiresAtMs: number): void;
  checkRateLimit(signer: Address): boolean;
  isProjectOwner(projectId: bigint, signer: Address): Promise<boolean>;
}

interface CommonAuthInput {
  projectId: string;
  envName: string;
  timestamp: number;
  nonce: string;
  signature: Hex;
}

async function validateAndAuthorizeOwner(
  input: CommonAuthInput,
  buildMessage: (normalizedEnv: string) => Promise<string> | string,
  deps: IpfsUnpinAuthDependencies,
  actionLabel: string,
): Promise<{ signer: Address; projectId: bigint; envName: string }> {
  if (!/^\d+$/.test(input.projectId)) {
    throw new IpfsAuthError(400, "Invalid projectId.");
  }

  const normalizedEnv = input.envName.trim().toLowerCase();
  if (!normalizedEnv || normalizedEnv.length > 64) {
    throw new IpfsAuthError(400, "Invalid environment name.");
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.nonce)) {
    throw new IpfsAuthError(400, `Invalid ${actionLabel} nonce.`);
  }
  if (!Number.isFinite(input.timestamp)) {
    throw new IpfsAuthError(400, `Invalid ${actionLabel} timestamp.`);
  }
  if (!/^0x[0-9a-fA-F]{130}$/.test(input.signature)) {
    throw new IpfsAuthError(401, `Invalid ${actionLabel} signature format.`);
  }

  const now = (deps.now ?? Date.now)();
  if (Math.abs(now - input.timestamp) > UPLOAD_SIGNATURE_TTL_MS) {
    throw new IpfsAuthError(401, `${actionLabel} authorization signature has expired.`);
  }
  if (deps.hasSeenNonce(input.nonce)) {
    throw new IpfsAuthError(401, `${actionLabel} authorization nonce has already been used.`);
  }

  const message = await buildMessage(normalizedEnv);

  let signer: Address;
  try {
    signer = await deps.recoverAddress(message, input.signature);
  } catch {
    throw new IpfsAuthError(401, "Could not verify wallet signature.");
  }

  deps.markNonce(input.nonce, input.timestamp + UPLOAD_SIGNATURE_TTL_MS);

  if (!deps.checkRateLimit(signer)) {
    throw new IpfsAuthError(429, `${actionLabel} rate limit exceeded. Please try again shortly.`);
  }

  const isOwner = await deps.isProjectOwner(BigInt(input.projectId), signer);
  if (!isOwner) {
    throw new IpfsAuthError(403, "Signer is not an owner of this project.");
  }

  return {
    signer,
    projectId: BigInt(input.projectId),
    envName: normalizedEnv,
  };
}

export async function verifyIpfsUploadRequest(
  input: IpfsUploadAuthInput,
  deps: IpfsUploadAuthDependencies,
): Promise<{ signer: Address; projectId: bigint; envName: string }> {
  if (input.contentBytes.byteLength === 0) {
    throw new IpfsAuthError(400, "Encrypted payload cannot be empty.");
  }
  if (input.contentBytes.byteLength > MAX_IPFS_UPLOAD_BYTES) {
    throw new IpfsAuthError(413, `Payload exceeds maximum size of ${MAX_IPFS_UPLOAD_BYTES} bytes.`);
  }
  if (!(await isValidUploadPayload(input.contentText))) {
    throw new IpfsAuthError(
      400,
      "Payload must be a valid base64 ciphertext blob or v1 encrypted blob envelope.",
    );
  }

  return validateAndAuthorizeOwner(
    input,
    async (normalizedEnv) => {
      const contentSha256 = await deps.sha256Hex(input.contentBytes);
      return buildIpfsUploadMessage({
        projectId: input.projectId,
        envName: normalizedEnv,
        contentSha256,
        timestamp: input.timestamp,
        nonce: input.nonce,
      });
    },
    deps,
    "upload",
  );
}

export async function verifyIpfsUnpinRequest(
  input: IpfsUnpinAuthInput,
  deps: IpfsUnpinAuthDependencies,
): Promise<{ signer: Address; projectId: bigint; envName: string; cid: string }> {
  const cleanCid = input.cid.trim().replace(/^\/+/, "");
  if (!cleanCid || !SAFE_CID_PATTERN.test(cleanCid)) {
    throw new IpfsAuthError(400, "Invalid IPFS CID format.");
  }

  const authorized = await validateAndAuthorizeOwner(
    input,
    (normalizedEnv) =>
      buildIpfsUnpinMessage({
        projectId: input.projectId,
        envName: normalizedEnv,
        cid: cleanCid,
        timestamp: input.timestamp,
        nonce: input.nonce,
      }),
    deps,
    "unpin",
  );

  return {
    ...authorized,
    cid: cleanCid,
  };
}
