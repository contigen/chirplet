# Chirplet (`STL1`): Acoustic & Single-SMS Offline Payments on Stellar

> Live demo: [chirplet.vercel.app](https://chirplet.vercel.app) · [Judge Studio](https://chirplet.vercel.app/studio) · [Offline Phone PWA](https://chirplet.vercel.app/phone) · [Merchant Relay](https://chirplet.vercel.app/relay) · [Claim Audio Note](https://chirplet.vercel.app/claim)

Chirplet is a non-custodial offline payment protocol and web/CLI app built on Stellar Protocol 30 (`Bell`) and CAP-0084 muxed contract addresses (`W...`).

A sender with no internet opens the cached `/phone` PWA, signs a 93-byte binary payment intent with an Ed25519 key mapped to a 64-bit `mux_id` inside one deployed Soroban v30 vault contract, wraps it in Reed-Solomon `RS(109, 93)` error correction (healing up to 8 corrupted bytes), and sends it over one of three channels:

- Acoustic FSK audio: `1200 Hz` / `1800 Hz` at `150 bps`, preamble `0xAA 0x55 0x6D` for 109-byte RS-FEC or `0xAA 0x55 0x5D` for 93-byte raw.
- Shareable `.WAV` audio cash note: saved offline and redeemed later on `/claim` or `/relay`.
- Single GSM SMS: `STL1:<base64url>` (151 characters with RS-FEC or 129 characters raw, both fitting in one 160-character SMS).

An online relay terminal captures the audio or SMS, repairs up to 8 byte errors with `RS(109, 93)`, runs a local `CRC-16/CCITT-FALSE` check before spending gas, settles single payments (`execute_intent`) or queued merchant outboxes atomically (`execute_batch`) on Stellar Testnet, and plays a 1-second 14-byte acoustic ACK (`0xAA 0x55 0x0E`) containing the confirmed transaction hash back to the offline phone.

## Who it is for

Chirplet targets daily market commerce in emerging markets (Lagos, Nairobi, Manila, rural towns) where mobile data drops mid-checkout and the only offline alternative today is custodial mobile money (M-Pesa or telco USSD) charging 2 to 5% with account-freeze risk.

- Shopper (Amara): opens the cached `/phone` PWA in Airplane Mode, holds her own Ed25519 key tied to a CAP-0084 `W...` sub-account, and pays by speaker chirp or one SMS without telco custody.
- Merchant and relayer (Kofi): receives the chirp through open-air market noise, settles on Soroban v30, earns `+0.001 CHIRP` on-chain per settled payment, and chirps a 1-second receipt back so Amara sees `Settled on Stellar` while still offline.
- Power cut or tower outage: Kofi queues offline chirps in the Outbox and settles all of them atomically in one `execute_batch` transaction when 4G returns.
- Zero per-user contract deploys: one `ChirpletVault` contract serves unlimited shoppers via deterministic `W...` muxed addresses, fundable from an external Freighter/Varial wallet (`@stellar/varial-sdk`) or the 1-click Testnet top-up.

## Core capabilities

1. Reed-Solomon `RS(109, 93)` over GF(2⁸) (`0x11D`): zero-dependency TypeScript codec (`NSYM = 16`, heals up to 8 arbitrary byte errors) with auto-detection between 93-byte raw and 109-byte RS-FEC frames, plus a 1-click "Corrupt 4 bytes & self-heal" live Testnet proof in `/studio`.
2. Two-way 14-byte acoustic ACK: after `execute_intent` confirms on Testnet, `/relay` waits 400 ms (echo guard) and emits `0xAC | status | nonce | tx_hash_prefix[8] | crc16` over `0xAA 0x55 0x0E`. `/phone` listens for 12 seconds and flips the outbox item from `Sent (offline)` to `Settled on Stellar (tx: ...)` without internet.
3. Atomic `execute_batch` and installable Airplane-Mode PWA: multiple sequential-nonce offline payments settle in one Soroban transaction via `POST /api/relay/batch`. The PWA ships `manifest.json` (with PNG icons and desktop/mobile install screenshots) and `/sw.js` (network-first for `/api/*` and HTML navigations with offline cache fallback, bypassing Next.js RSC payloads, and cache-first for immutable `/_next/static/*` bundles) so `/phone` boots, signs, and chirps after a hard refresh in Airplane Mode.
4. Deterministic 100-packet modem benchmark (`npm run bench:modem`): tests raw CRC-16 vs. `RS(109, 93)` across 5 degraded acoustic channel profiles.

## Deployed Stellar Testnet artifacts

| Artifact | Value / Explorer Link |
| --- | --- |
| Vault Contract (`chirplet_vault` v2 with `execute_batch`) | [`CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C`](https://lab.stellar.org/r/testnet/contract/CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C) |
| Token Contract (`CHIRP` SAC) | [`CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW`](https://lab.stellar.org/r/testnet/contract/CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW) |
| Alice `W...` Muxed Address (`mux_id=1001`) | `WCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS6AAAAAAAAAAD5HCSA` |
| Bob `W...` Muxed Address (`mux_id=2002`) | `WCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS6AAAAAAAAAAH2I4WW` |
| Tx #1: `deposit_muxed` (`250.0 CHIRP -> W...`) | [`21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750`](https://stellar.expert/explorer/testnet/tx/21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750) |
| Tx #2: `execute_intent` (RS-FEC 4B self-heal, `12.50 CHIRP`) | [`5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222`](https://stellar.expert/explorer/testnet/tx/5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222) |
| Tx #3: `execute_batch` (atomic 2-payment batch, `6.00 CHIRP`) | [`8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf`](https://stellar.expert/explorer/testnet/tx/8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf) |
| Tx #4: `initialize` | [`e61c5fe781fdf05ff8f17c688b114aa4efbbd06fc328d4beef076ec43ea128d0`](https://stellar.expert/explorer/testnet/tx/e61c5fe781fdf05ff8f17c688b114aa4efbbd06fc328d4beef076ec43ea128d0) |

## Modem benchmark (`npm run bench:modem`)

100 synthetic 44.1 kHz FSK packets (20 per channel profile) comparing raw CRC-16 (93B) against `RS(109, 93)` (109B):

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

## Live on-chain vs. locally simulated

| Layer | Status | Details |
| --- | --- | --- |
| Soroban v30 Vault & `W...` accounting | Live on-chain | Deployed on Stellar Testnet. Stores `SubAccountKey`, `Balance`, and `Nonce` per `mux_id`, supports `deposit_muxed`, `execute_intent`, `execute_batch`, and `withdraw`. |
| Ed25519 signature & canonical digest | Live on-chain | Domain-separated `SHA256(network_id[32] \|\| contract_hash[32] \|\| header[27])` verified by `env.crypto().ed25519_verify` in Soroban. |
| 93B/109B codec, `RS(109,93)` & `CRC-16` | Live | Shared deterministic codec across Rust (`codec.rs`) and TypeScript (`@chirplet/protocol`). Heals up to 8 byte errors and rejects uncorrectable frames locally before RPC. |
| Acoustic FSK modem & 14B acoustic ACK | Live | 44.1 kHz continuous-phase `1200/1800 Hz` (`150 bps`) Web Audio playback, bandpass-filtered mic Goertzel + PLL demodulation, `.WAV` export/import, and silent PCM loopback. |
| Airplane-Mode PWA (`/phone`) | Live | Service Worker (`/sw.js`) caches the app shell and static assets so `/phone` loads, signs, and chirps offline. |
| External wallet deposits (`@stellar/varial-sdk`) | Live on-chain | Connects Freighter/Varial on Testnet, adds a `CHIRP` trustline if missing, and signs real `deposit_muxed` calls into `W...` addresses. |
| SMS webhook (`/api/relay/sms`) | Live (TwiML-ready), carrier SMSC simulated | Accepts JSON `{ sms }` and `application/x-www-form-urlencoded` (`Body=` / `text=`) payloads for Twilio and Africa's Talking and returns TwiML XML. The UI "Relay via simulated SMS" button posts directly to this endpoint without a paid SMSC number. |
| Cellular PSTN voice call | Locally simulated | Acoustic FSK runs over local speaker-to-mic air-gap, `.WAV` files, or PCM loopback rather than a live cellular voice trunk. |

## How to run

### Prerequisites
- Node.js 20+ and npm 10+
- Rust toolchain with `wasm32v1-none` target (`rustup target add wasm32v1-none`)
- Stellar CLI v30+ (`stellar --version`)

### Environment variables (no secrets required to start)

See [`.env.example`](./.env.example). Running `npm run deploy:testnet` (or running `npm run demo` on a fresh clone) generates fresh Testnet keypairs, funds them via Friendbot, deploys the vault and `CHIRP` SAC, and writes `.env` locally (gitignored).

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

# 2. Run all unit tests (10 Rust contract tests + 14 TypeScript protocol/RS/ACK/FSK tests)
npm test

# 3. Run the 100-packet deterministic acoustic modem benchmark
npm run bench:modem

# 4. Provision Stellar Testnet (Friendbot, deploy vault + CHIRP SAC, register Alice/Bob, deposit 250 CHIRP, write .env)
npm run deploy:testnet

# 5. Run single-command end-to-end Testnet demo (RS-FEC 4B self-heal -> execute_intent -> 14B ACK -> atomic execute_batch)
npm run demo

# 6. Build protocol and Next.js production bundle
npm run build

# 7. Start the Next.js web app and API relay
npm run dev
```

Open `http://localhost:3000` for the Overview landing page, `/studio` for the split-screen Judge Studio, `/phone` for the Airplane-Mode PWA, `/relay` for the Merchant Relay terminal, and `/claim` to redeem shared `.WAV` audio cash notes or `STL1:` links.

## Repository structure

```text
chirplet/
├── AGENTS.md                        # V1 specification and runbook
├── AGENTS_UPGRADE.md                # V2 specification (RS-FEC, Acoustic ACK, execute_batch, PWA, benchmark)
├── contracts/chirplet_vault/        # Soroban v30 Rust vault contract (CAP-0084 MuxedAddress, execute_batch)
├── packages/protocol/               # Shared TS 93B codec, RS(109,93) FEC, 14B ACK, CRC-16, STL1 SMS & FSK modem
├── apps/web/                        # Next.js App Router Glaze UI, installable PWA & API Relay
└── scripts/                         # Testnet provisioning, V2 CLI demo, and 100-packet modem benchmark
```
