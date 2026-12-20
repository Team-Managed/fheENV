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

export async function sha256HexUtf8Browser(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function wrapBlobEnvelope(
  ciphertext: string,
  previousCid: string | null,
): Promise<{ payload: string; ciphertextSha256: string; envelope: BlobEnvelopeV1 }> {
  const cleanCiphertext = ciphertext.trim();
  const ciphertextSha256 = await sha256HexUtf8Browser(cleanCiphertext);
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

export async function unwrapBlobEnvelope(raw: string): Promise<UnwrappedBlob> {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Encrypted blob payload cannot be empty.");
  }

  if (!trimmed.startsWith("{")) {
    return {
      ciphertext: trimmed,
      schemaVersion: 0,
      previousCid: null,
      ciphertextSha256: await sha256HexUtf8Browser(trimmed),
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
  const actualHash = await sha256HexUtf8Browser(ciphertext);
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
