# Chirplet (`STL1`): Acoustic & Single-SMS Offline Payments on Stellar

> **Live app:** [chirplet.vercel.app](https://chirplet.vercel.app) · [Judge Studio](https://chirplet.vercel.app/studio) · [Offline Phone PWA](https://chirplet.vercel.app/phone) · [Merchant Relay](https://chirplet.vercel.app/relay) · [Claim Audio Note](https://chirplet.vercel.app/claim)

Chirplet is a non-custodial offline payment protocol, Soroban v30 vault contract, and installable PWA built on Stellar Protocol 30 (`Bell`) and CAP-0084 muxed contract addresses (`W...`).

An internet-disconnected shopper signs a 93-byte Ed25519 payment intent on-device, wraps it in Reed-Solomon `RS(109, 93)` forward error correction, and transmits it to a merchant or relay over:

- **Acoustic FSK audio:** `1200 Hz` / `1800 Hz` tones at `150 bps` over a phone speaker and microphone (`~6.2s` for 109B RS-FEC, `~5.3s` for 93B raw).
- **Single GSM SMS:** `STL1:<base64url>` (`151` chars with RS-FEC or `129` chars raw, both fitting inside one 160-character SMS).
- **Shareable `.WAV` audio cash note:** A portable 16-bit mono `.WAV` file that can be sent asynchronously and redeemed later at `/claim` or `/relay`.

An online relay demodulates the audio or parses the SMS, repairs up to 8 corrupted bytes with `RS(109, 93)`, verifies `CRC-16/CCITT-FALSE` locally before spending gas, submits `execute_intent` or atomic `execute_batch` to Stellar Testnet, earns `+0.001 CHIRP` on-chain per settled payment, and emits a 1-second 14-byte acoustic ACK (`0xAA 0x55 0x0E`) back so the offline phone updates to `Settled on Stellar` without ever going online.

---

## Who It Is For

Chirplet is built for daily market commerce in emerging markets (Lagos, Nairobi, Manila, rural towns) where mobile data drops mid-checkout and today's only offline option is custodial mobile money (M-Pesa or telco USSD) charging 2 to 5% with account-freeze risk.

- **Offline shopper (Amara):** Opens the cached `/phone` PWA in Airplane Mode. Her Ed25519 private key stays on-device and maps to a 64-bit `mux_id` inside one shared Soroban vault (`W...` address). No per-user contract deploy and no base-reserve friction.
- **Market merchant and relayer (Kofi):** Runs `/relay` on a counter phone with 4G. Captures Amara's payment chirp through open-air street noise, settles on Stellar Testnet, collects `+0.001 CHIRP` on-chain per payment (turning any kiosk into a permissionless settlement node), and chirps a 1-second receipt back to Amara's offline phone.
- **Cell tower outage / power cut:** When the entire market loses reception, Kofi keeps queuing signed offline payments in the Outbox. Once signal returns, one tap calls `execute_batch` to settle every queued payment atomically in a single Stellar transaction.
- **Remote family transfers:** Amara sends a 151-character `STL1:` SMS (handled by a Twilio / Africa's Talking TwiML webhook at `/api/relay/sms`) or saves a 6-second `.WAV` cash note that her recipient redeems later at `/claim`.

---

## How It Works

### End-to-End Architecture

```text
  OFFLINE PHONE (Airplane Mode PWA)                 ONLINE RELAY TERMINAL (Merchant / 4G)
  ┌───────────────────────────────────┐             ┌───────────────────────────────────────┐
  │ 1. Build 27B intent header        │             │ 4. Capture audio (mic/WAV/loopback)   │
  │ 2. Digest = SHA256(net||cid||hdr) │             │    or receive STL1:... SMS webhook    │
  │ 3. Sign digest with Ed25519 key   │             │ 5. Bandpass 850-2300 Hz + Goertzel +  │
  │ 4. Append CRC-16/CCITT-FALSE (93B)│             │    preamble EQ + early-late PLL       │
  │ 5. Wrap RS(109,93) parity (+16B)  │── 1200/1800 │ 6. RS(109,93) heal (up to 8B errors)  │
  │    -> FSK chirp (0xAA 0x55 0x6D)  │   Hz FSK /  │ 7. Local CRC-16 gate (0 gas on fail)  │
  │    -> or STL1:... SMS (151 chars) │   SMS / WAV │ 8. Submit execute_intent /            │
  │    -> or 16-bit mono .WAV note    │────────────▶│    execute_batch to Stellar Testnet   │
  │                                   │             └───────────────────┬───────────────────┘
  │ 11. Phone mic listens 12s for ACK │                                 │
  │     (0xAA 0x55 0x0E, 14B, ~1.0s)  │◀──── 14B Acoustic ACK (400ms ───┼──────────┐
  │ 12. Flips Outbox item to          │      echo guard + 1.0s chirp)   │          │
  │     "Settled on Stellar (tx:...)" │                                 ▼          │
  └───────────────────────────────────┘             ┌──────────────────────────────┴────────┐
                                                    │  SOROBAN v30 VAULT (Stellar Testnet)  │
                                                    │  • CAP-0084 W... MuxedAddress routing │
                                                    │  • CRC-16, expiry, monotonic nonce    │
                                                    │  • env.crypto().ed25519_verify        │
                                                    │  • Debit sender, credit recipient     │
                                                    │  • Pay 0.001 CHIRP fee to relayer     │
                                                    │  • Emit settled / batch_settled event │
                                                    └───────────────────────────────────────┘
```

### Wire Protocol Specification (Big-Endian)

#### 1. Payment Intent Frame (93 bytes raw, 109 bytes with RS-FEC)

| Offset | Length | Field | Type | Description |
| --- | --- | --- | --- | --- |
| `0` | `1` | `version_op` | `uint8` | `0x11` = v1 internal `mux_id` transfer; `0x12` = v1 withdraw to `G...` |
| `1` | `8` | `sender_mux_id` | `uint64` | Sender's 64-bit vault sub-account ID |
| `9` | `8` | `recipient_mux_id` | `uint64` | Recipient's 64-bit vault sub-account ID |
| `17` | `4` | `amount_units` | `uint32` | Scaled amount (`1 unit = 10_000 stroops = 0.001 CHIRP`; max `4,294,967.295`) |
| `21` | `2` | `nonce` | `uint16` | Monotonic per-`sender_mux_id` counter (`1..65535`) |
| `23` | `4` | `expiry_ledger` | `uint32` | Maximum Stellar ledger sequence number allowed |
| `27` | `64` | `signature` | `[u8; 64]` | Ed25519 signature over the canonical 32-byte digest |
| `91` | `2` | `crc16` | `uint16` | `CRC-16/CCITT-FALSE` (poly `0x1021`, init `0xFFFF`) over bytes `0..91` |
| `93` | `16` | `rs_parity` *(RS-FEC)* | `[u8; 16]` | `RS(109, 93)` parity over GF(2⁸) (`0x11D`), heals up to 8 arbitrary byte errors |

#### 2. Canonical Domain-Separated Signature Digest (Rust & TypeScript Exact Match)

Both `contracts/chirplet_vault/src/codec.rs` and `packages/protocol/src/packet.ts` compute the exact same 32-byte preimage hash (verified by a shared cross-language test vector in `test.rs` and `packet.test.ts`):

```text
digest = SHA256( network_id[32] || contract_hash[32] || header[27] )
```

- `network_id`: `SHA256("Test SDF Network ; September 2015")` (`env.ledger().network_id()` in Soroban).
- `contract_hash`: Raw 32-byte contract ID extracted from the `C...` strkey (`StrKey.decodeContract`).
- `header`: Raw bytes `0..27` of the packet.

For vault withdrawals (`OP_WITHDRAW = 0x12`), the digest binds `(network_id[32] || contract_hash[32] || 0x12 || mux_id[8] || amount_stroops[16] || nonce[4] || expiry_ledger[4] || destination_scval_xdr)`.

#### 3. Two-Way Acoustic ACK Frame (14 bytes)

| Offset | Length | Field | Description |
| --- | --- | --- | --- |
| `0` | `1` | `magic` | `0xAC` (Acoustic ACK identifier) |
| `1` | `1` | `status` | `0x01` = settled on Stellar; `0x02` = rejected |
| `2` | `2` | `nonce` | Settled payment `uint16` nonce |
| `4` | `8` | `tx_hash_prefix` | First 8 bytes of the confirmed Stellar transaction hash |
| `12` | `2` | `crc16` | `CRC-16/CCITT-FALSE` over bytes `0..12` |

#### 4. Acoustic FSK Modem & DSP Pipeline (`packages/protocol/src/fsk.ts` & `rs.ts`)

- **Framing preambles:** `0xAA 0x55 0x5D` (93B raw), `0xAA 0x55 0x6D` (109B RS-FEC), `0xAA 0x55 0x0E` (14B ACK).
- **Modulation:** Continuous-phase binary FSK (`bit 0 = 1200 Hz`, `bit 1 = 1800 Hz`, `150 bps`).
- **Over-the-air hardening:** Browser capture applies an `850–2300 Hz` biquad bandpass filter; demodulation runs Hann-windowed Goertzel tone power, preamble-derived 1200/1800 Hz channel equalization (up to ±24 dB speaker rolloff compensation), early-late bit-timing PLL, and a ±0.5% hardware clock-drift sweep.
- **Forward error correction:** Zero-dependency `RS(109, 93)` over GF(2⁸) (`0x11D`, `NSYM = 16`, $t = 8$ bytes) using syndrome evaluation, Berlekamp-Massey error locator, Chien search, and Forney error magnitudes.

---

## Soroban v30 Smart Contract (`contracts/chirplet_vault`)

Built with `soroban-sdk = "30"` and compiled to `wasm32v1-none` (`11,618` bytes optimized).

- **Persistent storage schema:** `SubAccountKey(u64) -> BytesN<32>`, `Balance(u64) -> i128`, `Nonce(u64) -> u32`. Instance storage holds `Admin` and `Token` (`CHIRP` SAC).
- **`no_std` CAP-0084 `W...` strkey derivation:** `codec::encode_muxed_contract_strkey` encodes `(version 0x60 || contract_hash[32] || mux_id[8] || crc16_xmodem[2])` in Base32 so `get_muxed_address(mux_id)` returns a native `MuxedAddress` on-chain without testutils.
- **Exported entrypoints (10):**
  1. `initialize(admin, token)`
  2. `register_subaccount(mux_id, pubkey)`
  3. `deposit_muxed(from, to: MuxedAddress, amount)` — extracts `mux_id = to.id()`, transfers SEP-41 token into vault, credits `Balance(mux_id)`.
  4. `execute_intent(relayer, payload, signature) -> i128` — validates CRC-16, expiry, monotonic nonce, and `ed25519_verify`; debits sender, credits recipient minus `10_000` stroops (`0.001 CHIRP`), transfers fee to `relayer`, emits `("chirplet", "settled")`.
  5. `execute_batch(relayer, intents: Vec<(Bytes, BytesN<64>)>) -> i128` — executes all intents atomically in sequence (any stale nonce or bad signature reverts the entire batch) and emits `("chirplet", "batch_settled")`.
  6. `withdraw(mux_id, destination, amount, nonce, expiry_ledger, signature)` — verifies Ed25519 signature over the withdrawal digest and transfers SEP-41 tokens out to any Stellar `G...` address.
  7. Views: `get_muxed_address(mux_id)`, `get_balance(mux_id)`, `get_nonce(mux_id)`, `get_pubkey(mux_id)`.

---

## Deployed Stellar Testnet Artifacts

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

---

## 60-Second Judge Walkthrough (Live App)

Open [https://chirplet.vercel.app/studio](https://chirplet.vercel.app/studio) (split-screen Offline Phone + Merchant Relay, pre-funded with Alice `1001` and Bob `2002`):

1. **Acoustic payment + Two-Way ACK:** Leave `RS-FEC (109B)` and `Audio loopback` ON, then click **Send 12.50 CHIRP**. Listen to the 1200/1800 Hz chirp, watch the 5-step pipeline settle live on Stellar Testnet, watch Kofi's relayer balance increase by `+0.001 CHIRP`, and watch the 1-second 14B ACK chirp mark the Offline Outbox settled.
2. **Reed-Solomon self-heal proof:** Click **Corrupt 4 bytes & self-heal** under Protocol Inspector. It mutates 4 random bytes of a live 109-byte payment, shows the 4 corrupted offsets in red and healed offsets in green (`Healed 4/8 byte budget`), and settles `1.00 CHIRP` live on Stellar Testnet.
3. **Zero-gas tamper & on-chain replay proofs:** Click **Flip one bit** (rejected locally by CRC-16 before any RPC call) and **Replay last payment** (rejected on-chain by Soroban nonce check).
4. **Atomic merchant batching:** Switch Delivery method to **Queue**, click **Queue payment** twice, open the **Outbox** tab, and click **Batch settle all (2)** to settle both nonces in 1 `execute_batch` StellarExpert transaction.
5. **Real 2-device Airplane Mode test (optional):** Open [https://chirplet.vercel.app/phone](https://chirplet.vercel.app/phone) on your phone, wait for `Offline ready (SW cached)`, turn on **Airplane Mode** (hard-refresh works), open [https://chirplet.vercel.app/relay](https://chirplet.vercel.app/relay) on your laptop, tap **Listen with microphone**, and chirp across the desk.
6. **External Freighter/Varial deposit & audio cash note:** Click **Receive and deposit** on `/phone` to fund a `W...` address directly from Freighter/Varial (auto-adds the `CHIRP` trustline and drips Testnet `CHIRP` if needed), or click **Save WAV** and drop the file onto [https://chirplet.vercel.app/claim](https://chirplet.vercel.app/claim).

---

## API Endpoints & TwiML SMS Webhook

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/relay/packet` | `POST` | Accepts `{ packetHex }` (93B raw or 109B RS-FEC), heals RS errors, checks CRC-16 locally, submits `execute_intent`. |
| `/api/relay/sms` | `POST` | Accepts JSON `{ sms }` or Twilio/Africa's Talking `application/x-www-form-urlencoded` (`Body=STL1:...` or `text=STL1:...`) and returns TwiML XML. |
| `/api/relay/batch` | `POST` | Accepts `{ packets: string[] }` (`STL1:` or hex), heals/verifies each locally, submits 1 atomic `execute_batch` tx. |
| `/api/account/[muxId]` | `GET` | Reads live on-chain balance, nonce, pubkey, and `W...` address (with 4s read deduplication & RPC retry). |
| `/api/account/register` | `POST` | Sponsors on-chain `register_subaccount` + `25 CHIRP` Testnet starter deposit for new demo wallets. |
| `/api/account/deposit` | `POST` | 1-click Testnet relayer top-up into a `W...` muxed address via `deposit_muxed`. |
| `/api/account/deposit/freighter` | `POST` | `prepare` / `submit` flow for external Freighter/Varial wallet `changeTrust` + `deposit_muxed`. |
| `/api/account/withdraw` | `POST` | Submits signed `OP_WITHDRAW (0x12)` to exit vault balance to any Stellar `G...` address. |
| `/api/relayer/stats` | `GET` | Reads the relayer's live on-chain `CHIRP` SAC balance and fee rate (`+0.001 CHIRP/intent`). |

Example Twilio / Africa's Talking webhook test against `/api/relay/sms`:

```bash
curl -X POST https://chirplet.vercel.app/api/relay/sms \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "From=+2348012345678" \
  --data-urlencode "Body=STL1:<paste_129_or_151_char_payload>"
```

---

## Automated Tests & Modem Benchmark

- **Soroban Rust unit tests (`npm run test:contract` — 10 tests):** CRC-16 vector, Rust/TS cross-language canonical digest vector, muxed deposit + `execute_intent`, replay protection, expiry rejection, bad signature rejection, `withdraw` to `G...`, 3-payment atomic `execute_batch`, batch revert on stale nonce, and batch revert on invalid signature.
- **TypeScript protocol tests (`npm run test:protocol` — 14 tests):** CRC-16 vector, 93B pack/unpack, 129c & 151c `STL1:` SMS auto-detection + healing, canonical intent & withdraw digests, `RS(109, 93)` 1–8 byte error healing and >8-byte `RsUncorrectableError`, 14B acoustic ACK pack/unpack + FSK round-trip, clean & noisy FSK, WAV encode/decode round-trip, and over-the-air acoustic stress (44.1→48 kHz resample + 10 dB tilt + reverb + 0.12% drift + noise).
- **Deterministic 100-packet stress benchmark (`npm run bench:modem`):**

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

## Live On-Chain vs. Locally Simulated (Honest Disclosure)

| Layer | Status | Details |
| --- | --- | --- |
| Soroban v30 Vault & `W...` accounting | **Live on-chain** | Deployed on Stellar Testnet; stores `SubAccountKey`, `Balance`, `Nonce` per `mux_id`; executes `deposit_muxed`, `execute_intent`, `execute_batch`, `withdraw`. |
| Ed25519 signature & canonical digest | **Live on-chain** | Verified inside Soroban via `env.crypto().ed25519_verify`. |
| 93B/109B codec, `RS(109,93)` & `CRC-16` | **Live** | Shared deterministic codec in Rust and TypeScript; heals up to 8 byte errors and rejects uncorrectable frames locally before RPC. |
| Acoustic FSK modem & 14B acoustic ACK | **Live** | Real 44.1 kHz continuous-phase Web Audio synthesis, bandpass mic Goertzel + PLL demodulation, `.WAV` files, and silent PCM loopback. |
| Airplane-Mode PWA (`/phone`) | **Live** | Installable PWA (`manifest.json` + `/sw.js`) using network-first HTML with offline fallback and cached static assets so `/phone` boots, signs, and chirps offline. |
| External wallet deposits (`@stellar/varial-sdk`) | **Live on-chain** | Connects Freighter/Varial on Testnet, adds a `CHIRP` trustline if missing, and signs real `deposit_muxed` transactions. |
| SMS webhook (`/api/relay/sms`) | **Live (TwiML-ready), carrier SMSC simulated** | Accepts Twilio (`Body=`) and Africa's Talking (`text=`) form webhooks and returns TwiML XML. The UI "Relay via simulated SMS" button posts directly to this endpoint without a paid carrier number. |
| Cellular PSTN voice call | **Locally simulated** | Acoustic FSK runs over local speaker-to-mic air-gap, `.WAV` notes, or PCM loopback rather than a live cellular PSTN voice trunk. |

---

## How to Run

### Prerequisites
- Node.js 20+ and npm 10+
- Rust toolchain with `wasm32v1-none` target (`rustup target add wasm32v1-none`)
- Stellar CLI v30+ (`stellar --version`)

### Environment Variables (No Secrets Needed to Start)

See [`.env.example`](./.env.example). Running `npm run deploy:testnet` (or running `npm run demo` on a fresh clone) generates fresh Testnet keypairs, funds them via Friendbot, deploys the vault and `CHIRP` SAC, registers Alice (`1001`) and Bob (`2002`), deposits `250.0 CHIRP` into Alice's `W...` address, and writes `.env` locally (gitignored).

| Variable | Description |
| --- | --- |
| `NEXT_PUBLIC_STELLAR_NETWORK` | `TESTNET` |
| `NEXT_PUBLIC_STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` |
| `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` |
| `NEXT_PUBLIC_VAULT_CONTRACT_ID` | Deployed `chirplet_vault` Soroban v30 Contract ID (`C...`) |
| `NEXT_PUBLIC_TOKEN_CONTRACT_ID` | Deployed `CHIRP` SEP-41 Stellar Asset Contract ID (`C...`) |
| `RELAYER_SECRET_KEY` | Funded Testnet Relayer secret key (server-side only, never sent to client) |
| `DEMO_ALICE_MUX_ID` / `DEMO_ALICE_SECRET_KEY` | Demo shopper sub-account (`1001`) for Testnet Studio and CLI |
| `DEMO_BOB_MUX_ID` / `DEMO_BOB_SECRET_KEY` | Demo merchant sub-account (`2002`) for Testnet Studio and CLI |

### Setup & Demo Commands

```bash
# 1. Install workspace dependencies
npm install

# 2. Run all 24 automated unit tests (10 Soroban Rust + 14 TypeScript protocol/RS/ACK/FSK)
npm test

# 3. Run the 100-packet deterministic acoustic modem benchmark
npm run bench:modem

# 4. Provision Stellar Testnet (optional — `npm run demo` auto-runs this if .env is missing)
npm run deploy:testnet

# 5. Single-command end-to-end Testnet demo (RS-FEC 4B self-heal -> execute_intent -> 14B ACK -> atomic execute_batch)
npm run demo

# 6. Build protocol and Next.js production bundle
npm run build

# 7. Start the Next.js web app and API relay locally (http://localhost:3000)
npm run dev
```

---

## Repository Structure

```text
chirplet/
├── LICENSE                          # MIT License
├── README.md                        # Architecture, wire spec, Testnet proof, and runbook
├── AGENTS.md                        # V1 technical specification
├── AGENTS_UPGRADE.md                # V2 upgrade specification
├── .env.example                     # Non-secret environment variable template
├── contracts/chirplet_vault/        # Soroban v30 Rust contract (CAP-0084 MuxedAddress, execute_batch, 10 tests)
├── packages/protocol/               # Shared TS 93B codec, RS(109,93) FEC, 14B ACK, CRC-16, STL1 SMS & FSK modem (14 tests)
├── apps/web/                        # Next.js App Router Glaze UI, installable PWA & API Relay
└── scripts/                         # Testnet provisioning, single-command V2 CLI demo, and 100-packet modem benchmark
```
