# Chirplet (`STL1`) — Acoustic & Single-SMS Offline Payments on Stellar

> **Live Demo:** [https://chirplet.vercel.app](https://chirplet.vercel.app) · [Judge Studio](/studio) (`https://chirplet.vercel.app/studio`) · [Offline Phone PWA](https://chirplet.vercel.app/phone) · [Merchant Relay](https://chirplet.vercel.app/relay) · [Claim Audio Note](https://chirplet.vercel.app/claim)

**Chirplet** is a non-custodial offline payment protocol and reference web/CLI application built for **Stellar Protocol 30 (`Bell`)** and **CAP-0084 Muxed Contract Addresses (`W...`)**.

An internet-disconnected sender (**Offline Phone** PWA) signs a compact **93-byte binary payment intent** with an Ed25519 key bound to a 64-bit `mux_id` sub-account inside a single deployed Soroban v30 Vault Contract, wraps it with **Reed-Solomon `RS(109, 93)` forward error correction** (healing up to 8 arbitrary byte errors), and transmits it via either:
- **FSK Acoustic Tones** (`1200 Hz` / `1800 Hz`, `150 bps`, preamble `0xAA 0x55 0x6D` for 109B RS-FEC or `0xAA 0x55 0x5D` for legacy 93B raw),
- **Shareable `.WAV` Audio Cash Note** (drop onto `/claim` or `/relay` to redeem asynchronously), or
- **Single GSM SMS** (`STL1:<base64url>` — **151 characters** with RS-FEC or **129 characters** raw, both fitting inside one 160-character SMS).

An internet-connected **Relay Terminal** demodulates the audio or receives the SMS string, heals channel noise via `RS(109, 93)`, enforces a local **`CRC-16/CCITT-FALSE`** integrity gate before spending gas, settles single intents (`execute_intent`) or queued merchant outboxes atomically (`execute_batch`) on Stellar Testnet, and emits a **1-second 14-byte Two-Way Acoustic ACK (`0xAA 0x55 0x0E`)** carrying the confirmed Stellar transaction hash back to the offline phone.

---

## V2 Capabilities

1. **Reed-Solomon FEC (`RS(109, 93)`) over GF(2⁸) (`0x11D`):** Zero-dependency TypeScript encoder/decoder (`NSYM = 16`, up to `8` arbitrary byte errors corrected) with backward-compatible framing (`0x5D` vs `0x6D` in FSK, `129` vs `151` chars in `STL1:` SMS) and a 1-click **"Corrupt 4 bytes & self-heal"** proof in the UI.
2. **Two-Way Acoustic ACK (Closed-Loop Offline Settlement):** After `execute_intent` confirms on Stellar Testnet, `/relay` waits `400 ms` (echo guard) and chirps a 14-byte ACK frame (`0xAC | status | nonce | tx_hash_prefix[8] | crc16`) over `0xAA 0x55 0x0E`. `/phone` automatically listens for 12 seconds and flips the outbox receipt from `Sent (offline)` to **`Settled on Stellar (tx: ...)`** without ever going online.
3. **Atomic `execute_batch` on Soroban + True Airplane-Mode PWA:** Multiple sequential-nonce offline payments settle atomically in **1 Soroban transaction** via `POST /api/relay/batch` (`execute_batch`), emitting `("chirplet", "batch_settled")`. `/phone` ships with `manifest.json` + `/sw.js` (network-first for `/api/*`, cache-first/SWR for app shell & static assets) so it loads, signs, and chirps after a hard refresh in Airplane Mode.
4. **Deterministic Modem Stress-Test Benchmark (`npm run bench:modem`):** 100 synthetic FSK packets across 5 degraded acoustic channel profiles comparing Raw CRC-16 vs. `RS(109, 93)` recovery.

---

## Who It Is For & Why CAP-0084 (`W...`) Matters

- **Core User Story (Last-Mile Emerging-Market Commerce):** Built for everyday shoppers (**Amara**, zero/spotty mobile data) and neighborhood market kiosks (**Kofi**, corner merchant & permissionless 4G relayer) across Lagos, Nairobi, Manila, and rural towns—where today's only offline rail is custodial mobile money (M-Pesa / USSD telcos) with 2–5% fees and account-freeze risk.
- **Permissionless Relayer Flywheel:** Every settled intent pays **`+0.001 CHIRP`** directly to the submitting relayer on-chain (displayed live in `/relay`), turning any kiosk with 4G into an economically self-sustaining local settlement node.
- **Zero-Deployment Sub-Accounts with `W...`:** Instead of deploying a separate smart contract per shopper, Chirplet deploys **one** `ChirpletVault` contract. Every user gets a deterministic **CAP-0084 Muxed Contract Address (`W...`)** encoding `(vault_contract_id, mux_id)`—fundable directly via external **Freighter** wallets or the 1-click Testnet top-up while authorization remains strictly non-custodial via each user's on-device Ed25519 key.

---

## Deployed Stellar Testnet Artifacts (V2)

| Artifact | Value / Explorer Link |
| --- | --- |
| **Vault Contract (`chirplet_vault` v2 with `execute_batch`)** | [`CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C`](https://lab.stellar.org/r/testnet/contract/CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C) |
| **Token Contract (`CHIRP` SAC)** | [`CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW`](https://lab.stellar.org/r/testnet/contract/CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW) |
| **Alice `W...` Muxed Address (`mux_id=1001`)** | `WCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS6AAAAAAAAAAD5HCSA` |
| **Bob `W...` Muxed Address (`mux_id=2002`)** | `WCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS6AAAAAAAAAAH2I4WW` |
| **Verified Tx #1 — `deposit_muxed` (`250.0 CHIRP -> W...`)** | [`21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750`](https://stellar.expert/explorer/testnet/tx/21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750) |
| **Verified Tx #2 — `execute_intent` (RS-FEC 4B self-heal, `12.50 CHIRP`)** | [`5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222`](https://stellar.expert/explorer/testnet/tx/5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222) |
| **Verified Tx #3 — `execute_batch` (Atomic 2-payment batch, `6.00 CHIRP`)** | [`8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf`](https://stellar.expert/explorer/testnet/tx/8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf) |
| **Verified Tx #4 — `initialize`** | [`e61c5fe781fdf05ff8f17c688b114aa4efbbd06fc328d4beef076ec43ea128d0`](https://stellar.expert/explorer/testnet/tx/e61c5fe781fdf05ff8f17c688b114aa4efbbd06fc328d4beef076ec43ea128d0) |

---

## Deterministic Acoustic Modem Benchmark (`npm run bench:modem`)

100 synthetic 44.1 kHz FSK packets (20 per degraded channel profile), comparing Raw CRC-16 (`93B`) vs. Reed-Solomon `RS(109, 93)` FEC (`109B`):

```text
+-------------------------------------------+----------------+------------------+----------------+
| Channel Profile (20 packets each)         | Raw CRC-16     | RS-FEC(109,93)   | Avg Healed     |
+-------------------------------------------+----------------+------------------+----------------+
| 1. Clean loopback                         | 20/20 (100%)   | 20/20 (100%)     | 0.00 B/pkt     |
| 2. Moderate room noise (15 dB AWGN)       | 20/20 (100%)   | 20/20 (100%)     | 0.00 B/pkt     |
| 3. Harsh street noise (8 dB AWGN)         | 20/20 (100%)   | 20/20 (100%)     | 0.00 B/pkt     |
| 4. Speaker tilt (+/-18 dB rolloff)        | 20/20 (100%)   | 20/20 (100%)     | 0.00 B/pkt     |
| 5. Clock drift (+/-0.5%) + 4 burst errors | 0/20 (0%)      | 20/20 (100%)     | 4.00 B/pkt     |
+-------------------------------------------+----------------+------------------+----------------+
| TOTAL (100 packets)                       | 80/100 (80%)   | 100/100 (100%)   | Target >= 95%  |
+-------------------------------------------+----------------+------------------+----------------+
```

---

## Honest Architecture Disclosure: Live On-Chain vs. Locally Simulated

| Layer | Status | Details |
| --- | --- | --- |
| **Soroban v30 Vault & `W...` Muxed Accounting** | **Live On-Chain** | Deployed on Stellar Testnet; stores `SubAccountKey`, `Balance`, and `Nonce` per `mux_id`, supports CAP-0084 `MuxedAddress` deposits, `execute_intent`, `execute_batch`, and `withdraw`. |
| **Ed25519 Signature & Canonical Digest Verification** | **Live On-Chain** | Domain-separated `SHA256(network_id[32] \|\| contract_hash[32] \|\| header[27])` verified by `env.crypto().ed25519_verify` in Soroban. |
| **93B/109B Codec, `RS(109,93)` FEC & `CRC-16` Gate** | **Live** | Shared deterministic codec across Rust (`codec.rs`) and TypeScript (`@chirplet/protocol`), healing up to 8 byte errors and rejecting uncorrectable packets locally before RPC. |
| **Acoustic FSK Modem & Two-Way 14B Acoustic ACK** | **Live** | Real 44.1 kHz continuous-phase `1200/1800 Hz` (`150 bps`) Web Audio playback, bandpass-filtered microphone Goertzel + PLL demodulation, `.WAV` export/import, and deterministic PCM loopback mode. |
| **Airplane-Mode PWA (`/phone`)** | **Live** | Real Service Worker (`/sw.js`) caching the app shell and static assets so `/phone` boots, signs, and chirps with the network disabled. |
| **Twilio / Africa's Talking SMS Webhook (`/api/relay/sms`)** | **Live (TwiML-Ready)** | Accepts both JSON `{ sms }` and `application/x-www-form-urlencoded` (`Body=` / `text=`) payloads (129-char raw or 151-char RS-FEC) and returns valid TwiML `<Response><Message>...</Message></Response>` XML; connecting a paid carrier SMSC number is optional and simulated in the local UI. |
| **Cellular PSTN Voice-Call Audio Channel** | **Locally Simulated** | Acoustic FSK runs over local speaker-to-microphone air-gap, `.WAV` files, or deterministic PCM loopback rather than a live cellular PSTN voice call. |

---

## How to Run

### Prerequisites
- Node.js 20+ and npm 10+
- Rust toolchain with `wasm32v1-none` target (`rustup target add wasm32v1-none`)
- Stellar CLI v30+ (`stellar --version`)

### Environment Variables (No Secrets Required to Start)

See [`.env.example`](./.env.example) for the full template. Running `npm run deploy:testnet` (or running `npm run demo` on a fresh clone) automatically generates fresh Testnet keypairs, funds them via Friendbot, deploys the vault and `CHIRP` SAC, and writes `.env` locally (gitignored):

| Variable | Description |
| --- | --- |
| `NEXT_PUBLIC_STELLAR_NETWORK` | `TESTNET` |
| `NEXT_PUBLIC_STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` |
| `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` |
| `NEXT_PUBLIC_VAULT_CONTRACT_ID` | Deployed `chirplet_vault` Soroban v30 Contract ID (`C...`) |
| `NEXT_PUBLIC_TOKEN_CONTRACT_ID` | Deployed `CHIRP` SEP-41 Stellar Asset Contract ID (`C...`) |
| `RELAYER_SECRET_KEY` | Funded Testnet Relayer secret key (server-side only, never exposed to client) |
| `DEMO_ALICE_MUX_ID` / `DEMO_ALICE_SECRET_KEY` | Demo shopper sub-account (`1001`) for Testnet studio/CLI |
| `DEMO_BOB_MUX_ID` / `DEMO_BOB_SECRET_KEY` | Demo merchant sub-account (`2002`) for Testnet studio/CLI |

### Commands

```bash
# 1. Install workspace dependencies
npm install

# 2. Run all automated unit tests (Soroban Rust contract + TypeScript protocol, RS-FEC, ACK & FSK modem)
npm test

# 3. Run the 100-packet deterministic acoustic modem stress-test benchmark
npm run bench:modem

# 4. Provision Stellar Testnet (Friendbot funding, deploy vault + CHIRP SAC, register Alice/Bob, deposit 250 CHIRP, write .env)
npm run deploy:testnet

# 5. Run single-command end-to-end Testnet verification (RS-FEC 4B self-heal -> execute_intent -> 14B ACK -> atomic execute_batch)
npm run demo

# 6. Build protocol & Next.js production bundle
npm run build

# 7. Start the Next.js Web UI & API Relay
npm run dev
```

Open `http://localhost:3000` for the **Overview & Story Landing Page**, `/studio` for the split-screen **Interactive Judge Studio**, `/phone` for the **Airplane-Mode Offline Phone PWA** (with optional Freighter wallet deposit/withdraw), `/relay` for the **Merchant Relay Terminal** (with live Relayer Earnings & TwiML webhook), and `/claim` to redeem shared **`.WAV` Audio Cash Notes** or `STL1:` links.

---

## Repository Structure

```text
chirplet/
├── AGENTS.md                        # V1 technical specification & runbook
├── AGENTS_UPGRADE.md                # V2 upgrade specification (RS-FEC, Acoustic ACK, execute_batch, PWA, benchmark)
├── contracts/chirplet_vault/        # Soroban v30 Rust smart contract (CAP-0084 MuxedAddress, execute_batch)
├── packages/protocol/               # Shared TS 93B codec, RS(109,93) FEC, 14B ACK, CRC-16, STL1 SMS & FSK modem
├── apps/web/                        # Next.js App Router Glaze UI, PWA (/manifest.json, /sw.js) & API Relay
└── scripts/                         # Testnet provisioning, V2 CLI demo, and 100-packet modem stress benchmark
```
