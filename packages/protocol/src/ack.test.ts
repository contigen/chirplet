import test from "node:test";
import assert from "node:assert/strict";
import { ACK_LENGTH, ACK_STATUS_SETTLED, packAck, unpackAck } from "./ack.js";
import { modulateAckFsk, demodulateAckFsk } from "./fsk.js";

test("14-byte Acoustic ACK pack/unpack and FSK round-trip (~1.0s)", () => {
  const txHash = "f8fa3aa539d2d000e955398ba7759cf571e2d1bde92781cad85a8650ae3e3205";
  const ackBytes = packAck({
    status: ACK_STATUS_SETTLED,
    nonce: 7,
    txHashPrefix: txHash,
  });

  assert.equal(ackBytes.length, ACK_LENGTH);
  const unpacked = unpackAck(ackBytes);
  assert.equal(unpacked.crcValid, true);
  assert.equal(unpacked.status, ACK_STATUS_SETTLED);
  assert.equal(unpacked.nonce, 7);
  assert.equal(unpacked.txHashPrefixHex, txHash.slice(0, 16));

  const pcm = modulateAckFsk(ackBytes, { sampleRate: 44100 });
  const durationSec = pcm.length / 44100;
  assert.ok(durationSec >= 0.8 && durationSec <= 1.5, `Expected ~1.0s ACK chirp, got ${durationSec}s`);

  const demod = demodulateAckFsk(pcm, { sampleRate: 44100 });
  assert.ok(demod, "Expected ACK FSK waveform to demodulate cleanly");
  assert.equal(demod.ack.nonce, 7);
  assert.equal(demod.ack.status, ACK_STATUS_SETTLED);
  assert.equal(demod.ack.txHashPrefixHex, txHash.slice(0, 16));
});
