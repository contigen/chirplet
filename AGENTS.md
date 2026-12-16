# Project Handoff: Chirplet (`STL1`) — Acoustic & Single-SMS Offline Payments on Stellar (Next.js + Soroban v30)

## 1. Mission, Scope & Hackathon Alignment

* **Hackathon:** Stellar Hacks: Full Orbit (Submissions open **Dec 14, 2026**, deadline **Dec 29, 2026**).
* **Product Name:** **Chirplet** (wire prefix `STL1`).
* **Core Product Loop:**
1. An internet-disconnected sender (**Offline Phone**) derives/holds an Ed25519 keypair mapped to a 64-bit `mux_id` inside a single deployed **Protocol 30 Soroban Vault Contract** utilizing **CAP-0084 Muxed Contract Addresses (`W...` strkeys)**.
2. Offline, the sender signs a compact **93-byte binary payment intent** and transmits it via either:
* **FSK Acoustic Tones** (speaker-to-mic Web Audio chirp), or
* **Single-SMS String** (`STL1:<base64url>`, 129 characters total—fits inside one standard 160-character GSM SMS).


3. An internet-connected **Next.js App & API Relay** captures the audio or SMS string, validates its `CRC-16/CCITT-FALSE` checksum locally before spending gas, and submits `execute_intent` to Stellar Testnet.
4. The Soroban contract verifies the domain-separated Ed25519 signature on-chain, updates internal `mux_id` balances and nonces, pays a small relayer fee, and emits a settlement event.


* **Judging Rubric Alignment (100 Points):**
* **Working Product (30 pts):** Builds cleanly, deploys to Stellar Testnet, executes real transactions, and runs from a fresh clone via a **single root command (`npm run demo`)**. Must include a deterministic **Audio Loopback / Digital Inject** mode alongside live mic/speaker FSK so noisy rooms or headless CI never block verification.
* **Innovation (25 pts):** Combines Protocol 30 (`Bell`) `CAP-0084` `W...` muxed contract sub-accounts, custom 93-byte binary Soroban authorization, and Web Audio FSK acoustic framing.
* **Market Fit (25 pts):** Non-custodial offline/low-connectivity payments and emergency fallback rails without telco custody risk.
* **Code Quality (20 pts):** Modular Rust + TypeScript monorepo, automated unit/integration tests, zero hardcoded secrets, and transparent documentation separating live on-chain execution from locally simulated carrier/voice-call layers.



---

## 2. Monorepo Layout & Root Configuration

Create the repository with this exact structure:

```text
chirplet/
├── AGENTS.md                        # This complete technical specification & runbook
├── README.md                        # Overview, Testnet Contract IDs, Tx Hashes, Real vs. Simulated disclosure, How to Run
├── package.json                     # Root npm workspaces & unified scripts
├── .env.example                     # Non-secret environment variable template
├── .gitignore                       # Ignores .env, node_modules, .next, target, dist
├── contracts/
│   └── chirplet_vault/
│       ├── Cargo.toml               # soroban-sdk = "30"
│       └── src/
│           ├── lib.rs               # Vault contract entrypoints, MuxedAddress handling, events
│           ├── codec.rs             # 27-byte header unpacker + canonical XDR domain-separated SHA-256
│           └── test.rs              # Unit tests: muxed deposits, valid intents, replay, expiry, bad sig, withdraw
├── packages/
│   └── protocol/                    # Shared TypeScript binary codec, CRC-16, and PCM FSK modem
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── packet.ts            # 93-byte pack/unpack, CRC-16/CCITT-FALSE, STL1 SMS codec, canonical digest
│           ├── fsk.ts               # Pure TS PCM FSK modulator & Goertzel demodulator (Node & Browser)
│           └── index.ts
├── apps/
│   └── web/                         # Next.js (App Router + TypeScript + Tailwind dark mode) UI & API Relay
│       ├── package.json
│       ├── next.config.ts
│       ├── tsconfig.json
│       └── src/
│           ├── app/
│           │   ├── layout.tsx
│           │   ├── page.tsx         # Split-screen UI: Offline Phone (left) & Acoustic/SMS Relay (right)
│           │   └── api/
│           │       ├── relay/
│           │       │   ├── sms/route.ts      # POST: decodes `STL1:...`, validates CRC-16, submits Soroban tx
│           │       │   └── packet/route.ts   # POST: decodes hex/base64 packet, validates CRC-16, submits tx
│           │       └── account/
│           │           ├── [muxId]/route.ts  # GET: queries on-chain balance, nonce, pubkey & W... address
│           │           └── register/route.ts # POST: sponsors on-chain register_subaccount for new demo users
│           ├── components/
│           │   ├── OfflinePhonePane.tsx      # Airplane-mode wallet, FSK chirp player, STL1 SMS generator
│           │   ├── RelayBridgePane.tsx       # Live mic listener, loopback inject, SMS webhook simulator, tx feed
│           │   └── PacketInspector.tsx       # Live byte-level hex/field/CRC-16/signature breakdown
│           └── lib/
│               ├── audioModem.ts    # Browser Web Audio OscillatorNode & AnalyserNode wrapper around @chirplet/protocol
│               └── stellarRelay.ts  # Shared Stellar RPC simulation, signing, submission & balance reader
└── scripts/
    ├── setup-testnet.ts             # Funds accounts via Friendbot, deploys contract + mock SEP-41 token, writes .env
    └── cli-demo.ts                  # Single-command end-to-end Testnet verification (`npm run demo`)

```

### Root `package.json` Specification

```json
{
  "name": "chirplet",
  "private": true,
  "workspaces": [
    "packages/*",
    "apps/*"
  ],
  "scripts": {
    "build:contract": "stellar contract build --manifest-path contracts/chirplet_vault/Cargo.toml",
    "test:contract": "cargo test --manifest-path contracts/chirplet_vault/Cargo.toml",
    "test:protocol": "npm --workspace=packages/protocol test",
    "test": "npm run test:contract && npm run test:protocol",
    "deploy:testnet": "npx tsx scripts/setup-testnet.ts",
    "demo": "npx tsx scripts/cli-demo.ts",
    "dev": "npm --workspace=apps/web run dev",
    "build": "npm --workspace=packages/protocol run build && npm --workspace=apps/web run build"
  }
}

```

### `.env.example` Specification

```env
NEXT_PUBLIC_STELLAR_NETWORK=TESTNET
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
NEXT_PUBLIC_VAULT_CONTRACT_ID=
NEXT_PUBLIC_TOKEN_CONTRACT_ID=
RELAYER_SECRET_KEY=
DEMO_ALICE_MUX_ID=1001
DEMO_ALICE_SECRET_KEY=
DEMO_BOB_MUX_ID=2002
DEMO_BOB_SECRET_KEY=

```

---

## 3. Wire Protocol (93 Bytes) & Canonical Digest Specification

All multi-byte integers use **big-endian** network byte order.

### Binary Layout (`93` bytes total)

| Offset | Length | Field | Type | Description |
| --- | --- | --- | --- | --- |
| `0` | `1` | `version_op` | `uint8` | `0x11` = v1 Internal `mux_id` transfer; `0x12` = v1 Withdraw to `G...` |
| `1` | `8` | `sender_mux_id` | `uint64` | Sender's 64-bit sub-account ID in the vault |
| `9` | `8` | `recipient_mux_id` | `uint64` | Recipient's 64-bit sub-account ID |
| `17` | `4` | `amount_units` | `uint32` | Scaled amount (`1 unit = 10_000` stroops = `$0.001` at 7 decimals; max `$4,294,967.295`) |
| `21` | `2` | `nonce` | `uint16` | Monotonic per-`sender_mux_id` counter (`1..65535`) |
| `23` | `4` | `expiry_ledger` | `uint32` | Maximum Stellar ledger sequence number allowed for execution |
| `27` | `64` | `signature` | `[u8; 64]` | Ed25519 signature over the canonical 32-byte SHA-256 digest below |
| `91` | `2` | `crc16` | `uint16` | `CRC-16/CCITT-FALSE` (poly `0x1021`, init `0xFFFF`) over bytes `0..91` |

### Canonical Signature Digest (Exact Byte-for-Byte Match Across Rust & TypeScript)

To prevent any XDR encoding ambiguity between Rust and TypeScript, compute the signed 32-byte digest from fixed-width raw byte slices:

1. `network_id`: `32 bytes` (`SHA256(network_passphrase)` — in Rust `env.ledger().network_id().to_array()`, in TS `sha256(Buffer.from(networkPassphrase, 'utf8'))`).
2. `contract_hash`: `32 bytes` (raw 32-byte contract ID extracted from the `C...` strkey via `StrKey.decodeContract(contractId)` in TypeScript, and `env.current_contract_address().to_xdr(&env)`'s last 32 bytes—or passing `contract_id_bytes: BytesN<32>` / extracting the 32-byte `ContractId` hash from `ScAddress::Contract` XDR—in Rust. **Verify this exact equality in `test.rs` and `packet.test.ts` using a shared test vector!**).
3. `header`: `27 bytes` (`payload[0..27]`).

$$\text{digest} = \text{SHA256}(\text{network\_id}_{[32]} \parallel \text{contract\_hash}_{[32]} \parallel \text{header}_{[27]})$$

### Transport Encodings

* **Single-SMS Format:** `STL1:` + `base64url_no_pad(93_bytes)` = `5 + 124 = 129 characters` (fits inside one 160-character GSM SMS).
* **Acoustic FSK Framing:**
* **Preamble:** `0xAA, 0x55, 0x5D` (`2-byte` sync pattern + `1-byte` payload length `93`).
* **Modulation:** Binary FSK — bit `0` = `1200 Hz`, bit `1` = `1800 Hz`, baud rate = `150 bps` (~5.1 seconds per packet, resilient to laptop speakers/mics).
* **Validation Gate:** The relayer **must** verify `crc16` immediately after demodulation or SMS decoding and reject corrupted packets locally before calling Stellar RPC.



---

## 4. Soroban v30 Smart Contract (`contracts/chirplet_vault`)

### Protocol 30 (`CAP-0084`) Rules

* Use `soroban-sdk = "30"` and `stellar-cli` v30+.
* Use `soroban_sdk::MuxedAddress` for muxed deposit/address helpers. Because a `MuxedAddress` wraps an underlying `Address` plus `Option<u64>`, extract `mux_id = to.id().unwrap_or(0)` for contract storage keys (`Balance(u64)`, `Nonce(u64)`, `SubAccountKey(u64)`) and use `env.current_contract_address()` when calling `token::Client::new(&env, &token_addr).transfer(...)`.

### Storage Schema (`DataKey`)

* `Admin` (`Instance`): `Address`
* `Token` (`Instance`): `Address`
* `SubAccountKey(u64)` (`Persistent`): `BytesN<32>`
* `Balance(u64)` (`Persistent`): `i128`
* `Nonce(u64)` (`Persistent`): `u32`

### Contract Entrypoints

1. `initialize(env: Env, admin: Address, token: Address)`
2. `register_subaccount(env: Env, mux_id: u64, pubkey: BytesN<32>)`
* Reverts if `mux_id == 0` or `SubAccountKey(mux_id)` already exists. Stores `pubkey` and initializes `Balance(mux_id) = 0`, `Nonce(mux_id) = 0`.


3. `deposit_muxed(env: Env, from: Address, to: MuxedAddress, amount: i128)`
* Calls `from.require_auth()`, validates `amount > 0`, extracts `mux_id = to.id().expect("mux_id required")`, transfers `amount` of `Token` from `from` to `env.current_contract_address()`, and increments `Balance(mux_id)`.


4. `execute_intent(env: Env, relayer: Address, payload: Bytes, signature: BytesN<64>) -> i128`
* Validates `payload.len() == 93` (or `>= 27` header bytes) and verifies `CRC-16/CCITT-FALSE` over `payload[0..91]` matches `payload[91..93]`.
* Unpacks `version_op`, `sender_mux_id`, `recipient_mux_id`, `amount_units`, `nonce`, `expiry_ledger`.
* Asserts `env.ledger().sequence() <= expiry_ledger` and `nonce == current_nonce + 1`.
* Loads `pubkey = SubAccountKey(sender_mux_id)`, builds the 91-byte preimage (`network_id || contract_hash || payload[0..27]`), hashes with `env.crypto().sha256`, and calls `env.crypto().ed25519_verify(&pubkey, &digest, &signature)`.
* Calculates `amount_stroops = (amount_units as i128) * 10_000` and `relayer_fee = 10_000` (0.001 token unit, if `amount_stroops > 10_000`).
* Debits `amount_stroops` from `Balance(sender_mux_id)`, credits `amount_stroops - relayer_fee` to `Balance(recipient_mux_id)`, transfers `relayer_fee` (or credits relayer), updates `Nonce(sender_mux_id) = nonce`, and emits event `("chirplet", "settled")`.


5. `withdraw(env: Env, mux_id: u64, destination: Address, amount: i128, nonce: u32, expiry_ledger: u32, signature: BytesN<64>)`
* Verifies Ed25519 signature over withdrawal intent, checks `nonce` and `expiry_ledger`, debits `Balance(mux_id)`, updates `Nonce(mux_id)`, and transfers `amount` of `Token` from `env.current_contract_address()` to `destination`.


6. Read Views:
* `get_muxed_address(env: Env, mux_id: u64) -> MuxedAddress` (returns `MuxedAddress::new(&env, env.current_contract_address(), mux_id)`)
* `get_balance(env: Env, mux_id: u64) -> i128`
* `get_nonce(env: Env, mux_id: u64) -> u32`
* `get_pubkey(env: Env, mux_id: u64) -> Option<BytesN<32>>`



---

## 5. Automated Testnet Provisioning (`scripts/setup-testnet.ts`)

Write `scripts/setup-testnet.ts` using `@stellar/stellar-sdk` (v17.4.0+) so a single command prepares a working Testnet environment:

1. Generates (or reuses from existing `.env`) three keypairs: `Deployer`, `Relayer`, and demo sub-account owners `Alice` (`mux_id = 1001`) and `Bob` (`mux_id = 2002`).
2. Funds `Deployer` and `Relayer` on Stellar Testnet via `https://friendbot.stellar.org`.
3. Builds and deploys `contracts/chirplet_vault` to Testnet via `stellar contract deploy`.
4. Deploys a lightweight mock SEP-41 token (or Stellar Asset Contract via `stellar contract asset deploy --asset "CHIRP:<DEPLOYER_PUBLIC_KEY>" --network testnet`) so no external token faucet is required.
5. Calls `initialize`, registers `Alice` (`1001`) and `Bob` (`2002`), mints `1000.0` test tokens to `Deployer`, and calls `deposit_muxed` into `Alice`'s `W...` muxed contract address (`MuxedAddress`) for `250.0` tokens.
6. Writes `NEXT_PUBLIC_VAULT_CONTRACT_ID`, `NEXT_PUBLIC_TOKEN_CONTRACT_ID`, `RELAYER_SECRET_KEY`, and demo keys into `.env` (which is gitignored).

---

## 6. Next.js Web App & Single-Command Demo (`apps/web` + `scripts/cli-demo.ts`)

### Next.js App (`apps/web`)

* **Dark-Mode Split-Screen Interface (`src/app/page.tsx`):**
* **Left Pane — "Offline Feature Phone (Airplane Mode)":**
* Displays active `mux_id` (`1001`), derived `W...` muxed deposit address, cached balance, and a **"Register New Offline Sub-Account"** modal/drawer (calls `/api/account/register` when online so judges can onboard a fresh user in 1 click).
* Inputs for recipient `mux_id` (`2002`) and amount.
* **"Play Audio Chirp (FSK)"**: Synthesizes real `1200 Hz / 1800 Hz` FSK tones via Web Audio `OscillatorNode` with a live frequency spectrum visualizer.
* **"Generate Single SMS (`STL1:`)"**: Displays the exact 129-character SMS payload + a **"Send to Simulated SMS Gateway"** button.


* **Right Pane — "Online Acoustic & SMS Relay Bridge":**
* **"Listen via Microphone"**: Captures speaker-to-mic audio via `AnalyserNode` + Goertzel detector in real time.
* **"Direct Audio Loopback" toggle**: Passes the synthesized PCM `Float32Array` buffer directly into the demodulator so judges can verify acoustic encoding/decoding silently or in noisy rooms.
* **Packet Inspector & Live Ledger Feed**: Displays decoded header fields, `CRC-16` pass/fail badge, Ed25519 signature status, updated `mux_id` balances, and clickable `https://stellar.expert/explorer/testnet/tx/<hash>` links.





### Single-Command Demo (`npm run demo` -> `scripts/cli-demo.ts`)

1. Reads `.env` (auto-running `setup-testnet.ts` if contract IDs are missing).
2. Queries live on-chain balances for Alice (`1001`) and Bob (`2002`) on Stellar Testnet.
3. Signs an offline payment intent (`12.50` tokens from `1001` to `2002`), encodes it to both:
* A `STL1:...` 129-character SMS string, and
* A synthetic 44.1 kHz PCM FSK audio waveform (`Float32Array`).


4. Demodulates the PCM audio waveform back into 93 bytes, verifies `CRC-16/CCITT-FALSE`, submits `execute_intent` to Stellar Testnet using `Relayer`, and prints the confirmed **Stellar Expert Testnet URL** and post-settlement balances before exiting `0`.

---

## 7. README & Final Verification Checklist

Before concluding work, verify all items below:

1. `README.md` contains:
* Clear explanation of **Chirplet**, who it is for, and how `W...` muxed contract addresses (`CAP-0084`) enable zero-deployment sub-accounts.
* Deployed **Stellar Testnet Contract IDs** (`Vault` and `Token`) and at least two **verified Testnet Transaction Hashes**.
* **Honest Architecture Disclosure ("Live On-Chain vs. Locally Simulated"):** Explicitly state that Soroban v30 contract state, `W...` muxed accounting, Ed25519 signature checks, CRC-16 framing, and FSK audio synthesis/demodulation execute live, while cellular voice-call audio channels and carrier SMS/USSD gateways are locally simulated in the web/CLI app.
* Exact **"How to Run"** commands (`npm install`, `npm run deploy:testnet`, `npm run demo`, `npm run dev`).


2. Run `npm test` (`cargo test` + `packages/protocol` tests), `npm run build`, and `npm run demo` from the root directory and confirm all pass with exit code `0`.
3. Confirm `.env` is excluded from Git and `.env.example` contains no real private keys.
