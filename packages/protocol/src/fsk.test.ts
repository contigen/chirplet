import test from "node:test";
import assert from "node:assert/strict";
import { OP_INTERNAL_TRANSFER, packPacket, unpackPacket } from "./packet.js";
import { modulateFsk, demodulateFsk, encodeWavPcm16, decodeWavPcm16 } from "./fsk.js";

test("FSK modulate -> demodulate round-trip (clean PCM at 44.1 kHz)", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: 12500,
    nonce: 3,
    expiryLedger: 1234567,
  };
  const sig = new Uint8Array(64);
  for (let i = 0; i < 64; i++) sig[i] = (i * 7 + 13) & 0xff;
  const packet = packPacket(header, sig);

  const pcm = modulateFsk(packet, { sampleRate: 44100 });
  assert.ok(pcm.length > 200_000, "Expected ~5.1s of 44.1kHz PCM audio");

  const result = demodulateFsk(pcm, { sampleRate: 44100 });
  assert.ok(result, "Expected demodulator to recover packet");
  assert.deepEqual(result.packet, packet);

  const decoded = unpackPacket(result.packet);
  assert.equal(decoded.crcValid, true);
  assert.equal(decoded.header.amountUnits, 12500);
});

test("FSK demodulator recovers packet with leading silence and mild additive noise", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 42n,
    recipientMuxId: 99n,
    amountUnits: 750,
    nonce: 1,
    expiryLedger: 555555,
  };
  const packet = packPacket(header, new Uint8Array(64).fill(0x5a));
  const clean = modulateFsk(packet, { sampleRate: 44100 });

  // Prepend 731 samples of leading silence + deterministic mild noise
  const leadSilence = 731;
  const noisy = new Float32Array(leadSilence + clean.length + 500);
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let i = 0; i < noisy.length; i++) {
    const sigVal = i >= leadSilence && i < leadSilence + clean.length ? clean[i - leadSilence] : 0;
    noisy[i] = sigVal + nextRand() * 0.15;
  }

  const result = demodulateFsk(noisy, { sampleRate: 44100 });
  assert.ok(result, "Expected noisy FSK packet to demodulate cleanly");
  assert.deepEqual(result.packet, packet);
});

test("WAV encode -> decode -> FSK demodulate round-trip preserves exact 93-byte packet", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: 25000,
    nonce: 9,
    expiryLedger: 9_000_000,
  };
  const packet = packPacket(header, new Uint8Array(64).fill(0x3c));
  const pcm = modulateFsk(packet, { sampleRate: 44100 });
  const wav = encodeWavPcm16(pcm, 44100);
  assert.equal(wav.length, 44 + pcm.length * 2);

  const decodedWav = decodeWavPcm16(wav);
  assert.equal(decodedWav.sampleRate, 44100);

  const demod = demodulateFsk(decodedWav.pcm, { sampleRate: decodedWav.sampleRate });
  assert.ok(demod, "Expected WAV file to demodulate cleanly");
  assert.deepEqual(demod.packet, packet);
});

test("Real-world over-the-air acoustic stress: 44.1->48kHz resample + 10dB speaker tilt + room reverb + 0.12% clock drift + noise", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: 12500,
    nonce: 17,
    expiryLedger: 7_500_000,
  };
  const sig = new Uint8Array(64);
  for (let i = 0; i < 64; i++) sig[i] = (i * 29 + 7) & 0xff;
  const packet = packPacket(header, sig);

  // 1. Transmit at 44.1 kHz
  const txRate = 44100;
  const txClean = modulateFsk(packet, { sampleRate: txRate });

  // 2. Apply realistic smartphone speaker +10 dB high-frequency tilt (1st-order differentiator/high-shelf)
  const tilted = new Float32Array(txClean.length);
  for (let i = 1; i < txClean.length; i++) {
    tilted[i] = txClean[i] - 0.88 * txClean[i - 1];
  }

  // 3. Apply room multipath reverberation (3ms, 12ms, 26ms reflections)
  const reverb = new Float32Array(tilted.length + 2000);
  const d1 = Math.round(txRate * 0.003);
  const d2 = Math.round(txRate * 0.012);
  const d3 = Math.round(txRate * 0.026);
  for (let i = 0; i < reverb.length; i++) {
    const s0 = i < tilted.length ? tilted[i] : 0;
    const s1 = i >= d1 && i - d1 < tilted.length ? tilted[i - d1] * 0.35 : 0;
    const s2 = i >= d2 && i - d2 < tilted.length ? tilted[i - d2] * 0.2 : 0;
    const s3 = i >= d3 && i - d3 < tilted.length ? tilted[i - d3] * 0.1 : 0;
    reverb[i] = s0 + s1 + s2 + s3;
  }

  // 4. Resample 44.1 kHz -> 48 kHz WITH +0.12% crystal clock drift + random leading silence + noise
  const rxRate = 48000;
  const driftFactor = 1.0012;
  const leadSilence = 1943;
  const resampledLen = Math.floor((reverb.length * rxRate) / (txRate * driftFactor));
  const rx = new Float32Array(leadSilence + resampledLen + 1500);

  let seed = 424242;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < rx.length; i++) {
    let val = 0;
    const idx = i - leadSilence;
    if (idx >= 0 && idx < resampledLen) {
      const srcPos = (idx * txRate * driftFactor) / rxRate;
      const i0 = Math.floor(srcPos);
      const frac = srcPos - i0;
      const a = i0 < reverb.length ? reverb[i0] : 0;
      const b = i0 + 1 < reverb.length ? reverb[i0 + 1] : 0;
      val = a + (b - a) * frac;
    }
    rx[i] = val + nextRand() * 0.035;
  }

  const demod = demodulateFsk(rx, { sampleRate: rxRate });
  assert.ok(demod, "Expected demodulator to recover packet under real room acoustics");
  assert.deepEqual(demod.packet, packet);
});
