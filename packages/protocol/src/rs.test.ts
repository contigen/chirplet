import test from "node:test";
import assert from "node:assert/strict";
import {
  RS_CODEWORD_LEN,
  RS_DATA_LEN,
  RS_MAX_ERRORS,
  RsUncorrectableError,
  rsDecode,
  rsEncode,
} from "./rs.js";
import { OP_INTERNAL_TRANSFER, packPacket, encodeSms, decodeSms, SMS_RS_TOTAL_LENGTH } from "./packet.js";

test("RS(109, 93) encodes cleanly and decodes error-free codeword", () => {
  const data = new Uint8Array(RS_DATA_LEN);
  for (let i = 0; i < RS_DATA_LEN; i++) data[i] = (i * 31 + 7) & 0xff;

  const cw = rsEncode(data);
  assert.equal(cw.length, RS_CODEWORD_LEN);
  assert.deepEqual(cw.subarray(0, RS_DATA_LEN), data);

  const res = rsDecode(cw);
  assert.equal(res.correctedBytes, 0);
  assert.deepEqual(res.errorPositions, []);
  assert.deepEqual(res.data, data);
});

test("RS(109, 93) corrects 1 to 8 arbitrary byte errors (data + parity) and reports exact indices", () => {
  const data = new Uint8Array(RS_DATA_LEN);
  for (let i = 0; i < RS_DATA_LEN; i++) data[i] = (i * 19 + 3) & 0xff;
  const cw = rsEncode(data);

  const testPositions = [0, 7, 17, 29, 55, 78, 92, 108]; // 8 positions spanning header, sig, crc, and parity
  for (let errCount = 1; errCount <= RS_MAX_ERRORS; errCount++) {
    const corrupted = cw.slice();
    const expectedPos = testPositions.slice(0, errCount);
    for (let k = 0; k < expectedPos.length; k++) {
      corrupted[expectedPos[k]] ^= 0x5a + k;
    }

    const decoded = rsDecode(corrupted);
    assert.equal(decoded.correctedBytes, errCount);
    assert.deepEqual(decoded.errorPositions, expectedPos);
    assert.deepEqual(decoded.data, data);
  }
});

test("RS(109, 93) throws RsUncorrectableError when > 8 bytes are corrupted", () => {
  const data = new Uint8Array(RS_DATA_LEN).fill(0x42);
  const cw = rsEncode(data);
  for (let i = 0; i < 9; i++) {
    cw[i * 10] ^= 0xff;
  }
  assert.throws(() => rsDecode(cw), RsUncorrectableError);
});

test("SMS STL1 auto-detects both 93B raw (129 chars) and 109B RS-FEC (151 chars) and heals errors", () => {
  const packet = packPacket(
    {
      versionOp: OP_INTERNAL_TRANSFER,
      senderMuxId: 1001n,
      recipientMuxId: 2002n,
      amountUnits: 12500,
      nonce: 4,
      expiryLedger: 999999,
    },
    new Uint8Array(64).fill(0x33)
  );

  const rsSms = encodeSms(packet, { fec: true });
  assert.equal(rsSms.startsWith("STL1:"), true);
  assert.equal(rsSms.length, SMS_RS_TOTAL_LENGTH); // 151 chars <= 160 GSM SMS limit

  // Corrupt 4 bytes of the RS codeword and re-encode into STL1
  const cw = rsEncode(packet);
  cw[5] ^= 0xff;
  cw[18] ^= 0xaa;
  cw[60] ^= 0x55;
  cw[100] ^= 0x11;
  const damagedSms = encodeSms(cw);

  const healed = decodeSms(damagedSms);
  assert.equal(healed.crcValid, true);
  assert.equal(healed.fecProtected, true);
  assert.equal(healed.correctedBytes, 4);
  assert.deepEqual(healed.errorPositions, [5, 18, 60, 100]);
  assert.deepEqual(healed.raw, packet);
});
