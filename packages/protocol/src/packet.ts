import { RS_CODEWORD_LEN, rsDecode, rsEncode } from "./rs.js";

export const PACKET_LENGTH = 93;
export const RS_PACKET_LENGTH = RS_CODEWORD_LEN; // 109
export const HEADER_LENGTH = 27;
export const SIGNATURE_LENGTH = 64;
export const CRC_LENGTH = 2;

export const OP_INTERNAL_TRANSFER = 0x11;
export const OP_WITHDRAW = 0x12;

export const STROOPS_PER_UNIT = 10_000n;
export const STROOPS_PER_TOKEN = 10_000_000n;
export const UNITS_PER_TOKEN = 1_000;

export const SMS_PREFIX = "STL1:";
export const SMS_TOTAL_LENGTH = 129;
export const SMS_RS_TOTAL_LENGTH = 151; // STL1: (5) + base64url(109 bytes = 146)

export interface PacketHeader {
  versionOp: number;
  senderMuxId: bigint;
  recipientMuxId: bigint;
  amountUnits: number;
  nonce: number;
  expiryLedger: number;
}

export interface DecodedPacket {
  header: PacketHeader;
  headerBytes: Uint8Array;
  signature: Uint8Array;
  crc16: number;
  computedCrc16: number;
  crcValid: boolean;
  raw: Uint8Array;
  fecProtected?: boolean;
  correctedBytes?: number;
  errorPositions?: number[];
}

// Pure TypeScript synchronous SHA-256 (works identically in Node.js and Browsers)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256(input: Uint8Array): Uint8Array {
  const len = input.length;
  const bitLen = BigInt(len) * 8n;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input, 0);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(paddedLen - 8, bitLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/**
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final XOR.
 */
export function crc16CcittFalse(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

export function encodeHeader(header: PacketHeader): Uint8Array {
  if (header.versionOp < 0 || header.versionOp > 0xff) {
    throw new RangeError(`Invalid versionOp: ${header.versionOp}`);
  }
  if (header.senderMuxId < 0n || header.senderMuxId > 0xffffffffffffffffn) {
    throw new RangeError(`Invalid senderMuxId: ${header.senderMuxId}`);
  }
  if (header.recipientMuxId < 0n || header.recipientMuxId > 0xffffffffffffffffn) {
    throw new RangeError(`Invalid recipientMuxId: ${header.recipientMuxId}`);
  }
  if (header.amountUnits < 0 || header.amountUnits > 0xffffffff) {
    throw new RangeError(`Invalid amountUnits: ${header.amountUnits}`);
  }
  if (header.nonce < 0 || header.nonce > 0xffff) {
    throw new RangeError(`Invalid nonce: ${header.nonce}`);
  }
  if (header.expiryLedger < 0 || header.expiryLedger > 0xffffffff) {
    throw new RangeError(`Invalid expiryLedger: ${header.expiryLedger}`);
  }

  const buf = new Uint8Array(HEADER_LENGTH);
  const view = new DataView(buf.buffer);
  view.setUint8(0, header.versionOp);
  view.setBigUint64(1, header.senderMuxId, false);
  view.setBigUint64(9, header.recipientMuxId, false);
  view.setUint32(17, header.amountUnits, false);
  view.setUint16(21, header.nonce, false);
  view.setUint32(23, header.expiryLedger, false);
  return buf;
}

export function decodeHeader(bytes: Uint8Array): PacketHeader {
  if (bytes.length < HEADER_LENGTH) {
    throw new Error(`Header too short: expected >= ${HEADER_LENGTH} bytes, got ${bytes.length}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    versionOp: view.getUint8(0),
    senderMuxId: view.getBigUint64(1, false),
    recipientMuxId: view.getBigUint64(9, false),
    amountUnits: view.getUint32(17, false),
    nonce: view.getUint16(21, false),
    expiryLedger: view.getUint32(23, false),
  };
}

export function computeNetworkId(networkPassphrase: string): Uint8Array {
  return sha256(new TextEncoder().encode(networkPassphrase));
}

/**
 * Canonical 32-byte digest matching contracts/chirplet_vault/src/codec.rs byte-for-byte:
 * SHA256(network_id[32] || contract_hash[32] || header[27])
 */
export function computeCanonicalDigest(
  networkPassphrase: string,
  contractHash: Uint8Array,
  headerBytes: Uint8Array
): Uint8Array {
  if (contractHash.length !== 32) {
    throw new Error(`contractHash must be 32 bytes, got ${contractHash.length}`);
  }
  if (headerBytes.length !== HEADER_LENGTH) {
    throw new Error(`headerBytes must be ${HEADER_LENGTH} bytes, got ${headerBytes.length}`);
  }

  const networkId = computeNetworkId(networkPassphrase);
  const preimage = new Uint8Array(32 + 32 + HEADER_LENGTH);
  preimage.set(networkId, 0);
  preimage.set(contractHash, 32);
  preimage.set(headerBytes, 64);
  return sha256(preimage);
}

/**
 * Canonical 32-byte withdrawal digest matching contracts/chirplet_vault/src/codec.rs::canonical_withdraw_digest:
 * SHA256(network_id[32] || contract_hash[32] || [0x12] || mux_id_be[8] || amount_i128_be[16] || nonce_be[4] || expiry_be[4] || dest_xdr)
 */
export function computeCanonicalWithdrawDigest(
  networkPassphrase: string,
  contractHash: Uint8Array,
  muxId: bigint,
  amountStroops: bigint,
  nonce: number,
  expiryLedger: number,
  destinationXdrBytes: Uint8Array
): Uint8Array {
  if (contractHash.length !== 32) {
    throw new Error(`contractHash must be 32 bytes, got ${contractHash.length}`);
  }
  if (amountStroops <= 0n) {
    throw new RangeError("amountStroops must be positive");
  }

  const networkId = computeNetworkId(networkPassphrase);
  const fixedLen = 32 + 32 + 1 + 8 + 16 + 4 + 4;
  const preimage = new Uint8Array(fixedLen + destinationXdrBytes.length);
  const view = new DataView(preimage.buffer);

  preimage.set(networkId, 0);
  preimage.set(contractHash, 32);
  view.setUint8(64, OP_WITHDRAW);
  view.setBigUint64(65, muxId, false);
  // i128 big-endian (16 bytes)
  const high64 = (amountStroops >> 64n) & 0xffffffffffffffffn;
  const low64 = amountStroops & 0xffffffffffffffffn;
  view.setBigUint64(73, high64, false);
  view.setBigUint64(81, low64, false);
  view.setUint32(89, nonce, false);
  view.setUint32(93, expiryLedger, false);
  preimage.set(destinationXdrBytes, fixedLen);

  return sha256(preimage);
}

export function packPacket(header: PacketHeader, signature: Uint8Array): Uint8Array {
  if (signature.length !== SIGNATURE_LENGTH) {
    throw new Error(`Signature must be ${SIGNATURE_LENGTH} bytes, got ${signature.length}`);
  }

  const packet = new Uint8Array(PACKET_LENGTH);
  const headerBytes = encodeHeader(header);
  packet.set(headerBytes, 0);
  packet.set(signature, HEADER_LENGTH);

  const crc = crc16CcittFalse(packet.subarray(0, 91));
  packet[91] = (crc >>> 8) & 0xff;
  packet[92] = crc & 0xff;
  return packet;
}

export function inspectPacket(bytes: Uint8Array): DecodedPacket {
  let payload93 = bytes;
  let fecProtected = false;
  let correctedBytes = 0;
  let errorPositions: number[] = [];

  if (bytes.length === RS_PACKET_LENGTH) {
    fecProtected = true;
    try {
      const healed = rsDecode(bytes);
      payload93 = healed.data;
      correctedBytes = healed.correctedBytes;
      errorPositions = healed.errorPositions;
    } catch {
      // Uncorrectable (>8 corrupted bytes): fall back to raw data slice for inspection
      payload93 = bytes.subarray(0, PACKET_LENGTH);
    }
  } else if (bytes.length !== PACKET_LENGTH) {
    throw new Error(
      `Invalid packet length: expected ${PACKET_LENGTH} or ${RS_PACKET_LENGTH}, got ${bytes.length}`
    );
  }

  const headerBytes = payload93.slice(0, HEADER_LENGTH);
  const header = decodeHeader(headerBytes);
  const signature = payload93.slice(HEADER_LENGTH, HEADER_LENGTH + SIGNATURE_LENGTH);
  const crc16 = (payload93[91] << 8) | payload93[92];
  const computedCrc16 = crc16CcittFalse(payload93.subarray(0, 91));
  return {
    header,
    headerBytes,
    signature,
    crc16,
    computedCrc16,
    crcValid: crc16 === computedCrc16,
    raw: payload93.slice(),
    fecProtected,
    correctedBytes,
    errorPositions,
  };
}

export function unpackPacket(bytes: Uint8Array): DecodedPacket {
  if (bytes.length === RS_PACKET_LENGTH) {
    const healed = rsDecode(bytes);
    const decoded = inspectPacket(healed.data);
    if (!decoded.crcValid) {
      throw new Error(
        `CRC-16 mismatch after RS decode: packet=0x${decoded.crc16.toString(16).padStart(4, "0")}, computed=0x${decoded.computedCrc16.toString(16).padStart(4, "0")}`
      );
    }
    return {
      ...decoded,
      fecProtected: true,
      correctedBytes: healed.correctedBytes,
      errorPositions: healed.errorPositions,
    };
  }

  const decoded = inspectPacket(bytes);
  if (!decoded.crcValid) {
    throw new Error(
      `CRC-16 mismatch: packet=0x${decoded.crc16.toString(16).padStart(4, "0")}, computed=0x${decoded.computedCrc16.toString(16).padStart(4, "0")}`
    );
  }
  return {
    ...decoded,
    fecProtected: false,
    correctedBytes: 0,
    errorPositions: [],
  };
}

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) {
  B64URL_LOOKUP[B64URL_ALPHABET.charCodeAt(i)] = i;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63] +
      B64URL_ALPHABET[n & 63];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

export function base64UrlToBytes(str: string): Uint8Array {
  const clean = str.replace(/=+$/, "");
  const rem = clean.length % 4;
  if (rem === 1) {
    throw new Error("Invalid base64url string length");
  }
  const byteLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : -1;

    const v0 = c0 < 128 ? B64URL_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? B64URL_LOOKUP[c1] : -1;
    const v2 = c2 === -1 ? 0 : c2 < 128 ? B64URL_LOOKUP[c2] : -1;
    const v3 = c3 === -1 ? 0 : c3 < 128 ? B64URL_LOOKUP[c3] : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error("Invalid character in base64url string");
    }

    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (n >>> 16) & 0xff;
    if (c2 !== -1 && outIdx < byteLen) out[outIdx++] = (n >>> 8) & 0xff;
    if (c3 !== -1 && outIdx < byteLen) out[outIdx++] = n & 0xff;
  }
  return out;
}

export function encodeSms(packet: Uint8Array, options?: { fec?: boolean }): string {
  if (packet.length === RS_PACKET_LENGTH) {
    return `${SMS_PREFIX}${bytesToBase64Url(packet)}`;
  }
  if (packet.length !== PACKET_LENGTH) {
    throw new Error(
      `SMS packet must be ${PACKET_LENGTH} (raw) or ${RS_PACKET_LENGTH} (RS-FEC) bytes, got ${packet.length}`
    );
  }
  const payload = options?.fec ? rsEncode(packet) : packet;
  return `${SMS_PREFIX}${bytesToBase64Url(payload)}`;
}

export function decodeSms(sms: string): DecodedPacket {
  const trimmed = sms.trim();
  if (!trimmed.startsWith(SMS_PREFIX)) {
    throw new Error(`Invalid SMS prefix: expected "${SMS_PREFIX}"`);
  }
  const encoded = trimmed.slice(SMS_PREFIX.length);
  const raw = base64UrlToBytes(encoded);
  return unpackPacket(raw);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "").replace(/\s+/g, "");
  if (clean.length % 2 !== 0) {
    throw new Error("Hex string must have even length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const val = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(val)) {
      throw new Error(`Invalid hex byte at offset ${i}`);
    }
    out[i] = val;
  }
  return out;
}

export function tokensToUnits(amountTokens: number | string): number {
  const num = typeof amountTokens === "string" ? Number.parseFloat(amountTokens) : amountTokens;
  if (!Number.isFinite(num) || num <= 0) {
    throw new RangeError(`Amount must be positive, got ${amountTokens}`);
  }
  const units = Math.round(num * UNITS_PER_TOKEN);
  if (units <= 0 || units > 0xffffffff) {
    throw new RangeError(`Scaled amount_units out of u32 range: ${units}`);
  }
  return units;
}

export function unitsToTokens(units: number): string {
  return (units / UNITS_PER_TOKEN).toFixed(3);
}

export function stroopsToTokens(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_TOKEN;
  const frac = (abs % STROOPS_PER_TOKEN).toString().padStart(7, "0").replace(/0+$/, "");
  const fracFormatted = frac.length < 2 ? frac.padEnd(2, "0") : frac;
  return `${negative ? "-" : ""}${whole.toString()}.${fracFormatted}`;
}
