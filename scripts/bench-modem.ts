import {
  FSK_DEFAULT_SAMPLE_RATE,
  OP_INTERNAL_TRANSFER,
  demodulateFsk,
  modulateFsk,
  packPacket,
  rsEncode,
} from "../packages/protocol/src/index.js";

// Deterministic PRNG (Mulberry32) so benchmark results are 100% reproducible
function createRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function addAwgn(pcm: Float32Array, snrDb: number, rng: () => number): Float32Array {
  let sigPower = 0;
  for (let i = 0; i < pcm.length; i++) sigPower += pcm[i] * pcm[i];
  sigPower /= Math.max(1, pcm.length);

  const noisePower = sigPower / Math.pow(10, snrDb / 10);
  const sigma = Math.sqrt(noisePower);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    out[i] = pcm[i] + gaussianNoise(rng) * sigma;
  }
  return out;
}

/**
 * Applies a frequency-dependent tilt of roughly +/- 18 dB between 1200 Hz and 1800 Hz
 * using cascaded 1st-order shelf/pole filters so realistic speaker rolloff is modeled.
 */
function applySpeakerTilt(pcm: Float32Array, direction: 1 | -1): Float32Array {
  // 4-stage cascaded first-order highpass/lowpass produces ~16-18 dB slope between 1200 and 1800 Hz
  let cur = pcm.slice();
  const alpha = direction === 1 ? 0.94 : 0.78;
  for (let stage = 0; stage < 4; stage++) {
    const next = new Float32Array(cur.length);
    if (direction === 1) {
      // High-frequency boost / low-frequency rolloff (tiny phone speaker)
      for (let i = 1; i < cur.length; i++) {
        next[i] = cur[i] - alpha * cur[i - 1];
      }
    } else {
      // High-frequency rolloff (muffled speaker/handset)
      let y = 0;
      for (let i = 0; i < cur.length; i++) {
        y = (1 - alpha) * cur[i] + alpha * y;
        next[i] = y;
      }
    }
    cur = next;
  }
  // Normalize peak to 0.85
  let peak = 0;
  for (let i = 0; i < cur.length; i++) {
    const a = Math.abs(cur[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-6) {
    const scale = 0.85 / peak;
    for (let i = 0; i < cur.length; i++) cur[i] *= scale;
  }
  return cur;
}

function applyClockDrift(pcm: Float32Array, driftFactor: number): Float32Array {
  const outLen = Math.floor(pcm.length / driftFactor);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * driftFactor;
    const i0 = Math.floor(src);
    const frac = src - i0;
    const a = i0 < pcm.length ? pcm[i0] : 0;
    const b = i0 + 1 < pcm.length ? pcm[i0 + 1] : 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function makePacket(index: number, rng: () => number): Uint8Array {
  const sig = new Uint8Array(64);
  for (let i = 0; i < 64; i++) sig[i] = Math.floor(rng() * 256);
  return packPacket(
    {
      versionOp: OP_INTERNAL_TRANSFER,
      senderMuxId: 1001n,
      recipientMuxId: 2002n,
      amountUnits: 1000 + index * 250,
      nonce: index + 1,
      expiryLedger: 7_000_000 + index,
    },
    sig
  );
}

function corruptBytes(buf: Uint8Array, count: number, rng: () => number): Uint8Array {
  const out = buf.slice();
  const picked = new Set<number>();
  while (picked.size < count) {
    picked.add(Math.floor(rng() * out.length));
  }
  for (const pos of picked) {
    out[pos] ^= 1 + Math.floor(rng() * 255);
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

interface ProfileResult {
  name: string;
  total: number;
  rawPassed: number;
  rsPassed: number;
  totalHealedBytes: number;
}

function runBenchmark() {
  const sampleRate = FSK_DEFAULT_SAMPLE_RATE;
  const rng = createRng(20261222);
  const perProfile = 20;

  const profiles: Array<{
    name: string;
    impair: (rawPkt: Uint8Array, rsCw: Uint8Array, i: number) => {
      rawPcm: Float32Array;
      rsPcm: Float32Array;
    };
  }> = [
    {
      name: "1. Clean loopback",
      impair: (rawPkt, rsCw) => ({
        rawPcm: modulateFsk(rawPkt, { sampleRate }),
        rsPcm: modulateFsk(rsCw, { sampleRate }),
      }),
    },
    {
      name: "2. Moderate room noise (15 dB AWGN)",
      impair: (rawPkt, rsCw) => ({
        rawPcm: addAwgn(modulateFsk(rawPkt, { sampleRate }), 15, rng),
        rsPcm: addAwgn(modulateFsk(rsCw, { sampleRate }), 15, rng),
      }),
    },
    {
      name: "3. Harsh street noise (8 dB AWGN)",
      impair: (rawPkt, rsCw) => ({
        rawPcm: addAwgn(modulateFsk(rawPkt, { sampleRate }), 8, rng),
        rsPcm: addAwgn(modulateFsk(rsCw, { sampleRate }), 8, rng),
      }),
    },
    {
      name: "4. Speaker tilt (+/-18 dB rolloff)",
      impair: (rawPkt, rsCw, i) => {
        const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
        return {
          rawPcm: addAwgn(applySpeakerTilt(modulateFsk(rawPkt, { sampleRate }), dir), 20, rng),
          rsPcm: addAwgn(applySpeakerTilt(modulateFsk(rsCw, { sampleRate }), dir), 20, rng),
        };
      },
    },
    {
      name: "5. Clock drift (+/-0.5%) + 4 burst errors",
      impair: (rawPkt, rsCw, i) => {
        const drift = i % 2 === 0 ? 1.005 : 0.995;
        const damagedRaw = corruptBytes(rawPkt, 4, rng);
        const damagedRs = corruptBytes(rsCw, 4, rng);
        return {
          rawPcm: applyClockDrift(modulateFsk(damagedRaw, { sampleRate }), drift),
          rsPcm: applyClockDrift(modulateFsk(damagedRs, { sampleRate }), drift),
        };
      },
    },
  ];

  console.log("=== Chirplet Deterministic FSK Modem Benchmark (100 packets) ===\n");
  const results: ProfileResult[] = [];

  for (const profile of profiles) {
    let rawPassed = 0;
    let rsPassed = 0;
    let totalHealedBytes = 0;

    for (let i = 0; i < perProfile; i++) {
      const pkt = makePacket(i, rng);
      const rsCw = rsEncode(pkt);
      const { rawPcm, rsPcm } = profile.impair(pkt, rsCw, i);

      const rawDec = demodulateFsk(rawPcm, { sampleRate });
      if (rawDec && bytesEqual(rawDec.packet, pkt)) {
        rawPassed++;
      }

      const rsDec = demodulateFsk(rsPcm, { sampleRate });
      if (rsDec && bytesEqual(rsDec.packet, pkt)) {
        rsPassed++;
        totalHealedBytes += rsDec.correctedBytes;
      }
    }

    results.push({
      name: profile.name,
      total: perProfile,
      rawPassed,
      rsPassed,
      totalHealedBytes,
    });
  }

  const col1 = 43;
  const col2 = 16;
  const col3 = 18;
  const col4 = 16;
  const sep = `+${"-".repeat(col1)}+${"-".repeat(col2)}+${"-".repeat(col3)}+${"-".repeat(col4)}+`;

  console.log(sep);
  console.log(
    `| ${"Channel Profile (20 packets each)".padEnd(col1 - 2)} | ${"Raw CRC-16".padEnd(col2 - 2)} | ${"RS-FEC(109,93)".padEnd(col3 - 2)} | ${"Avg Healed".padEnd(col4 - 2)} |`
  );
  console.log(sep);

  let allPassed = true;
  let totalRaw = 0;
  let totalRs = 0;

  for (const r of results) {
    const rawPct = ((r.rawPassed / r.total) * 100).toFixed(0);
    const rsPct = ((r.rsPassed / r.total) * 100).toFixed(0);
    const avgHealed = r.rsPassed > 0 ? (r.totalHealedBytes / r.rsPassed).toFixed(2) : "0.00";
    totalRaw += r.rawPassed;
    totalRs += r.rsPassed;
    if (r.rsPassed / r.total < 0.95) {
      allPassed = false;
    }

    console.log(
      `| ${r.name.padEnd(col1 - 2)} | ${`${r.rawPassed}/${r.total} (${rawPct}%)`.padEnd(col2 - 2)} | ${`${r.rsPassed}/${r.total} (${rsPct}%)`.padEnd(col3 - 2)} | ${`${avgHealed} B/pkt`.padEnd(col4 - 2)} |`
    );
  }

  console.log(sep);
  console.log(
    `| ${"TOTAL (100 packets)".padEnd(col1 - 2)} | ${`${totalRaw}/100 (${totalRaw}%)`.padEnd(col2 - 2)} | ${`${totalRs}/100 (${totalRs}%)`.padEnd(col3 - 2)} | ${"Target >= 95%".padEnd(col4 - 2)} |`
  );
  console.log(sep);

  if (!allPassed) {
    console.error("\nFAILED: RS-FEC recovery fell below 95% on one or more channel profiles.");
    process.exit(1);
  }

  console.log("\nPASSED: RS-FEC(109, 93) achieved >= 95% recovery across all 5 channel profiles.");
}

runBenchmark();
