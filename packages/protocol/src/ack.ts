import { crc16CcittFalse, hexToBytes, bytesToHex } from "./packet.js";

export const ACK_LENGTH = 14;
export const ACK_MAGIC = 0xac;
export const ACK_STATUS_SETTLED = 0x01;
export const ACK_STATUS_REJECTED = 0x02;

export interface AcousticAck {
  magic: number;
  status: number;
  nonce: number;
  txHashPrefix: Uint8Array; // 8 bytes
  txHashPrefixHex: string;
  crc16: number;
  crcValid: boolean;
  raw: Uint8Array;
}

/**
 * Packs a compact 14-byte big-endian Two-Way Acoustic ACK frame:
 * [0] magic (0xAC) | [1] status (0x01 settled, 0x02 rejected) | [2..4] nonce (u16 BE)
 * [4..12] tx_hash_prefix (8 bytes) | [12..14] CRC-16/CCITT-FALSE over bytes 0..12
 */
export function packAck(params: {
  status: number;
  nonce: number;
  txHashPrefix: Uint8Array | string;
}): Uint8Array {
  if (params.status !== ACK_STATUS_SETTLED && params.status !== ACK_STATUS_REJECTED) {
    throw new RangeError(`Invalid ACK status: ${params.status}`);
  }
  if (params.nonce < 0 || params.nonce > 0xffff) {
    throw new RangeError(`Invalid ACK nonce: ${params.nonce}`);
  }

  const prefixBytes =
    typeof params.txHashPrefix === "string"
      ? hexToBytes(params.txHashPrefix).subarray(0, 8)
      : params.txHashPrefix.subarray(0, 8);

  if (prefixBytes.length < 8) {
    throw new Error(`txHashPrefix must provide at least 8 bytes, got ${prefixBytes.length}`);
  }

  const buf = new Uint8Array(ACK_LENGTH);
  buf[0] = ACK_MAGIC;
  buf[1] = params.status;
  buf[2] = (params.nonce >>> 8) & 0xff;
  buf[3] = params.nonce & 0xff;
  buf.set(prefixBytes, 4);

  const crc = crc16CcittFalse(buf.subarray(0, 12));
  buf[12] = (crc >>> 8) & 0xff;
  buf[13] = crc & 0xff;
  return buf;
}

export function inspectAck(bytes: Uint8Array): AcousticAck {
  if (bytes.length !== ACK_LENGTH) {
    throw new Error(`Invalid ACK length: expected ${ACK_LENGTH}, got ${bytes.length}`);
  }
  const magic = bytes[0];
  const status = bytes[1];
  const nonce = (bytes[2] << 8) | bytes[3];
  const txHashPrefix = bytes.slice(4, 12);
  const crc16 = (bytes[12] << 8) | bytes[13];
  const computed = crc16CcittFalse(bytes.subarray(0, 12));
  return {
    magic,
    status,
    nonce,
    txHashPrefix,
    txHashPrefixHex: bytesToHex(txHashPrefix),
    crc16,
    crcValid: magic === ACK_MAGIC && crc16 === computed,
    raw: bytes.slice(),
  };
}

export function unpackAck(bytes: Uint8Array): AcousticAck {
  const ack = inspectAck(bytes);
  if (ack.magic !== ACK_MAGIC) {
    throw new Error(`Invalid ACK magic: expected 0xac, got 0x${ack.magic.toString(16)}`);
  }
  if (!ack.crcValid) {
    throw new Error(`ACK CRC-16 mismatch: 0x${ack.crc16.toString(16).padStart(4, "0")}`);
  }
  return ack;
}
