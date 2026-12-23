# Chirplet V2 Upgrade Handoff (`AGENTS_UPGRADE.md`)

1. **Upgrade 1:** Reed-Solomon FEC `RS(109, 93)` (`GF(2^8)`, poly `0x11D`, `NSYM = 16`, `t = 8` byte errors) + backward-compatible `0x5D` (93B) / `0x6D` (109B) FSK & `STL1:` SMS auto-detection + UI **"Corrupt 4 bytes & self-heal"** proof.
2. **Upgrade 2:** Two-Way Acoustic ACK (`14` bytes, preamble `0xAA 0x55 0x0E`, ~1.0s) — `/relay` auto-chirps ACK after `400 ms` echo guard; `/phone` listens for 12s and updates Offline Outbox to `Settled on Stellar (tx: ...)` while offline (+ Studio loopback).
3. **Upgrade 3:** Atomic `execute_batch` on Soroban v30 + `POST /api/relay/batch` + **"Batch settle all (1 tx)"** UI + True Airplane-Mode PWA (`manifest.json` + `sw.js` + `"Offline ready (SW cached)"` status).
4. **Upgrade 4:** Deterministic Modem Stress-Test Benchmark (`npm run bench:modem` -> `scripts/bench-modem.ts`, 100 packets across 5 profiles, RS-FEC >= 95% recovery gate).
