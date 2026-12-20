<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-full.svg" />
    <source media="(prefers-color-scheme: light)" srcset="apps/web/public/brand/logo-full-light.svg" />
    <img src="apps/web/public/brand/logo-full.svg" alt="fheENV" width="320" />
  </picture>
  <br /><br />
  <p><strong>Your .env, encrypted. Not even us.</strong></p>
  <p>Zero-trust, threshold-encrypted secret custody with a verifiable on-chain audit trail on Fhenix CoFHE.</p>
  <br />
  <a href="https://fheenv.vercel.app"><img src="https://img.shields.io/badge/Web%20App-fheenv.vercel.app-2DD4BF?style=flat-square&logo=vercel&logoColor=white" alt="Web App" /></a>
  <a href="https://fheenv.vercel.app/docs"><img src="https://img.shields.io/badge/Docs-fheenv.vercel.app/docs-0EA5E9?style=flat-square" alt="Docs" /></a>
  <a href="https://github.com/Team-Managed/fheENV/releases/latest"><img src="https://img.shields.io/github/v/release/Team-Managed/fheENV?style=flat-square&color=2DD4BF&label=CLI" alt="CLI Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Elastic%20v2-94A3B8?style=flat-square" alt="License" /></a>
</div>

---

# fheENV

> **Your .env, encrypted. Not even us.**

Zero-trust, threshold-encrypted secret custody powered by Fhenix CoFHE.  
Secrets are AES-256-GCM encrypted on your device before upload, and the AES key is stored on-chain as two `euint128` FHE ciphertexts — no single server or node operator can read them. Access requires an on-chain `FHE.allow` grant and an Ethereum wallet permit signature (`secp256k1` ECDSA).

---

## How it works

```
Your .env file
      │
      ▼ AES-256-GCM  (random key, generated locally, never transmitted)
Encrypted blob ──────────────► IPFS  (gibberish without the key)
      │
AES key (32 bytes)
      │ split into two 16-byte halves
      ▼ FHE.asEuint128 × 2  (Fhenix CoFHE)
On-chain handles ────────────► Sepolia  (encrypted — even node operators can't read)
```

**To decrypt:**  
Threshold Network decrypts your two `euint128` handles locally → reassemble 32-byte AES key → fetch IPFS blob → decrypt locally. Plaintext never leaves your machine.

---

## Deployed contract

|               |                                                                                 |
| ------------- | ------------------------------------------------------------------------------- |
| **Network**   | Ethereum Sepolia (chain ID `11155111`)                                          |
| **Address**   | `0xb9a29d0Cfb402d91c6f70eF117758C118f00F5B2`                                    |
| **Etherscan** | https://sepolia.etherscan.io/address/0xb9a29d0Cfb402d91c6f70eF117758C118f00F5B2 |

---

## Installation

### Option A — One-line install (recommended)

The install script downloads the correct binary for your platform, places it in the right directory, and configures your shell's PATH automatically.

#### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/Team-Managed/fheENV/main/install.sh | bash
```

The script:

1. Detects your OS and CPU architecture
2. Downloads the latest `fheenv` binary and `SHA256SUMS` from [GitHub Releases](https://github.com/Team-Managed/fheENV/releases/latest)
3. Verifies the SHA-256 checksum before installing the binary to `~/.fheenv/bin/`
4. Appends the following to `~/.bashrc`, `~/.zshrc`, and `~/.bash_profile` (whichever exist):

```bash
# fheenv
export PATH="$HOME/.fheenv/bin:$PATH"
```

After installation, either open a new terminal or run:

```bash
source ~/.bashrc   # bash users
source ~/.zshrc    # zsh users (default on macOS)
```

Verify:

```bash
fheenv --version
```

#### Windows (PowerShell)

Run PowerShell as Administrator and execute:

```powershell
irm https://raw.githubusercontent.com/Team-Managed/fheENV/main/install.ps1 | iex
```

The script:

1. Downloads the latest `fheenv-windows-x64.exe` and `SHA256SUMS` from [GitHub Releases](https://github.com/Team-Managed/fheENV/releases/latest)
2. Verifies the SHA-256 checksum before installing the binary to `%USERPROFILE%\.fheenv\bin\fheenv.exe`
3. Permanently adds `%USERPROFILE%\.fheenv\bin` to your **User PATH** (no admin rights needed for PATH update)

Open a **new** terminal and verify:

```powershell
fheenv --version
```

---

### Option B — Manual download

1. Go to the [latest release](https://github.com/Team-Managed/fheENV/releases/latest)
2. Download the binary (and verify against `SHA256SUMS`) for your platform:

   | Platform              | File                     |
   | --------------------- | ------------------------ |
   | macOS (Apple Silicon) | `fheenv-macos-arm64`     |
   | macOS (Intel)         | `fheenv-macos-x64`       |
   | Linux x64             | `fheenv-linux-x64`       |
   | Linux ARM64           | `fheenv-linux-arm64`     |
   | Windows x64           | `fheenv-windows-x64.exe` |

3. Make it executable and move it to a directory on your PATH:

**macOS / Linux:**

```bash
chmod +x fheenv-macos-arm64          # or your platform binary
mkdir -p ~/.fheenv/bin
mv fheenv-macos-arm64 ~/.fheenv/bin/fheenv

# Add to PATH — add this line to your ~/.zshrc or ~/.bashrc
echo 'export PATH="$HOME/.fheenv/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

**Windows (PowerShell):**

```powershell
$dir = "$env:USERPROFILE\.fheenv\bin"
New-Item -ItemType Directory -Force -Path $dir
Move-Item fheenv-windows-x64.exe "$dir\fheenv.exe"

# Add to User PATH permanently
$current = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($current -notlike "*$dir*") {
    [Environment]::SetEnvironmentVariable("PATH", "$current;$dir", "User")
}
# Refresh current session
$env:PATH = "$env:PATH;$dir"
```

---

### Option C — Build from source

```bash
git clone https://github.com/Team-Managed/fheENV.git
cd fheENV
pnpm install --frozen-lockfile
pnpm run build:cli  # compiles TypeScript → packages/cli/dist/
cd packages/cli && npm link  # makes `fheenv` available globally
```

---

## CLI — complete guide

### Authentication

Production mode never asks fheENV for an Ethereum private key. Interactive
users approve requests with WalletConnect (the default) or Ledger. Headless
workers use AWS KMS secp256k1 or a bounded external signer process. The
passphrase-encrypted local wallet remains available only in explicit
`development` mode.

Store non-signing credentials in the native OS store:

```bash
fheenv credentials set keyring://walletconnect/project-id
fheenv credentials set keyring://storage/pinata/default
fheenv credentials status
```

The first command accepts hidden terminal input; use `--stdin` explicitly in
automation. macOS uses Keychain, Windows uses Credential Manager, and Linux
uses Secret Service. Headless systems can use explicit `env://NAME` or
`exec://provider/key` references.

---

### Project config — `.fheenv.json`

Every command (except `login`) reads this file from the current directory. `fheenv init` creates it.

```json
{
  "version": 2,
  "projectId": 0,
  "registryAddress": "0xb9a29d0Cfb402d91c6f70eF117758C118f00F5B2",
  "chainId": 11155111,
  "rpc": { "url": "https://ethereum-sepolia-rpc.publicnode.com" },
  "deployedAtBlock": 1234567,
  "securityMode": "production",
  "signer": {
    "type": "walletconnect",
    "credentialRef": "keyring://walletconnect/project-id",
    "expectedAddress": "0x..."
  },
  "storage": {
    "provider": "pinata",
    "credentialRef": "keyring://storage/pinata/default"
  }
}
```

Version 2 contains references and public metadata only, so it can be reviewed
and committed. Migrate a legacy file with `fheenv migrate credentials
--storage-credential keyring://storage/pinata/default
--walletconnect-credential keyring://walletconnect/project-id --dry-run`, then
repeat without `--dry-run`.

---

### Commands

#### `fheenv signer`

```bash
fheenv signer configure walletconnect \
  --credential keyring://walletconnect/project-id
fheenv signer configure ledger --derivation-path "44'/60'/0'/0/0"
fheenv signer configure aws-kms --key-id <arn> --expected-address 0x...
fheenv signer configure external --provider fireblocks --expected-address 0x...
fheenv signer status
```

WalletConnect and Ledger display and verify the selected address before the
configuration is written. AWS uses its default SDK credential chain. External
providers are selected with an absolute executable path in
`FHEENV_EXTERNAL_SIGNER_<PROVIDER>`. See the
[CLI command reference](./apps/web/content/docs/cli/commands.mdx) for
trust boundaries and recovery.

---

#### `fheenv init`

Create a new project on-chain and write `.fheenv.json` to the current directory.

```bash
fheenv init \
  --name "my-app" \
  --registry 0xb9a29d0Cfb402d91c6f70eF117758C118f00F5B2 \
  --rpc https://sepolia.infura.io/v3/YOUR_KEY \
  --chain-id 11155111
```

| Flag                         | Default       | Description                     |
| ---------------------------- | ------------- | ------------------------------- |
| `-n, --name <name>`          | required      | Project name (1–64 chars)       |
| `-r, --registry <address>`   | required      | fheENVRegistry contract address |
| `--rpc <url>`                | required      | Sepolia RPC endpoint            |
| `--chain-id <id>`            | required      | `11155111` for Sepolia          |
| `--storage-credential <ref>` | keyring       | Pinata credential reference     |
| `--signer <type>`            | WalletConnect | Production signer type          |
| `--analytics`                | disabled      | Opt in to minimal CLI analytics |

---

#### `fheenv push`

Encrypt your local `.env` file and push it to fheENV.

```bash
fheenv push
fheenv push --env staging --file .env.staging
```

What happens step-by-step:

1. Reads your `.env` file from disk
2. Generates a fresh random 256-bit AES key
3. Encrypts the entire `.env` content with AES-256-GCM (output: encrypted blob)
4. Uploads the encrypted blob to IPFS via Pinata — gets back a CID
5. Splits the AES key into two 128-bit halves
6. FHE-encrypts both halves in a single batched Threshold Network call (ZK proof generated locally)
7. Submits `updateEnvironment(projectId, envName, encHigh, encLow, cid, version)` to Sepolia
8. Automatically re-grants `FHE.allow` on the new handles to all existing active members (`version > 0`) so teammates and CI runners are never locked out by an update

| Flag                | Default      | Description           |
| ------------------- | ------------ | --------------------- |
| `-e, --env <name>`  | `production` | Environment name      |
| `-f, --file <path>` | `.env`       | Local file to encrypt |

---

#### `fheenv pull`

Decrypt secrets from fheENV and write them to a local file.

```bash
fheenv pull
fheenv pull --env staging --output .env.staging.local
```

| Flag                  | Default      | Description         |
| --------------------- | ------------ | ------------------- |
| `-e, --env <name>`    | `production` | Environment to pull |
| `-o, --output <path>` | `.env.local` | Output file path    |

---

#### `fheenv run`

Decrypt secrets and inject them directly into a child process — **nothing written to disk**. Closes the signer session before spawning the child and forwards `SIGINT`, `SIGTERM`, and `SIGHUP` for graceful shutdowns. Optional custom IPFS gateway via `FHEENV_IPFS_GATEWAY`.

```bash
fheenv run -- node server.js
fheenv run --env staging -- npm start
fheenv run --env production -- python manage.py runserver
```

| Flag               | Default      | Description           |
| ------------------ | ------------ | --------------------- |
| `-e, --env <name>` | `production` | Environment to inject |

---

#### `fheenv team add`

Grant another wallet address the ability to decrypt a specific environment.

```bash
fheenv team add --member 0xTeammateAddress --env production
```

| Flag                     | Default      | Description                      |
| ------------------------ | ------------ | -------------------------------- |
| `-m, --member <address>` | required     | Ethereum address to grant access |
| `-e, --env <name>`       | `production` | Environment to grant access to   |

---

#### `fheenv team remove`

Revoke a teammate and rotate the environment key by default. If `--file` is omitted, fheENV decrypts the current environment in memory and re-encrypts it with a fresh AES key without writing plaintext to disk.

```bash
fheenv team remove --member 0xTeammateAddress --env production
fheenv team remove --member 0xTeammateAddress --env production --file .env
```

The command exits non-zero if revocation succeeds but rotation or member
regrant fails. `--no-rotate` is an explicit exception: the removed member can
still decrypt the current ciphertext handles until a later rotation.

| Flag                     | Default      | Description                            |
| ------------------------ | ------------ | -------------------------------------- |
| `-m, --member <address>` | required     | Ethereum address to revoke             |
| `-e, --env <name>`       | `production` | Environment                            |
| `-f, --file <path>`      | in-memory    | Optional local `.env` source to rotate |
| `--no-rotate`            | disabled     | Explicitly skip rotation               |

---

#### `fheenv rotate`

Re-encrypt the environment with a brand new AES key and re-grant access to all current members. By default (`--file` omitted), rotates directly in memory from the current on-chain/IPFS ciphertext.

```bash
fheenv rotate
fheenv rotate --env staging
fheenv rotate --env staging --file .env.staging
```

What happens step-by-step:

1. Reads the current environment version and ciphertext handles from chain (optimistic lock)
2. Scans `AccessGranted` / `AccessRevoked` chain events (chunked pagination) to build the current active member list
3. Decrypts the current `.env` in memory (or reads `--file <path>` if provided)
4. Generates a fresh AES-256 key and re-encrypts the payload
5. Uploads the new encrypted blob to IPFS
6. FHE-encrypts both new key halves in one batch and submits to chain — old ciphertext handles are abandoned
7. Calls `batchGrantAccess` to re-issue FHE permits to all active members on the new handles

After rotation, any removed members' old FHE permits are worthless.

| Flag                | Default      | Description                              |
| ------------------- | ------------ | ---------------------------------------- |
| `-e, --env <name>`  | `production` | Environment to rotate                    |
| `-f, --file <path>` | in-memory    | Optional local `.env` file to re-encrypt |
| `--regrant-only`    | disabled     | Recover member grants only               |

---

#### Local audit and analytics

```bash
fheenv export-audit --output audit.csv
fheenv analytics enable
fheenv analytics status
fheenv analytics disable
```

The audit file is local operational evidence, not a durable compliance ledger.
CLI analytics are disabled by default and collect only a random installation
ID, CLI version, OS family, command success, and an optional coarse duration
bucket. Wallets, projects, environments, CIDs, transactions, arguments, paths,
errors, and secret-derived data are excluded.

---

### End-to-end workflow example

```bash
# ── Day 1: Setup ──────────────────────────────────────────────────────────────

# 1. Install fheenv (macOS/Linux)
curl -fsSL https://raw.githubusercontent.com/Team-Managed/fheENV/main/install.sh | bash
source ~/.zshrc

# 2. Store credentials and pair the default WalletConnect signer
fheenv credentials set keyring://walletconnect/project-id
fheenv credentials set keyring://storage/pinata/default

# 3. Initialize a project in your repo
cd my-app
fheenv init \
  --name "my-app" \
  --registry 0xb9a29d0Cfb402d91c6f70eF117758C118f00F5B2 \
  --rpc https://sepolia.infura.io/v3/YOUR_KEY \
  --chain-id 11155111

# 4. Push your secrets (assuming .env exists)
fheenv push --env production

# ── Day 2: Onboard a teammate ─────────────────────────────────────────────────

fheenv team add --member 0xTeammate --env production

# ── Day 3: Use in dev ─────────────────────────────────────────────────────────

# Option A: write decrypted secrets to .env.local
fheenv pull --env production

# Option B: inject into process without touching disk (recommended)
fheenv run --env production -- node index.js

# ── Day 4: Someone leaves the team ────────────────────────────────────────────

fheenv team remove --member 0xFormerTeammate --env production
# → Revokes and rotates in memory (or pass --file .env). Exits non-zero with recovery guidance on partial failure.

# ── CI/CD: organization-managed signing ───────────────────────────────────────

fheenv signer configure aws-kms \
  --key-id "$FHEENV_AWS_KMS_KEY_ARN" \
  --expected-address 0x...
fheenv run --env production -- npm start
```

---

## Web Dashboard

The web UI at [fheenv.vercel.app](https://fheenv.vercel.app) provides visual management alongside the CLI:

- Create projects on-chain
- Open `production`, `staging`, `development`, or custom environments (`/project/[id]/env/[env]`)
- Push/pull/edit secrets (AES-256-GCM encrypted in-browser; `/api/ipfs` requires a project owner's EIP-191 signature, replay nonce, 256 KB limit, and rate limit)
- View active members and grant/revoke team access
- Export chunked on-chain audit evidence (including `OwnerRemoved` & `ProjectOwnershipTransferred`) as CSV

Connect any EVM wallet (MetaMask, Coinbase Wallet, etc.) on Sepolia to get started.

---

## Contributing

We welcome contributions! See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup instructions and guidelines.

## Security

Found a vulnerability? Please report it privately. See [SECURITY.md](./SECURITY.md).

## License

This project is licensed under the [Elastic License 2.0](./LICENSE).

You are free to use, modify, self-host, and contribute. You may **not** offer fheENV as a competing managed service or resell it.
