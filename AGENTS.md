# Chirplet (`STL1`) — Technical Specification & Agent Runbook (V2.5)

## 1. Mission, Scope & Hackathon Alignment

- **Hackathon:** Stellar Hacks: Full Orbit (DoraHacks).
- **Product Name:** **Chirplet** (wire prefix `STL1`).
- **Live Deployment:** [https://chirplet.vercel.app](https://chirplet.vercel.app) (`/`, `/studio`, `/phone`, `/relay`, `/claim`).
- **Target User Story:** Daily last-mile emerging-market commerce (shoppers like **Amara** with zero/spotty mobile data paying corner kiosk merchants like **Kofi** who act as permissionless 4G relayers earning `+0.001 CHIRP` per settled payment—replacing custodial 2–5% mobile money/USSD rails with non-custodial Stellar Protocol 30 settlement).
- **Core Product Loop:**
  1. An internet-disconnected sender (**Offline Phone PWA** at `/phone`) holds an Ed25519 keypair mapped to a 64-bit `mux_id` inside a single deployed **Protocol 30 Soroban Vault Contract** utilizing **CAP-0084 Muxed Contract Addresses (`W...` strkeys)**.
  2. Offline, the sender signs a compact **93-byte binary payment intent**, wraps it in **Reed-Solomon `RS(109, 93)`** error correction (16 parity bytes, healing up to 8 arbitrary byte errors), and transmits it via:
     - **Acoustic FSK Tones** (`1200 Hz` / `1800 Hz`, `150 bps`, preamble `0xAA 0x55 0x6D` for 109B RS-FEC or `0xAA 0x55 0x5D` for 93B raw),
     - **Single GSM SMS** (`STL1:<base64url>`, `151` chars RS-FEC or `129` chars raw—both fit in one 160-character SMS, compatible with Twilio / Africa's Talking TwiML webhooks), or
     - **Shareable `.WAV` Audio Cash Note** (16-bit mono PCM `.WAV` redeemable asynchronously at `/claim` or `/relay`).
  3. An online **Merchant Relay** (`/relay` or `/studio`) captures the audio or SMS, heals up to 8 corrupted bytes via `RS(109, 93)`, verifies `CRC-16/CCITT-FALSE` locally before spending gas, and submits `execute_intent` (or atomic `execute_batch` for queued power-outage payments) to Stellar Testnet.
  4. The Soroban contract verifies the domain-separated Ed25519 signature on-chain, updates internal `mux_id` balances and nonces, pays `0.001 CHIRP` (`10_000` stroops) to the relayer, and emits `("chirplet", "settled")` or `("chirplet", "batch_settled")`.
  5. After a `400 ms` echo guard, `/relay` emits a **1-second 14-byte Two-Way Acoustic ACK (`0xAA 0x55 0x0E`)** carrying the confirmed Stellar transaction hash prefix back to `/phone`, flipping the offline outbox entry to **`Settled on Stellar`** while the phone stays in Airplane Mode.

---

## 2. Monorepo Layout & Root Configuration

```text
chirplet/
├── LICENSE                          # MIT License
├── README.md                        # Overview, architecture, wire spec, Testnet IDs/txs, benchmark, How to Run
├── AGENTS.md                        # This technical specification & runbook
├── AGENTS_UPGRADE.md                # V2 upgrade specification
├── package.json                     # Root npm workspaces & unified scripts
├── .env.example                     # Non-secret environment variable template
├── .gitignore                       # Ignores .env, node_modules, .next, target, dist
├── contracts/
│   └── chirplet_vault/
│       ├── Cargo.toml               # soroban-sdk = "30"
│       └── src/
│           ├── lib.rs               # Vault contract: CAP-0084 MuxedAddress, execute_intent, execute_batch, withdraw
│           ├── codec.rs             # 27B header unpacker, canonical SHA-256 digest, no_std W... strkey encoder
│           └── test.rs              # 10 unit tests (muxed deposits, intents, replay, expiry, bad sig, withdraw, batch)
├── packages/
│   └── protocol/                    # Shared TypeScript binary codec, RS(109,93), 14B ACK, CRC-16 & PCM FSK modem
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── packet.ts            # 93B/109B pack/unpack/inspect, CRC-16/CCITT-FALSE, STL1 SMS, canonical digest
│           ├── rs.ts                # Zero-dep Reed-Solomon RS(109,93) over GF(2^8) (0x11D, NSYM=16, t=8)
│           ├── ack.ts               # 14-byte Two-Way Acoustic ACK pack/unpack/inspect
│           ├── fsk.ts               # Pure TS PCM FSK modulator, hardened Goertzel+PLL demodulator & WAV codec
│           ├── index.ts
│           └── *.test.ts            # 14 automated unit tests (packet, rs, ack, fsk)
├── apps/
│   └── web/                         # Next.js 15 App Router + TypeScript + Glaze design system (Host Grotesk) + PWA
│       ├── package.json
│       ├── next.config.ts           # Zero-dep .env reader (no dotenv runtime dependency)
│       ├── glaze.eslint.config.mjs  # Strict Glaze design system linter (must stay at 0 errors/warnings)
│       ├── public/
│       │   ├── manifest.json        # Installable PWA manifest ("Chirplet") with icons, shortcuts & 4 screenshots
│       │   ├── sw.js                # Offline SW (network-first HTML/API, bypasses RSC, caches static + /phone)
│       │   └── pwa/                 # Full-bleed 512/192/180px PNG icons + narrow/wide install screenshots
│       └── src/
│           ├── app/
│           │   ├── layout.tsx       # Root layout with next/font/local (Host Grotesk + Geist Mono) & PWA meta
│           │   ├── error.tsx        # Glaze client error boundary with cache-clearing safe reload
│           │   ├── page.tsx         # Editorial landing page (Amara & Kofi story, live chirp sample, proofs)
│           │   ├── studio/page.tsx  # Split-screen Judge Studio (Offline Phone + Merchant Relay)
│           │   ├── phone/page.tsx   # Standalone Airplane-Mode Offline Phone PWA
│           │   ├── relay/page.tsx   # Standalone Merchant Relay Terminal
│           │   ├── claim/page.tsx   # Shareable .WAV / STL1 Audio Cash Note redeemer
│           │   ├── icon.svg
│           │   ├── opengraph-image.tsx
│           │   └── api/
│           │       ├── relay/
│           │       │   ├── sms/route.ts       # POST: JSON or Twilio/Africa's Talking form webhook -> TwiML XML
│           │       │   ├── packet/route.ts    # POST: 93B raw or 109B RS-FEC hex/b64 -> RS heal -> execute_intent
│           │       │   └── batch/route.ts     # POST: array of STL1/hex intents -> atomic execute_batch
│           │       ├── relayer/
│           │       │   └── stats/route.ts     # GET: live on-chain relayer CHIRP SAC balance & fee rate
│           │       └── account/
│           │           ├── demo/route.ts      # GET: non-secret Testnet demo config
│           │           ├── [muxId]/route.ts   # GET: live balance, nonce, pubkey & W... address
│           │           ├── register/route.ts  # POST: sponsors register_subaccount + 25 CHIRP starter deposit
│           │           ├── deposit/route.ts   # POST: 1-click Testnet relayer deposit_muxed top-up
│           │           ├── deposit/freighter/route.ts # POST: prepare/submit external Freighter/Varial deposits
│           │           └── withdraw/route.ts  # POST: submits signed OP_WITHDRAW (0x12) to any G... address
│           ├── components/
│           │   ├── AppShell.tsx               # Native Next.js Link nav tabs, SW registration & PWA Install button
│           │   ├── LandingPage.tsx            # Spacious editorial Glaze landing page
│           │   ├── ChirpletWorkspace.tsx      # Studio/Phone/Relay coordinator + BroadcastChannel auto-sync
│           │   ├── OfflinePhonePane.tsx       # Airplane-mode wallet, RS-FEC toggle, chirp/SMS/queue, ACK listener
│           │   ├── RelayBridgePane.tsx        # Mic decoder, loopback, Auto-ACK, kiosk earnings, security proofs
│           │   ├── PacketInspector.tsx        # 93B/109B inspector + RS(109,93) corrupted/healed byte trace
│           │   ├── AcousticStage.tsx          # Glaze waveform visualizer
│           │   ├── SwRegistrar.tsx            # Service Worker & beforeinstallprompt hooks
│           │   └── glaze/                     # Glaze design system components & tokens
│           └── lib/
│               ├── audioModem.ts              # Web Audio FSK/ACK playback, WAV export/import & mic listeners
│               ├── freighter.ts               # @stellar/varial-sdk connector (Freighter/Varial)
│               └── stellarRelay.ts            # Stellar RPC submit/read, 4s read dedup/cache, retry & SAC errors
└── scripts/
    ├── setup-testnet.ts             # Retry-safe Friendbot funding, deploys vault + CHIRP SAC, writes .env
    ├── cli-demo.ts                  # Single-command V2 Testnet verification (`npm run demo`)
    └── bench-modem.ts               # 100-packet 5-profile FSK vs RS-FEC benchmark (`npm run bench:modem`)
```

### Root `package.json` Scripts

```json
{
  "scripts": {
    "build:contract": "stellar contract build --manifest-path contracts/chirplet_vault/Cargo.toml",
    "test:contract": "cargo test --manifest-path contracts/chirplet_vault/Cargo.toml",
    "test:protocol": "npm --workspace=packages/protocol test",
    "test": "npm run test:contract && npm run test:protocol",
    "bench:modem": "npx tsx scripts/bench-modem.ts",
    "deploy:testnet": "npx tsx scripts/setup-testnet.ts",
    "demo": "npx tsx scripts/cli-demo.ts",
    "dev": "npm --workspace=apps/web run dev",
    "build": "npm --workspace=packages/protocol run build && npm --workspace=apps/web run build"
  }
}
```

### `.env.example` (No Secrets)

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

## 3. Wire Protocol (93B Raw / 109B RS-FEC / 14B ACK) & Canonical Digest

All multi-byte integers use **big-endian** byte order.

### Payment Intent Frame (`93` bytes raw, `109` bytes with `RS(109, 93)`)

| Offset | Length | Field | Type | Description |
| --- | --- | --- | --- | --- |
| `0` | `1` | `version_op` | `uint8` | `0x11` = v1 Internal `mux_id` transfer; `0x12` = v1 Withdraw to `G...` |
| `1` | `8` | `sender_mux_id` | `uint64` | Sender's 64-bit sub-account ID |
| `9` | `8` | `recipient_mux_id` | `uint64` | Recipient's 64-bit sub-account ID |
| `17` | `4` | `amount_units` | `uint32` | Scaled amount (`1 unit = 10_000` stroops = `0.001 CHIRP`) |
| `21` | `2` | `nonce` | `uint16` | Monotonic per-`sender_mux_id` counter (`1..65535`) |
| `23` | `4` | `expiry_ledger` | `uint32` | Maximum Stellar ledger sequence number allowed |
| `27` | `64` | `signature` | `[u8; 64]` | Ed25519 signature over canonical 32-byte SHA-256 digest |
| `91` | `2` | `crc16` | `uint16` | `CRC-16/CCITT-FALSE` (poly `0x1021`, init `0xFFFF`) over bytes `0..91` |
| `93` | `16` | `rs_parity` *(optional)* | `[u8; 16]` | `RS(109, 93)` parity over GF(2⁸) (`0x11D`, `t = 8` byte errors) |

### Canonical Signature Digest (Exact Byte-for-Byte Match Across Rust & TypeScript)

```text
digest = SHA256( network_id[32] || contract_hash[32] || header[27] )
```

Verified by a shared cross-language test vector in `contracts/chirplet_vault/src/test.rs` and `packages/protocol/src/packet.test.ts`.

### Two-Way Acoustic ACK Frame (`14` bytes)

`[0] 0xAC | [1] status (0x01 settled / 0x02 rejected) | [2..4] nonce u16 | [4..12] tx_hash_prefix[8] | [12..14] crc16`, framed with FSK preamble `0xAA 0x55 0x0E` (~1.0s @ 150 bps).

### Transport Encodings

- **Single-SMS Format:** `STL1:` + `base64url_no_pad(bytes)` -> `151` chars (109B RS-FEC) or `129` chars (93B raw). Auto-detected on decode.
- **Acoustic FSK Framing:** `0xAA 0x55 0x6D` (109B RS-FEC), `0xAA 0x55 0x5D` (93B raw), `0xAA 0x55 0x0E` (14B ACK); `1200 Hz` (`0`) / `1800 Hz` (`1`) at `150 bps`; 850–2300 Hz bandpass + Hann-windowed Goertzel + preamble EQ + early-late PLL + ±0.5% drift sweep.

---

## 4. Soroban v30 Smart Contract (`contracts/chirplet_vault`)

- **SDK / CLI:** `soroban-sdk = "30"`, `wasm32v1-none` target, `stellar-cli` v30+.
- **Storage Schema:** `Admin` & `Token` (`Instance`); `SubAccountKey(u64)`, `Balance(u64)`, `Nonce(u64)` (`Persistent`).
- **Entrypoints (10):** `initialize`, `register_subaccount`, `deposit_muxed`, `execute_intent`, `execute_batch`, `withdraw`, `get_muxed_address`, `get_balance`, `get_nonce`, `get_pubkey`.
- **Deployed Testnet V2 Contract IDs & Verified Transactions:**
  - Vault (`chirplet_vault` v2): [`CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C`](https://lab.stellar.org/r/testnet/contract/CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C)
  - Token (`CHIRP` SAC): [`CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW`](https://lab.stellar.org/r/testnet/contract/CBN5PB54DYGBQQBP76I47LPSVHURWGWPLNIISFUKI2V5SBC7RCSXREZW)
  - Verified `deposit_muxed` (`250.0 CHIRP -> W...`): [`21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750`](https://stellar.expert/explorer/testnet/tx/21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750)
  - Verified `execute_intent` (RS-FEC 4B self-heal, `12.50 CHIRP`): [`5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222`](https://stellar.expert/explorer/testnet/tx/5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222)
  - Verified `execute_batch` (atomic 2-payment batch, `6.00 CHIRP`): [`8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf`](https://stellar.expert/explorer/testnet/tx/8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf)

---

## 5. Honest Disclosure: Live On-Chain vs. Locally Simulated

| Layer | Status | Details |
| --- | --- | --- |
| Soroban v30 Vault & `W...` accounting | Live on-chain | Deployed on Stellar Testnet; executes `register_subaccount`, `deposit_muxed`, `execute_intent`, `execute_batch`, and `withdraw`. |
| Ed25519 signature & canonical digest | Live on-chain | Verified inside Soroban via `env.crypto().ed25519_verify`. |
| 93B/109B codec, `RS(109,93)` & `CRC-16` | Live | Shared deterministic codec in Rust and TypeScript; heals up to 8 byte errors and rejects uncorrectable packets locally before RPC. |
| Acoustic FSK modem & 14B acoustic ACK | Live | 44.1 kHz continuous-phase Web Audio FSK, bandpass mic Goertzel + PLL demodulation, `.WAV` export/import, and silent PCM loopback. |
| Airplane-Mode PWA (`/phone`) | Live | Installable PWA (`manifest.json` + `/sw.js`) caching static assets and `/phone` for offline signing and chirping. |
| External Freighter/Varial deposits | Live on-chain | `@stellar/varial-sdk` prepares/submits real `changeTrust` + `deposit_muxed` calls on Testnet. |
| SMS webhook (`/api/relay/sms`) | Live TwiML webhook; carrier SMSC simulated | Accepts Twilio (`Body=`) and Africa's Talking (`text=`) form webhooks and returns TwiML XML. The UI button posts directly to this route without a paid carrier number. |
| Cellular PSTN voice call | Locally simulated | Acoustic FSK runs over speaker-to-mic air-gap, `.WAV` files, or PCM loopback rather than a live cellular voice trunk. |

---

## 6. UI & Build Guardrails

- **Glaze Design System (`apps/web`):** All UI must strictly use Glaze tokens and components (`apps/web/.agents/skills/glaze/SKILL.md`), bundled local fonts (`Host Grotesk` + `Geist Mono` via `next/font/local`), and pass `(cd apps/web && npx eslint -c glaze.eslint.config.mjs .)` with **0 errors and 0 warnings**.
- **Service Worker (`apps/web/public/sw.js`):** Never intercept Next.js RSC/prefetch requests (`RSC: 1`, `Next-Router-Prefetch`, `?_rsc=`); keep HTML navigations network-first with offline cache fallback so Vercel deploys never serve stale chunk hashes.
- **Freighter / Varial Wallet:** Use `@stellar/varial-sdk` (not deprecated `@stellar/freighter-api`). Classic SAC `#13` during `deposit_muxed` means missing `CHIRP` trustline (auto-handled via `changeTrust` + Testnet CHIRP drip).

---

## 7. How to Run & Verify

### Prerequisites
- **Node.js 20+ & npm 10+** (required for all TypeScript tests, modem benchmark, web build, and web app).
- **Rust toolchain (`wasm32v1-none` target)** (required for `npm run test:contract` and `npm run build:contract`).
- **Stellar CLI v30+** (required only to deploy a fresh contract instance via `npm run deploy:testnet` or `npm run demo` without an existing `.env`).

### Verification Commands & Expected Outcomes

```bash
npm install                                             # Install workspace dependencies
npm run test:protocol                                   # Expected: 14 pass, 0 fail (Node.js only)
npm run test:contract                                   # Expected: 10 passed, 0 failed (Rust)
npm run bench:modem                                     # Expected: RS-FEC 100/100 (100%) vs Raw 80/100 (80%), exit 0
(cd apps/web && npx eslint -c glaze.eslint.config.mjs .) # Expected: 0 errors, 0 warnings
npm run build                                           # Expected: @chirplet/protocol + Next.js production build, exit 0
npm run demo                                            # Auto-provisions .env if needed; live Testnet RS-heal + ACK + execute_batch, exit 0
npm run dev                                             # Starts web UI & API relay at http://localhost:3000
```

Confirm `.env` is gitignored (`git check-ignore .env`) and `.env.example` contains no secrets.
