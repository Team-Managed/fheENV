import { type Address, type Hex } from "viem";

export const MAX_IPFS_UPLOAD_BYTES = 256 * 1024;
export const UPLOAD_SIGNATURE_TTL_MS = 5 * 60 * 1000;
export const RATE_LIMIT_MAX_UPLOADS = 20;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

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

export function isValidBase64Blob(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return false;

  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  const decodedLength = (trimmed.length * 3) / 4 - padding;
  // Minimum AES-256-GCM payload: 12-byte IV + 16-byte authentication tag.
  return decodedLength >= 28;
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
  if (!isValidBase64Blob(input.contentText)) {
    throw new IpfsAuthError(400, "Payload must be a valid base64-encoded ciphertext blob.");
  }
  if (!/^\d+$/.test(input.projectId)) {
    throw new IpfsAuthError(400, "Invalid projectId.");
  }

  const normalizedEnv = input.envName.trim().toLowerCase();
  if (!normalizedEnv || normalizedEnv.length > 64) {
    throw new IpfsAuthError(400, "Invalid environment name.");
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.nonce)) {
    throw new IpfsAuthError(400, "Invalid upload nonce.");
  }
  if (!Number.isFinite(input.timestamp)) {
    throw new IpfsAuthError(400, "Invalid upload timestamp.");
  }
  if (!/^0x[0-9a-fA-F]{130}$/.test(input.signature)) {
    throw new IpfsAuthError(401, "Invalid upload signature format.");
  }

  const now = (deps.now ?? Date.now)();
  if (Math.abs(now - input.timestamp) > UPLOAD_SIGNATURE_TTL_MS) {
    throw new IpfsAuthError(401, "Upload authorization signature has expired.");
  }
  if (deps.hasSeenNonce(input.nonce)) {
    throw new IpfsAuthError(401, "Upload authorization nonce has already been used.");
  }

  const contentSha256 = await deps.sha256Hex(input.contentBytes);
  const message = buildIpfsUploadMessage({
    projectId: input.projectId,
    envName: normalizedEnv,
    contentSha256,
    timestamp: input.timestamp,
    nonce: input.nonce,
  });

  let signer: Address;
  try {
    signer = await deps.recoverAddress(message, input.signature);
  } catch {
    throw new IpfsAuthError(401, "Could not verify wallet signature.");
  }

  deps.markNonce(input.nonce, input.timestamp + UPLOAD_SIGNATURE_TTL_MS);

  if (!deps.checkRateLimit(signer)) {
    throw new IpfsAuthError(429, "Upload rate limit exceeded. Please try again shortly.");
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
