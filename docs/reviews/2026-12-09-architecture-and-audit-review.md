# fheENV — Architecture, Cryptography Review, Audit & Adoptability Roadmap

**Date:** 2026-12-09

---

## 1. Reality Check on FHE & Post-Quantum Claims

Before pitching fheENV to security engineers at larger organizations, these cryptographic facts must be clear and accurate:

1. **FHE _is_ lattice-based encryption — and lattice encryption has not been broken.**
   Fhenix CoFHE uses TFHE, which is built on lattice problems (LWE / RLWE). Lattice cryptography is the foundation of NIST's post-quantum standards (ML-KEM / Kyber and ML-DSA / Dilithium). What quantum computers break (via Shor's algorithm) is **RSA and Elliptic Curve Cryptography (ECC)** — not lattices.
2. **fheENV is not post-quantum ready today.**
   The AES-256-GCM blobs and TFHE ciphertexts resist quantum attacks, **but every access check and decryption permit in fheENV is gated by Ethereum's `secp256k1` ECDSA signatures** (wallets, Ledger, AWS KMS `ECC_SECG_P256K1`, CoFHE permits). A quantum attacker who breaks ECDSA can forge a team member's permit signature and ask the Threshold Network to decrypt the AES key.
3. **fheENV does not perform homomorphic computation.**
   In `fheenv/contracts/fheENVRegistry.sol`, the contract only stores two `euint128` handles and calls `FHE.allow`. It never computes on encrypted data. You are paying the latency, gas, and testnet-only complexity of on-chain FHE to use CoFHE as a threshold key-wrapping ACL. Security reviewers will ask why this isn't standard envelope encryption (KMS / Shamir / age / ML-KEM hybrid) without a blockchain in the critical path.

**Recommended positioning:**
Instead of claiming _"post-quantum ready because FHE replaced broken lattice encryption"_, pitch what is true and compelling:

> _"Zero-trust, threshold-encrypted secret custody with a verifiable on-chain audit trail — no single vendor or server ever holds your decryption key."_

---

## 2. End-to-End Architecture Diagram (Pre-Fix Baseline)

```text
================================================================================
                        1. PUSH FLOW  (`fheenv push`)
================================================================================

  Developer Machine
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ 1. Read local `.env`                                                    │
  │ 2. Generate random 32-byte AES-256 key                                  │
  │ 3. AES-256-GCM encrypt `.env` ──► Base64 blob (IV + ciphertext + tag)   │
  │ 4. Upload blob to Pinata (using Pinata JWT from OS Keyring)             │
  │         │                                                               │
  │         ▼                                                               │
  │    [ Public IPFS / Pinata ] ──► returns `blobCid` (old CIDs never unpinned)
  │         │                                                               │
  │ 5. Read current `version` from Sepolia (Bug #4: envName NOT lowercased) │
  │ 6. Split 32-byte AES key into two 16-byte halves: `keyHigh`, `keyLow`   │
  │ 7. Encrypt `keyHigh`, then `keyLow` via CoFHE SDK                       │
  │    (Bug #14: sequential, 2 round trips instead of 1 batched call)       │
  │         │                                                               │
  │         ▼                                                               │
  │ 8. Sign tx (WalletConnect / Ledger / AWS KMS / External) & pay ETH gas  │
  └─────────┼───────────────────────────────────────────────────────────────┘
            │  updateEnvironment(projectId, envName, inKeyHigh, inKeyLow, blobCid, version)
            ▼
  Ethereum Sepolia — fheENVRegistry.sol (UUPS Proxy)
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ • Checks `owners[projectId][msg.sender]` & `env.version == expected`    │
  │ • Overwrites `aesKeyHigh`, `aesKeyLow`, `blobCid`, increments `version` │
  │ • Calls FHE.allowThis(key) & FHE.allow(key, msg.sender) ONLY            │
  │                                                                         │
  │ BUG #1: `push` stops here! Existing teammates are NOT re-granted        │
  │         `FHE.allow` on the new handles, even though `hasAccess()`       │
  │         still returns `true`. Whole team + CI/CD gets locked out.       │
  │ BUG #2: `msg.sender` is NOT added to `members` / no `AccessGranted`     │
  │         event emitted -> a co-owner's later `rotate` locks them out.    │
  └─────────────────────────────────────────────────────────────────────────┘


================================================================================
                  2. PULL / RUN FLOW  (`fheenv pull` / `fheenv run`)
================================================================================

  Developer Machine / CI Runner / Production Container
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ 1. Read `aesKeyHigh`, `aesKeyLow`, `blobCid` from Sepolia (public view) │
  │    (Bug #4: envName NOT lowercased)                                     │
  │                                                                         │
  │ 2. Sign CoFHE self-permit with wallet (classical secp256k1 ECDSA)       │
  │    (Bug #14: `getOrCreateSelfPermit()` called twice, sequentially)      │
  │         │                                                               │
  │         ▼                                                               │
  │    [ Fhenix Threshold Network ]                                         │
  │    • Verifies ECDSA permit + checks on-chain `FHE.allow` ACL            │
  │    • Decrypts `aesKeyHigh`, then `aesKeyLow` -> returns plaintext halves│
  │         │                                                               │
  │ 3. Join `keyHigh` + `keyLow` -> 32-byte AES-256 key                     │
  │ 4. Fetch ciphertext from `https://gateway.pinata.cloud/ipfs/<blobCid>`  │
  │    (Bug #15: single public gateway, no timeout/retry/fallback/cache)    │
  │ 5. AES-256-GCM decrypt in memory                                        │
  │         │                                                               │
  │         ├── `pull`: write `.env.local` (mode 0600)                      │
  │         └── `run`:  parse `.env` (Bug #9: breaks on multiline/PEM)      │
  │                     spawn child process (Bug #11: drops SIGTERM)        │
  └─────────────────────────────────────────────────────────────────────────┘


================================================================================
            3. REVOKE & ROTATE FLOW  (`fheenv team remove` / `rotate`)
================================================================================

  Owner Machine
  ┌─────────────────────────────────────────────────────────────────────────┐
  │ 1. `revokeAccess(projectId, envName.toLowerCase(), member)`             │
  │    • Sets `members[...]=false`, emits `AccessRevoked`                   │
  │    • CoFHE has NO `revokeAllow`: removed member STILL decrypts old      │
  │      handles until Step 4 completes!                                    │
  │    • Bug #4: lowercases envName, so revoking `Production` misses it!    │
  │                                                                         │
  │ 2. `getActiveMembers()`: scans ALL `AccessGranted`/`AccessRevoked` logs │
  │    from `deployedAtBlock` to `"latest"` in ONE `eth_getLogs` call       │
  │    • Bug #5: RPCs reject >50k blocks -> breaks after ~7 days!           │
  │    • Bug #2: omits owners who pushed without explicit `grantAccess`     │
  │                                                                         │
  │ 3. Re-encrypt local `.env` with fresh AES key -> new IPFS blob -> FHE   │
  │ 4. `updateEnvironment(...)` -> `batchGrantAccess(remainingMembers)`     │
  └─────────────────────────────────────────────────────────────────────────┘


================================================================================
              4. WEB DASHBOARD & DISTRIBUTION  (Frontend + Releases)
================================================================================

  Browser (`fheenv.vercel.app`)                CLI Releases (`install.sh` / `update`)
  ┌──────────────────────────────────────┐     ┌─────────────────────────────────────┐
  │ /dashboard                           │     │ GitHub Releases (`@yao-pkg/pkg`)    │
  │  └─ Bug #5: unchunked getLogs        │     │  • Bug #8: no SHA256/signature      │
  │                                      │     │  • Bug #8: linux-arm64 is 404       │
  │ /project/[id]                        │     │  • Bug #8: /tmp rename EXDEV        │
  │  ├─ Bug #6: loops 0..nextProjectId   │     │  • Bug #16: native addons           │
  │  │    firing 2*N RPC calls on mount  │     │    (keyring, node-hid) cross-built  │
  │  └─ <AuditLog>                       │     └─────────────────────────────────────┘
  │      ├─ Bug #7: pulls EVERY log      │
  │      │    on whole contract + N+1    │
  │      │    Blockscout tx.from calls   │
  │      └─ Bug #7: drops OwnerRemoved   │
  │           & OwnershipTransferred     │
  │                                      │
  │ /project/[id]/env/[env] -> redirects │
  │  └─ Bug #12: 1,260+ lines of dead    │
  │       secret UI (Bugs #9, #10)       │
  │                                      │
  │ POST /api/ipfs (STILL LIVE)          │
  │  └─ Bug #3: zero auth/rate-limit     │
  │       open public Pinata uploader    │
  └──────────────────────────────────────┘
```

---

## 3. Why Big Teams Won't Adopt It Today (Root Causes)

| Friction Point                                          | Why it blocks big teams                                                                                                                                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Testnet-only dependency (Sepolia)**                | No SLA, resets/congestion happen, and security teams cannot sign off on production credentials living on a testnet.                                                                                                     |
| **2. Every app boot depends on 3 external networks**    | `fheenv run` hits **Sepolia RPC + Fhenix Threshold Network + public Pinata gateway** synchronously at startup. If 100 pods autoscale during an incident and any one rate-limits or hiccups, **production cannot boot**. |
| **3. Public metadata & permanent encrypted blobs**      | Project names, team wallet graphs (who joined/left and when), update cadence, and every historical IPFS CID are public forever on-chain. Old blobs stay pinned on public IPFS forever.                                  |
| **4. Wallet + ETH gas + no SSO/OIDC**                   | Enterprises onboard/offboard via Okta, Google Workspace, GitHub OIDC, and AWS IAM Roles — not by funding developers' MetaMask wallets with ETH for gas on every edit.                                                   |
| **5. All-or-nothing `.env` files & delayed revocation** | Real orgs need per-key or per-service scoping, secret versioning/rollback, and instant revocation without needing an owner to have a local `.env` file on disk to re-encrypt.                                           |
| **6. Legal & positioning friction**                     | Claiming "post-quantum ready because FHE replaced broken lattice encryption" loses credibility with security engineers. Elastic License 2.0 + mismatched `ISC`/`MIT` headers trigger enterprise legal rejections.       |

---

## 4. Audit Findings (#1–#19)

### Must fix (#1–#11)

1. **Pushing an update silently locks out the whole team** (`fheenv/cli/src/commands/push.ts`, `fheenv/contracts/fheENVRegistry.sol`) — `updateEnvironment` creates new handles and only calls `FHE.allow(key, msg.sender)`; `push` never re-grants active members.
2. **Rotating as a co-owner locks out the primary owner** (`fheenv/contracts/fheENVRegistry.sol`, `fheenv/cli/src/lib/contracts-node.ts`) — `updateEnvironment` does not set `members[...][msg.sender] = true` or emit `AccessGranted`, so `getActiveMembers` omits the uploader.
3. **Unauthenticated IPFS upload endpoint lets anyone abuse your Pinata account** (`fheenv/frontend/app/api/ipfs/route.ts`) — `POST /api/ipfs` has no auth, no signature check, no rate limit, no size limit, and no active callers.
4. **Case mismatch between commands breaks revocation** (`push.ts`, `pull.ts`, `run.ts`, `team-add.ts` vs `rotate.ts`, `team-remove.ts`) — `rotate`/`team-remove` lowercase `envName`, while other commands do not, causing split environments on `keccak256(bytes(envName))`.
5. **Unchunked `eth_getLogs` calls break rotation, member removal, and dashboard after ~1 week** (`contracts-node.ts`, `dashboard/page.tsx`) — Public RPCs reject `[fromBlock, "latest"]` queries over ~50,000 blocks.
6. **Project page fires `2×N` RPC calls across every project on the contract** (`fheenv/frontend/app/(app)/project/[id]/page.tsx`) — Loops `0..nextProjectId-1` mounting 2 reads per project for every project on the shared registry.
7. **Audit log scans all projects in the browser, floods Blockscout, and drops owner removals** (`AuditLog.tsx`, `contracts.ts`) — Omits `OwnerRemoved` & `ProjectOwnershipTransferred`, pulls whole-contract logs, and runs unbounded `Promise.all` for `tx.from`.
8. **CLI installer/updater skips checksum verification, breaks on Linux ARM64, and can fail across `/tmp` mounts** (`update.ts`, `install.sh`, `install.ps1`, `release-cli.yml`) — No `SHA256SUMS`, missing `linux-arm64` build, and `os.tmpdir()` -> `~/.fheenv/bin` `EXDEV` rename risk.
9. **`.env` parsers disagree and silently corrupt valid secrets** (`envParser.ts`, `env-parser-node.ts`) — Truncates `"abc #def"` in frontend, fails on multiline PEM keys, escaped quotes, and `export KEY=VAL`.
10. **Frontend AES encryption crashes on `.env` files larger than ~64 KB** (`fheenv/frontend/lib/aes.ts`) — `btoa(String.fromCharCode(...combined))` overflows the JS call stack.
11. **`fheenv run` ignores `SIGTERM`/`SIGINT` instead of forwarding shutdown signals** (`fheenv/cli/src/commands/run.ts`) — Kills `fheenv` without propagating `SIGTERM`/`SIGINT` to the child process.

### Should fix (#12–#17)

12. **1,260+ lines of dead frontend secret-management code and outdated README** (`PushEnvForm.tsx`, `SecretsTable.tsx`, `TeamManager.tsx`, `lib/aes.ts`, `lib/cofhe.ts`, `lib/ipfs.ts`, `lib/envParser.ts`, `README.md`) — Unreachable UI and unused deps (`@rainbow-me/rainbowkit`, `zod`, frontend `@cofhe/sdk`).
13. **Core CLI commands (`push`, `pull`, `run`, `init`) have zero tests** (`fheenv/cli/test/`).
14. **Sequential FHE encrypt/decrypt calls double latency on every push and app start** (`push.ts`, `pull.ts`, `run.ts`, `fhe-node.ts`).
15. **IPFS fetch uses one public gateway with no timeout, retry, or fallback** (`fheenv/cli/src/lib/ipfs-node.ts`).
16. **Standalone `pkg` release binaries lack smoke tests and cross-compile macOS x64 with native addons** (`.github/workflows/release-cli.yml`, `fheenv/cli/package.json`).
17. **Conflicting licenses across the repo** (`LICENSE` = ELv2, `fheenv/package.json` = ISC, `fheENVRegistry.sol` = MIT).

### Nice to have (#18–#19)

18. **Duplicate 100-member batching and dead v1 helpers** (`rotation.ts`, `contracts-node.ts`, `config.ts`, `env-parser-node.ts`).
19. **Hardcoded version strings (`0.5.0`) and Sepolia chain ID (`11155111`)** (`index.ts`, `update.ts`, frontend pages).

---

## 5. Roadmap to Make fheENV Adoptable

### Phase 1 — Make the Current Product Solid & Honest (Immediate)

1. Fix all critical bugs **#1–#11** with automated tests.
2. Address **#12–#17**: decide whether the web app is audit-only or a full secret manager, add CLI command tests, batch FHE calls, harden IPFS fetching + release binaries, and unify the repository license (MIT or Apache-2.0 for enterprise adoption).
3. Update positioning and docs to drop inaccurate "post-quantum ready / lattice broken" claims and accurately describe threshold-encrypted custody + verifiable on-chain auditability.

### Phase 2 — Make It Production-Safe for Real Teams (Short-Term)

1. **Pluggable private blob storage (S3 / R2 / GCS alongside IPFS):** Keep client-side AES-256-GCM encryption while letting teams store blobs in private buckets with lifecycle cleanup on rotation.
2. **Resilient `fheenv run`:** Add optional keyring-encrypted local caching + fallback RPC URLs so autoscaling pods survive transient RPC/gateway hiccups.
3. **Zero-local-file rotation:** Allow `rotate` / `team remove` to decrypt in memory and re-encrypt without requiring a plaintext `.env` file on the admin's disk.
4. **CI/CD & K8s integrations:** Official GitHub Action, Docker/K8s init-container, and `npm` / Homebrew distribution alongside native binaries.

### Phase 3 — Pick a Strategic Product Path (Medium-Term)

- **Option A — Web3 / DeFi / Protocol Secret Manager (best fit for current stack):** First-class Gnosis Safe multisig approvals for secret updates/rotations, CoFHE Mainnet deployment, private S3/R2 blobs, and K8s/CI integrations.
- **Option B — True Post-Quantum Zero-Knowledge Secret Manager for General Enterprises:** Replace Ethereum/ECDSA/gas with OIDC/SSO identity (Okta, GitHub OIDC, AWS IAM), true post-quantum hybrid cryptography (NIST ML-KEM-1024 + X25519 and ML-DSA signatures), self-hostable encrypted storage with optional transparency log anchoring, per-secret RBAC, and instant revocation.
