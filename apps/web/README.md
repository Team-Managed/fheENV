# fheENV — Web Dashboard

The web UI for fheENV. Built with Next.js 16 (App Router), wagmi v2, and viem.

**Live:** [fheenv.vercel.app](https://fheenv.vercel.app)

## Features

- Connect any EVM wallet (MetaMask, Coinbase Wallet, etc.)
- Create projects on-chain
- Open `production`, `staging`, `development`, or custom environments (`/project/[id]/env/[env]`)
- Push, view, edit, and download secrets (AES-256-GCM encrypted/decrypted in-browser)
- Authenticated, size-capped, rate-limited `/api/ipfs` upload proxy (EIP-191 + on-chain `owners()` check)
- View active environment members and grant/revoke access
- Full on-chain audit log (chunked RPC queries) with CSV export

## Local Development

```bash
# From the monorepo root
pnpm install

# Start the frontend dev server
cd apps/web
cp ../../.env.example .env.local  # fill in values (see below)
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

## Environment Variables

| Variable                            | Description                                         |
| ----------------------------------- | --------------------------------------------------- |
| `NEXT_PUBLIC_REGISTRY_ADDRESS`      | Deployed fheENVRegistry proxy address               |
| `NEXT_PUBLIC_REGISTRY_DEPLOY_BLOCK` | Proxy deployment block for bounded event queries    |
| `NEXT_PUBLIC_CHAIN_ID`              | Chain ID (`11155111` for Sepolia)                   |
| `NEXT_PUBLIC_SEPOLIA_RPC`           | Sepolia RPC endpoint                                |
| `NEXT_PUBLIC_IPFS_GATEWAY`          | Optional custom HTTPS IPFS gateway for blob fetches |
| `PINATA_JWT`                        | Server-side Pinata JWT (used by `/api/ipfs` route)  |

> `PINATA_JWT` is **server-side only** — it's used by `app/api/ipfs/route.ts` after verifying an EIP-191 owner signature and is never exposed to the browser.

## Project Structure

```
app/
├── (landing)/               Landing page (public)
├── (app)/                   Dashboard (wallet-gated)
│   ├── dashboard/           Project list
│   └── project/[id]/
│       ├── page.tsx         Project overview, environments & audit log
│       └── env/[env]/       In-browser secrets editor & team manager
├── api/ipfs/                Authenticated IPFS upload proxy
├── docs/                    Fumadocs documentation
├── layout.tsx               Root layout + fonts
└── providers.tsx            Wagmi + React Query + PostHog providers

components/
├── landing/                 Landing page sections
├── ui/                      Reusable UI primitives
├── PushEnvForm.tsx          Push secrets flow (with member re-granting)
├── SecretsTable.tsx         View/edit/decrypt/download secrets
├── TeamManager.tsx          Active member list + grant/revoke access
└── AuditLog.tsx             On-chain event timeline + CSV export

lib/
├── aes.ts                   AES-256-GCM (Web Crypto, chunked base64)
├── audit-log.ts             Audit log decoder + concurrency limiter
├── cofhe.ts                 CoFHE SDK client setup
├── contracts.ts             Registry ABI, address & chain config
├── envParser.ts             .env parser/serializer
├── ipfs-auth.ts             EIP-191 upload auth, size, replay & rate checks
├── ipfs.ts                  Signed upload + multi-gateway IPFS fetch
├── logs.ts                  Chunked RPC log queries & member replay
├── project-ownership.ts     Owner reconstruction from registry events
└── utils.ts                 Tailwind merge helper
```

## Build

```bash
pnpm run build
```

Deployed automatically via Vercel on push to `main`.
