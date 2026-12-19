import crypto from "crypto";

export interface BlobEnvelopeV1 {
  schemaVersion: 1;
  cipher: "aes-256-gcm";
  previousCid: string | null;
  ciphertextSha256: string;
  ciphertext: string;
}

export interface UnwrappedBlob {
  ciphertext: string;
  schemaVersion: 0 | 1;
  previousCid: string | null;
  ciphertextSha256: string;
}

export function sha256HexUtf8(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function wrapBlobEnvelope(
  ciphertext: string,
  previousCid: string | null,
): { payload: string; ciphertextSha256: string; envelope: BlobEnvelopeV1 } {
  const cleanCiphertext = ciphertext.trim();
  const ciphertextSha256 = sha256HexUtf8(cleanCiphertext);
  const envelope: BlobEnvelopeV1 = {
    schemaVersion: 1,
    cipher: "aes-256-gcm",
    previousCid: previousCid && previousCid.trim() ? previousCid.trim() : null,
    ciphertextSha256,
    ciphertext: cleanCiphertext,
  };
  return {
    payload: JSON.stringify(envelope),
    ciphertextSha256,
    envelope,
  };
}

export function unwrapBlobEnvelope(raw: string): UnwrappedBlob {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Encrypted blob payload cannot be empty.");
  }

  if (!trimmed.startsWith("{")) {
    return {
      ciphertext: trimmed,
      schemaVersion: 0,
      previousCid: null,
      ciphertextSha256: sha256HexUtf8(trimmed),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("Encrypted blob payload is malformed JSON.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Encrypted blob envelope must be a JSON object.");
  }

  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    throw new Error(`Unsupported blob envelope schemaVersion: ${String(record.schemaVersion)}`);
  }
  if (record.cipher !== "aes-256-gcm") {
    throw new Error(`Unsupported blob envelope cipher: ${String(record.cipher)}`);
  }
  if (typeof record.ciphertext !== "string" || !record.ciphertext.trim()) {
    throw new Error("Blob envelope is missing ciphertext.");
  }
  if (
    record.previousCid !== null &&
    record.previousCid !== undefined &&
    typeof record.previousCid !== "string"
  ) {
    throw new Error("Blob envelope previousCid must be a string or null.");
  }
  if (
    typeof record.ciphertextSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(record.ciphertextSha256)
  ) {
    throw new Error("Blob envelope ciphertextSha256 is invalid.");
  }

  const ciphertext = record.ciphertext.trim();
  const actualHash = sha256HexUtf8(ciphertext);
  if (actualHash !== record.ciphertextSha256) {
    throw new Error(
      `Blob envelope integrity check failed: expected ${record.ciphertextSha256}, got ${actualHash}.`,
    );
  }

  return {
    ciphertext,
    schemaVersion: 1,
    previousCid: typeof record.previousCid === "string" ? record.previousCid : null,
    ciphertextSha256: record.ciphertextSha256,
  };
}
