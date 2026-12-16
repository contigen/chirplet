# Chirplet (`STL1`) — Acoustic & Single-SMS Offline Payments on Stellar

**Chirplet** is a non-custodial offline payment protocol and reference web/CLI application built for **Stellar Protocol 30 (`Bell`)** and **CAP-0084 Muxed Contract Addresses (`W...`)**.

An internet-disconnected sender ("Offline Phone") signs a compact **93-byte binary payment intent** with an Ed25519 key bound to a 64-bit `mux_id` sub-account inside a single deployed Soroban v30 Vault Contract, and transmits it via either:
- **FSK Acoustic Tones** (`1200 Hz` / `1800 Hz`, `150 bps`, ~5.28s speaker-to-mic chirp), or
- **Single GSM SMS** (`STL1:<base64url>`, exactly **129 characters** — fits in one 160-character SMS).

An internet-connected **Relay Bridge** demodulates the audio or receives the SMS string, enforces a local **`CRC-16/CCITT-FALSE`** integrity gate before spending gas, and submits `execute_intent` to Stellar Testnet.

---

## Who It Is For & Why CAP-0084 (`W...`) Matters

- **Target Users:** People in low-connectivity regions, rural commerce, disaster/blackout fallback rails, and feature-phone users who need non-custodial Stellar payments without trusting a telco or custodial mobile-money operator.
- **Zero-Deployment Sub-Accounts with `W...`:** Instead of deploying a separate smart contract per user, Chirplet deploys **one** `ChirpletVault` contract. Every user gets a deterministic **CAP-0084 Muxed Contract Address (`W...`)** encoding `(vault_contract_id, mux_id)` — allowing standard wallets and contracts to deposit funds directly into any user's `mux_id` while authorization remains strictly non-custodial via each user's Ed25519 key.

---

## Deployed Stellar Testnet Artifacts

| Artifact | Value / Explorer Link |
| --- | --- |
| **Vault Contract (`chirplet_vault`)** | [`CDEXQLL4KTTLDGLSDA5FB2O6TVCDNP7M5S5MHG3MMD6BVRHKMKMCLGOI`](https://lab.stellar.org/r/testnet/contract/CDEXQLL4KTTLDGLSDA5FB2O6TVCDNP7M5S5MHG3MMD6BVRHKMKMCLGOI) |
| **Token Contract (`CHIRP` SAC)** | [`CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW`](https://lab.stellar.org/r/testnet/contract/CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW) |
| **Alice `W...` Muxed Address (`mux_id=1001`)** | `WDEXQLL4KTTLDGLSDA5FB2O6TVCDNP7M5S5MHG3MMD6BVRHKMKMCKAAAAAAAAAAD5E7A4` |
| **Bob `W...` Muxed Address (`mux_id=2002`)** | `WDEXQLL4KTTLDGLSDA5FB2O6TVCDNP7M5S5MHG3MMD6BVRHKMKMCKAAAAAAAAAAH2LBEK` |
| **Verified Tx #1 — `deposit_muxed` (250.0 CHIRP -> `W...`)** | [`92926f2b715d0db5ad314f55a456f457a3c02bf6f58df8213a172fdafc17f359`](https://stellar.expert/explorer/testnet/tx/92926f2b715d0db5ad314f55a456f457a3c02bf6f58df8213a172fdafc17f359) |
| **Verified Tx #2 — `execute_intent` (12.50 CHIRP via FSK)** | [`f8fa3aa539d2d000e955398ba7759cf571e2d1bde92781cad85a8650ae3e3205`](https://stellar.expert/explorer/testnet/tx/f8fa3aa539d2d000e955398ba7759cf571e2d1bde92781cad85a8650ae3e3205) |
| **Verified Tx #3 — `initialize`** | [`266b28b38fb680e800d3dad98e7ca29596ed0dd513ea0aa3148f6a0b04601dd5`](https://stellar.expert/explorer/testnet/tx/266b28b38fb680e800d3dad98e7ca29596ed0dd513ea0aa3148f6a0b04601dd5) |

---

## Honest Architecture Disclosure: Live On-Chain vs. Locally Simulated

| Layer | Status | Details |
| --- | --- | --- |
| **Soroban v30 Vault & `W...` Muxed Accounting** | **Live On-Chain** | Deployed on Stellar Testnet; stores `SubAccountKey`, `Balance`, and `Nonce` per `mux_id` and accepts CAP-0084 `MuxedAddress` deposits. |
| **Ed25519 Signature & Canonical Digest Verification** | **Live On-Chain** | Domain-separated `SHA256(network_id[32] \|\| contract_hash[32] \|\| header[27])` verified by `env.crypto().ed25519_verify` in Soroban. |
| **93-Byte Binary Codec & `CRC-16/CCITT-FALSE` Gate** | **Live** | Shared deterministic codec across Rust (`codec.rs`) and TypeScript (`@chirplet/protocol`), rejecting corrupted packets before RPC submission. |
| **Acoustic FSK Synthesis & Goertzel Demodulation** | **Live** | Real 44.1 kHz continuous-phase `1200 Hz / 1800 Hz` (`150 bps`) Web Audio playback, live microphone Goertzel capture, and deterministic PCM loopback mode. |
| **Cellular GSM SMS / USSD Carrier Gateway** | **Locally Simulated** | The "Send to Simulated SMS Gateway" button posts the real 129-char `STL1:` string directly to `/api/relay/sms` instead of traversing a live telecom SMSC. |
| **Cellular PSTN Voice-Call Audio Channel** | **Locally Simulated** | Acoustic FSK runs over local speaker-to-microphone air-gap or deterministic PCM loopback rather than a live cellular voice call. |

---

## How to Run

### Prerequisites
- Node.js 20+ and npm 10+
- Rust toolchain with `wasm32v1-none` target (`rustup target add wasm32v1-none`)
- Stellar CLI v30+ (`stellar --version`)

### Commands

```bash
# 1. Install workspace dependencies
npm install

# 2. Run all automated unit tests (Soroban Rust contract + TypeScript protocol & FSK modem)
npm test

# 3. Provision Stellar Testnet (Friendbot funding, deploy vault + CHIRP SAC, register Alice/Bob, deposit 250 CHIRP, write .env)
npm run deploy:testnet

# 4. Run single-command end-to-end Testnet verification (offline sign -> FSK modulate/demodulate -> live execute_intent)
npm run demo

# 5. Start the split-screen Next.js Web UI & API Relay
npm run dev
```

Open `http://localhost:3000` to use the **Offline Feature Phone** (left) and **Online Acoustic & SMS Relay Bridge** (right), including live microphone capture, Direct Audio Loopback toggle, 1-click new sub-account registration, and the live 93-byte Packet Inspector.

---

## Repository Structure

```text
chirplet/
├── AGENTS.md                        # Complete technical handoff specification
├── .kiro/specs/chirplet-core/       # Kiro spec-driven development docs (requirements, design, tasks)
├── contracts/chirplet_vault/        # Soroban v30 Rust smart contract (CAP-0084 MuxedAddress)
├── packages/protocol/               # Shared TS 93-byte codec, CRC-16, STL1 SMS & PCM FSK modem
├── apps/web/                        # Next.js App Router dark-mode split-screen UI & API Relay
└── scripts/                         # Automated Testnet provisioning & single-command CLI demo
```
