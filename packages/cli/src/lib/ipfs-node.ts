import FormData from "form-data";
import axios from "axios";

export const DEFAULT_IPFS_GATEWAYS = [
  "https://gateway.pinata.cloud/ipfs",
  "https://dweb.link/ipfs",
  "https://ipfs.io/ipfs",
] as const;

export const DEFAULT_IPFS_TIMEOUT_MS = 15_000;
export const DEFAULT_IPFS_UPLOAD_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRIES_PER_GATEWAY = 2;

export function resolveIpfsGateways(customGateway?: string): string[] {
  const configured = customGateway?.trim() || process.env.FHEENV_IPFS_GATEWAY?.trim();
  const gateways: string[] = [];

  if (configured) {
    let url: URL;
    try {
      url = new URL(configured);
    } catch {
      throw new Error("Configured IPFS gateway URL is invalid.");
    }
    if (url.protocol !== "https:") {
      throw new Error("Configured IPFS gateway URL must use HTTPS.");
    }
    gateways.push(configured.replace(/\/+$/, ""));
  }

  for (const fallback of DEFAULT_IPFS_GATEWAYS) {
    if (!gateways.includes(fallback)) {
      gateways.push(fallback);
    }
  }
  return gateways;
}

export interface FetchIpfsOptions {
  gateways?: string[];
  timeoutMs?: number;
  retriesPerGateway?: number;
  httpGet?: (url: string, timeoutMs: number) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}

function isPermanentHttpError(error: unknown): boolean {
  const status =
    (error as { response?: { status?: number }; status?: number })?.response?.status ??
    (error as { status?: number })?.status;
  return status === 400 || status === 404;
}

export async function uploadToIPFSNode(
  content: string,
  name: string,
  jwt: string,
): Promise<string> {
  const formData = new FormData();
  formData.append("file", Buffer.from(content), { filename: name });
  formData.append("pinataMetadata", JSON.stringify({ name: `fheenv-${name}` }));
  const res = await axios.post("https://api.pinata.cloud/pinning/pinFileToIPFS", formData, {
    headers: {
      ...formData.getHeaders(),
      Authorization: `Bearer ${jwt}`,
    },
    timeout: DEFAULT_IPFS_UPLOAD_TIMEOUT_MS,
  });
  return res.data.IpfsHash as string;
}

export async function fetchFromIPFSNode(
  cid: string,
  options: FetchIpfsOptions = {},
): Promise<string> {
  const cleanCid = cid.trim().replace(/^\/+/, "");
  if (!cleanCid) {
    throw new Error("IPFS CID cannot be empty.");
  }

  const gateways = options.gateways ?? resolveIpfsGateways();
  const timeoutMs = options.timeoutMs ?? DEFAULT_IPFS_TIMEOUT_MS;
  const retriesPerGateway = options.retriesPerGateway ?? DEFAULT_RETRIES_PER_GATEWAY;
  const httpGet =
    options.httpGet ??
    (async (url: string, timeout: number) => {
      const res = await axios.get<string>(url, {
        responseType: "text",
        timeout,
      });
      return res.data;
    });
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const errors: string[] = [];

  for (const gateway of gateways) {
    const normalizedGateway = gateway.replace(/\/+$/, "");
    const url = `${normalizedGateway}/${cleanCid}`;

    for (let attempt = 0; attempt <= retriesPerGateway; attempt++) {
      try {
        return await httpGet(url, timeoutMs);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isPermanentHttpError(error)) {
          errors.push(`${normalizedGateway}: ${message}`);
          break;
        }
        if (attempt < retriesPerGateway) {
          await sleep(200 * 2 ** attempt);
          continue;
        }
        errors.push(`${normalizedGateway}: ${message}`);
      }
    }
  }

  throw new Error(`Failed to fetch IPFS CID ${cleanCid} from all gateways: ${errors.join("; ")}`);
}

const SAFE_CID_PATTERN = /^[A-Za-z0-9]+$/;

export interface UnpinIpfsOptions {
  timeoutMs?: number;
  httpDelete?: (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<void>;
}

export async function unpinFromIPFSNode(
  cid: string,
  jwt: string,
  options: UnpinIpfsOptions = {},
): Promise<void> {
  const cleanCid = cid.trim().replace(/^\/+/, "");
  if (!cleanCid || !SAFE_CID_PATTERN.test(cleanCid)) {
    throw new Error("Invalid IPFS CID format.");
  }
  if (!jwt.trim()) {
    throw new Error("Pinata JWT is required to unpin a blob.");
  }

  const url = `https://api.pinata.cloud/pinning/unpin/${encodeURIComponent(cleanCid)}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_IPFS_TIMEOUT_MS;
  const headers = { Authorization: `Bearer ${jwt}` };

  if (options.httpDelete) {
    await options.httpDelete(url, headers, timeoutMs);
    return;
  }

  await axios.delete(url, { headers, timeout: timeoutMs });
}
