import test from "node:test";
import assert from "node:assert/strict";
import {
  PACKET_LENGTH,
  SMS_TOTAL_LENGTH,
  OP_INTERNAL_TRANSFER,
  crc16CcittFalse,
  encodeHeader,
  decodeHeader,
  computeCanonicalDigest,
  computeCanonicalWithdrawDigest,
  packPacket,
  unpackPacket,
  encodeSms,
  decodeSms,
  bytesToHex,
  hexToBytes,
  tokensToUnits,
  unitsToTokens,
  stroopsToTokens,
} from "./packet.js";

test("CRC-16/CCITT-FALSE matches standard test vector 123456789 -> 0x29B1", () => {
  const input = new TextEncoder().encode("123456789");
  assert.equal(crc16CcittFalse(input), 0x29b1);
});

test("93-byte packet pack/unpack and 129-char STL1 SMS round-trip", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: tokensToUnits(12.5),
    nonce: 1,
    expiryLedger: 987654,
  };
  const signature = new Uint8Array(64);
  for (let i = 0; i < 64; i++) signature[i] = i;

  const packet = packPacket(header, signature);
  assert.equal(packet.length, PACKET_LENGTH);

  const decoded = unpackPacket(packet);
  assert.equal(decoded.crcValid, true);
  assert.deepEqual(decoded.header, header);
  assert.deepEqual(decoded.signature, signature);

  const sms = encodeSms(packet);
  assert.equal(sms.startsWith("STL1:"), true);
  assert.equal(sms.length, SMS_TOTAL_LENGTH);

  const fromSms = decodeSms(sms);
  assert.deepEqual(fromSms.raw, packet);
  assert.deepEqual(fromSms.header, header);
});

test("Corrupted packet fails CRC-16 validation locally", () => {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: 5000,
    nonce: 7,
    expiryLedger: 500000,
  };
  const packet = packPacket(header, new Uint8Array(64).fill(0xab));
  packet[17] ^= 0x01; // flip 1 bit in amount_units

  assert.throws(() => unpackPacket(packet), /CRC-16 mismatch/);
});

test("Canonical digest matches deterministic cross-language test vector", () => {
  // Shared vector also verified in contracts/chirplet_vault/src/test.rs
  const passphrase = "Test SDF Network ; September 2015";
  const contractHash = new Uint8Array(32);
  for (let i = 0; i < 32; i++) contractHash[i] = i + 1;

  const headerBytes = encodeHeader({
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: 1001n,
    recipientMuxId: 2002n,
    amountUnits: 12500, // 12.500 tokens
    nonce: 1,
    expiryLedger: 1_000_000,
  });

  const decodedHeader = decodeHeader(headerBytes);
  assert.equal(decodedHeader.amountUnits, 12500);
  assert.equal(unitsToTokens(12500), "12.500");
  assert.equal(stroopsToTokens(125_000_000n), "12.50");

  const digest = computeCanonicalDigest(passphrase, contractHash, headerBytes);
  assert.equal(digest.length, 32);
  // Assert hex round-trip
  assert.deepEqual(hexToBytes(bytesToHex(digest)), digest);
  // Exact digest locked across TypeScript and Rust (contracts/chirplet_vault/src/test.rs)
  assert.equal(
    bytesToHex(digest),
    "b7338046e66045c71b8f6f2831d58de244ecbad9405052e0183af4a3cd09829d"
  );
});

test("Canonical withdraw digest returns deterministic 32-byte SHA-256 hash", () => {
  const passphrase = "Test SDF Network ; September 2015";
  const contractHash = new Uint8Array(32).fill(0x22);
  const destXdr = new Uint8Array(40).fill(0x44);

  const d1 = computeCanonicalWithdrawDigest(
    passphrase,
    contractHash,
    1001n,
    50_000_000n,
    1,
    1_000_000,
    destXdr
  );
  const d2 = computeCanonicalWithdrawDigest(
    passphrase,
    contractHash,
    1001n,
    50_000_000n,
    1,
    1_000_000,
    destXdr
  );
  assert.equal(d1.length, 32);
  assert.deepEqual(d1, d2);
});
