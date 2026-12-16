use soroban_sdk::{xdr::ToXdr, Address, Bytes, BytesN, Env};

pub const PACKET_LENGTH: u32 = 93;
pub const HEADER_LENGTH: u32 = 27;
pub const OP_INTERNAL_TRANSFER: u8 = 0x11;
pub const OP_WITHDRAW: u8 = 0x12;
pub const STROOPS_PER_UNIT: i128 = 10_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntentHeader {
    pub version_op: u8,
    pub sender_mux_id: u64,
    pub recipient_mux_id: u64,
    pub amount_units: u32,
    pub nonce: u16,
    pub expiry_ledger: u32,
}

/// CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final XOR.
pub fn crc16_ccitt_false(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &byte in data {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

/// Verifies the trailing 2-byte big-endian CRC-16/CCITT-FALSE over payload[0..91].
pub fn verify_packet_crc(payload: &Bytes) -> bool {
    if payload.len() != PACKET_LENGTH {
        return false;
    }
    let mut buf = [0u8; 93];
    payload.copy_into_slice(&mut buf);
    let computed = crc16_ccitt_false(&buf[0..91]);
    let expected = u16::from_be_bytes([buf[91], buf[92]]);
    computed == expected
}

/// Unpacks the 27-byte big-endian header from the start of a Chirplet payload.
pub fn unpack_header(payload: &Bytes) -> Option<IntentHeader> {
    if payload.len() < HEADER_LENGTH {
        return None;
    }
    let mut hdr = [0u8; 27];
    payload.slice(0..HEADER_LENGTH).copy_into_slice(&mut hdr);

    let version_op = hdr[0];
    let sender_mux_id = u64::from_be_bytes([
        hdr[1], hdr[2], hdr[3], hdr[4], hdr[5], hdr[6], hdr[7], hdr[8],
    ]);
    let recipient_mux_id = u64::from_be_bytes([
        hdr[9], hdr[10], hdr[11], hdr[12], hdr[13], hdr[14], hdr[15], hdr[16],
    ]);
    let amount_units = u32::from_be_bytes([hdr[17], hdr[18], hdr[19], hdr[20]]);
    let nonce = u16::from_be_bytes([hdr[21], hdr[22]]);
    let expiry_ledger = u32::from_be_bytes([hdr[23], hdr[24], hdr[25], hdr[26]]);

    Some(IntentHeader {
        version_op,
        sender_mux_id,
        recipient_mux_id,
        amount_units,
        nonce,
        expiry_ledger,
    })
}

/// Extracts the raw 32-byte ContractId hash from a Soroban contract Address.
/// Address::to_xdr encodes ScVal::Address(ScAddress::Contract(Hash(32))),
/// whose trailing 32 bytes are the raw ContractId hash matching StrKey.decodeContract.
pub fn extract_contract_hash(env: &Env, contract_addr: &Address) -> [u8; 32] {
    let xdr = contract_addr.to_xdr(env);
    let len = xdr.len();
    let mut hash = [0u8; 32];
    xdr.slice((len - 32)..len).copy_into_slice(&mut hash);
    hash
}

/// Computes canonical 32-byte digest from raw slices:
/// SHA256(network_id[32] || contract_hash[32] || header[27])
pub fn canonical_intent_digest_raw(
    env: &Env,
    network_id: &[u8; 32],
    contract_hash: &[u8; 32],
    header: &[u8; 27],
) -> BytesN<32> {
    let mut preimage = [0u8; 91];
    preimage[0..32].copy_from_slice(network_id);
    preimage[32..64].copy_from_slice(contract_hash);
    preimage[64..91].copy_from_slice(header);
    let preimage_bytes = Bytes::from_slice(env, &preimage);
    env.crypto().sha256(&preimage_bytes).into()
}

/// Computes canonical 32-byte transfer intent digest using the active ledger network_id
/// and current contract address.
pub fn canonical_intent_digest(env: &Env, payload: &Bytes) -> BytesN<32> {
    let network_id = env.ledger().network_id().to_array();
    let contract_hash = extract_contract_hash(env, &env.current_contract_address());
    let mut header = [0u8; 27];
    payload.slice(0..HEADER_LENGTH).copy_into_slice(&mut header);
    canonical_intent_digest_raw(env, &network_id, &contract_hash, &header)
}

/// Computes canonical 32-byte withdrawal digest:
/// SHA256(network_id[32] || contract_hash[32] || [0x12] || mux_id_be[8] || amount_be[16] || nonce_be[4] || expiry_be[4] || dest_xdr)
pub fn canonical_withdraw_digest(
    env: &Env,
    mux_id: u64,
    destination: &Address,
    amount: i128,
    nonce: u32,
    expiry_ledger: u32,
) -> BytesN<32> {
    let network_id = env.ledger().network_id().to_array();
    let contract_hash = extract_contract_hash(env, &env.current_contract_address());

    let mut preimage = Bytes::new(env);
    preimage.extend_from_slice(&network_id);
    preimage.extend_from_slice(&contract_hash);
    preimage.extend_from_slice(&[OP_WITHDRAW]);
    preimage.extend_from_slice(&mux_id.to_be_bytes());
    preimage.extend_from_slice(&amount.to_be_bytes());
    preimage.extend_from_slice(&nonce.to_be_bytes());
    preimage.extend_from_slice(&expiry_ledger.to_be_bytes());
    preimage.append(&destination.to_xdr(env));

    env.crypto().sha256(&preimage).into()
}

/// CRC-16/XMODEM (poly 0x1021, init 0x0000) used by Stellar StrKey checksums.
fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0x0000;
    for &byte in data {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

/// Encodes a CAP-0084 Muxed Contract Address (`W...`, 69 ASCII bytes) in `no_std`:
/// Base32(0xB0 || contract_hash[32] || mux_id_be[8] || crc16_xmodem_le[2]).
pub fn encode_muxed_contract_strkey(contract_hash: &[u8; 32], mux_id: u64) -> [u8; 69] {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const VERSION_MUXED_CONTRACT: u8 = 22 << 3; // 0xB0 -> 'W'

    let mut raw = [0u8; 43];
    raw[0] = VERSION_MUXED_CONTRACT;
    raw[1..33].copy_from_slice(contract_hash);
    raw[33..41].copy_from_slice(&mux_id.to_be_bytes());
    let crc = crc16_xmodem(&raw[0..41]);
    raw[41..43].copy_from_slice(&crc.to_le_bytes());

    let mut out = [0u8; 69];
    let mut bit_buf: u32 = 0;
    let mut bits_left: u32 = 0;
    let mut out_idx: usize = 0;

    for &b in raw.iter() {
        bit_buf = (bit_buf << 8) | (b as u32);
        bits_left += 8;
        while bits_left >= 5 {
            bits_left -= 5;
            out[out_idx] = ALPHABET[((bit_buf >> bits_left) & 0x1F) as usize];
            out_idx += 1;
        }
    }
    if bits_left > 0 {
        out[out_idx] = ALPHABET[((bit_buf << (5 - bits_left)) & 0x1F) as usize];
    }
    out
}
