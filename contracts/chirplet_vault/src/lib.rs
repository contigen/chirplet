#![no_std]

pub mod codec;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env, MuxedAddress, Vec,
};

use crate::codec::{
    canonical_intent_digest, canonical_withdraw_digest, encode_muxed_contract_strkey,
    extract_contract_hash, unpack_header, verify_packet_crc, OP_INTERNAL_TRANSFER, PACKET_LENGTH,
    STROOPS_PER_UNIT,
};

const RELAYER_FEE_STROOPS: i128 = 10_000;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Admin,
    Token,
    SubAccountKey(u64),
    Balance(u64),
    Nonce(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidMuxId = 3,
    SubAccountExists = 4,
    SubAccountNotFound = 5,
    InvalidAmount = 6,
    InvalidPayloadLength = 7,
    InvalidCrc = 8,
    UnsupportedOp = 9,
    IntentExpired = 10,
    InvalidNonce = 11,
    InsufficientBalance = 12,
    SignatureMismatch = 13,
    EmptyBatch = 14,
}

#[contractevent(topics = ["chirplet", "settled"])]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntentSettledEvent {
    pub sender_mux_id: u64,
    pub recipient_mux_id: u64,
    pub amount_stroops: i128,
    pub relayer_fee: i128,
    pub nonce: u32,
    pub relayer: Address,
}

#[contractevent(topics = ["chirplet", "batch_settled"])]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchSettledEvent {
    pub count: u32,
    pub total_settled_stroops: i128,
    pub relayer: Address,
}

#[contract]
pub struct ChirpletVault;

#[contractimpl]
impl ChirpletVault {
    pub fn initialize(env: Env, admin: Address, token: Address) -> Result<(), VaultError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(VaultError::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        Ok(())
    }

    pub fn register_subaccount(
        env: Env,
        mux_id: u64,
        pubkey: BytesN<32>,
    ) -> Result<(), VaultError> {
        if mux_id == 0 {
            return Err(VaultError::InvalidMuxId);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::SubAccountKey(mux_id))
        {
            return Err(VaultError::SubAccountExists);
        }
        env.storage()
            .persistent()
            .set(&DataKey::SubAccountKey(mux_id), &pubkey);
        env.storage()
            .persistent()
            .set(&DataKey::Balance(mux_id), &0i128);
        env.storage()
            .persistent()
            .set(&DataKey::Nonce(mux_id), &0u32);
        Ok(())
    }

    pub fn deposit_muxed(
        env: Env,
        from: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), VaultError> {
        from.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        let mux_id = to.id().ok_or(VaultError::InvalidMuxId)?;
        if mux_id == 0 {
            return Err(VaultError::InvalidMuxId);
        }

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(VaultError::NotInitialized)?;
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&from, &env.current_contract_address(), &amount);

        let current_bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Balance(mux_id))
            .unwrap_or(0);
        let new_bal = current_bal
            .checked_add(amount)
            .ok_or(VaultError::InvalidAmount)?;
        env.storage()
            .persistent()
            .set(&DataKey::Balance(mux_id), &new_bal);
        Ok(())
    }

    pub fn execute_intent(
        env: Env,
        relayer: Address,
        payload: Bytes,
        signature: BytesN<64>,
    ) -> Result<i128, VaultError> {
        Self::settle_single_intent(&env, &relayer, &payload, &signature)
    }

    pub fn execute_batch(
        env: Env,
        relayer: Address,
        intents: Vec<(Bytes, BytesN<64>)>,
    ) -> Result<i128, VaultError> {
        let count = intents.len();
        if count == 0 {
            return Err(VaultError::EmptyBatch);
        }

        let mut total_settled_stroops: i128 = 0;
        for (payload, signature) in intents.iter() {
            let credited = Self::settle_single_intent(&env, &relayer, &payload, &signature)?;
            total_settled_stroops = total_settled_stroops
                .checked_add(credited)
                .ok_or(VaultError::InvalidAmount)?;
        }

        BatchSettledEvent {
            count,
            total_settled_stroops,
            relayer,
        }
        .publish(&env);

        Ok(total_settled_stroops)
    }

    fn settle_single_intent(
        env: &Env,
        relayer: &Address,
        payload: &Bytes,
        signature: &BytesN<64>,
    ) -> Result<i128, VaultError> {
        if payload.len() != PACKET_LENGTH {
            return Err(VaultError::InvalidPayloadLength);
        }
        if !verify_packet_crc(payload) {
            return Err(VaultError::InvalidCrc);
        }

        let header = unpack_header(payload).ok_or(VaultError::InvalidPayloadLength)?;
        if header.version_op != OP_INTERNAL_TRANSFER {
            return Err(VaultError::UnsupportedOp);
        }
        if header.sender_mux_id == 0 || header.recipient_mux_id == 0 {
            return Err(VaultError::InvalidMuxId);
        }
        if header.amount_units == 0 {
            return Err(VaultError::InvalidAmount);
        }

        // Verify signature embedded in payload matches explicit signature arg
        let mut payload_sig = [0u8; 64];
        payload.slice(27..91).copy_into_slice(&mut payload_sig);
        if payload_sig != signature.to_array() {
            return Err(VaultError::SignatureMismatch);
        }

        // Verify expiry and monotonic nonce
        if env.ledger().sequence() > header.expiry_ledger {
            return Err(VaultError::IntentExpired);
        }
        let current_nonce: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::Nonce(header.sender_mux_id))
            .unwrap_or(0);
        let expected_nonce = current_nonce
            .checked_add(1)
            .ok_or(VaultError::InvalidNonce)?;
        if (header.nonce as u32) != expected_nonce {
            return Err(VaultError::InvalidNonce);
        }

        // Verify Ed25519 signature over canonical 32-byte SHA-256 digest
        let pubkey: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::SubAccountKey(header.sender_mux_id))
            .ok_or(VaultError::SubAccountNotFound)?;
        let digest = canonical_intent_digest(env, payload);
        let digest_bytes = Bytes::from_slice(env, &digest.to_array());
        env.crypto()
            .ed25519_verify(&pubkey, &digest_bytes, signature);

        // Compute amounts and update sub-account balances
        let amount_stroops = (header.amount_units as i128) * STROOPS_PER_UNIT;
        let sender_bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Balance(header.sender_mux_id))
            .unwrap_or(0);
        if sender_bal < amount_stroops {
            return Err(VaultError::InsufficientBalance);
        }

        let relayer_fee = if amount_stroops > RELAYER_FEE_STROOPS {
            RELAYER_FEE_STROOPS
        } else {
            0
        };
        let recipient_credit = amount_stroops - relayer_fee;

        let new_sender_bal = sender_bal - amount_stroops;
        env.storage()
            .persistent()
            .set(&DataKey::Balance(header.sender_mux_id), &new_sender_bal);

        let recipient_bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Balance(header.recipient_mux_id))
            .unwrap_or(0);
        let new_recipient_bal = recipient_bal
            .checked_add(recipient_credit)
            .ok_or(VaultError::InvalidAmount)?;
        env.storage().persistent().set(
            &DataKey::Balance(header.recipient_mux_id),
            &new_recipient_bal,
        );

        env.storage()
            .persistent()
            .set(&DataKey::Nonce(header.sender_mux_id), &expected_nonce);

        if relayer_fee > 0 {
            let token_addr: Address = env
                .storage()
                .instance()
                .get(&DataKey::Token)
                .ok_or(VaultError::NotInitialized)?;
            let token_client = token::Client::new(env, &token_addr);
            token_client.transfer(&env.current_contract_address(), relayer, &relayer_fee);
        }

        IntentSettledEvent {
            sender_mux_id: header.sender_mux_id,
            recipient_mux_id: header.recipient_mux_id,
            amount_stroops,
            relayer_fee,
            nonce: expected_nonce,
            relayer: relayer.clone(),
        }
        .publish(env);

        Ok(recipient_credit)
    }

    pub fn withdraw(
        env: Env,
        mux_id: u64,
        destination: Address,
        amount: i128,
        nonce: u32,
        expiry_ledger: u32,
        signature: BytesN<64>,
    ) -> Result<(), VaultError> {
        if mux_id == 0 {
            return Err(VaultError::InvalidMuxId);
        }
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if env.ledger().sequence() > expiry_ledger {
            return Err(VaultError::IntentExpired);
        }

        let current_nonce: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::Nonce(mux_id))
            .unwrap_or(0);
        let expected_nonce = current_nonce
            .checked_add(1)
            .ok_or(VaultError::InvalidNonce)?;
        if nonce != expected_nonce {
            return Err(VaultError::InvalidNonce);
        }

        let pubkey: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::SubAccountKey(mux_id))
            .ok_or(VaultError::SubAccountNotFound)?;
        let digest =
            canonical_withdraw_digest(&env, mux_id, &destination, amount, nonce, expiry_ledger);
        let digest_bytes = Bytes::from_slice(&env, &digest.to_array());
        env.crypto()
            .ed25519_verify(&pubkey, &digest_bytes, &signature);

        let bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Balance(mux_id))
            .unwrap_or(0);
        if bal < amount {
            return Err(VaultError::InsufficientBalance);
        }

        env.storage()
            .persistent()
            .set(&DataKey::Balance(mux_id), &(bal - amount));
        env.storage()
            .persistent()
            .set(&DataKey::Nonce(mux_id), &expected_nonce);

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(VaultError::NotInitialized)?;
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&env.current_contract_address(), &destination, &amount);

        Ok(())
    }

    pub fn get_muxed_address(env: Env, mux_id: u64) -> MuxedAddress {
        let contract_hash = extract_contract_hash(&env, &env.current_contract_address());
        let strkey = encode_muxed_contract_strkey(&contract_hash, mux_id);
        MuxedAddress::from_string_bytes(&Bytes::from_slice(&env, &strkey))
    }

    pub fn get_balance(env: Env, mux_id: u64) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(mux_id))
            .unwrap_or(0)
    }

    pub fn get_nonce(env: Env, mux_id: u64) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::Nonce(mux_id))
            .unwrap_or(0)
    }

    pub fn get_pubkey(env: Env, mux_id: u64) -> Option<BytesN<32>> {
        env.storage()
            .persistent()
            .get(&DataKey::SubAccountKey(mux_id))
    }
}

#[cfg(test)]
mod test;
