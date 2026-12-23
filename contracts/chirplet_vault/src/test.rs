#![cfg(test)]

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, Bytes, BytesN, Env, MuxedAddress, Vec,
};

use crate::{
    codec::{
        canonical_intent_digest_raw, canonical_withdraw_digest, crc16_ccitt_false,
        extract_contract_hash, OP_INTERNAL_TRANSFER,
    },
    ChirpletVault, ChirpletVaultClient,
};

fn build_signed_packet(
    env: &Env,
    contract_id: &Address,
    signing_key: &SigningKey,
    sender_mux_id: u64,
    recipient_mux_id: u64,
    amount_units: u32,
    nonce: u16,
    expiry_ledger: u32,
) -> (Bytes, BytesN<64>) {
    let mut header = [0u8; 27];
    header[0] = OP_INTERNAL_TRANSFER;
    header[1..9].copy_from_slice(&sender_mux_id.to_be_bytes());
    header[9..17].copy_from_slice(&recipient_mux_id.to_be_bytes());
    header[17..21].copy_from_slice(&amount_units.to_be_bytes());
    header[21..23].copy_from_slice(&nonce.to_be_bytes());
    header[23..27].copy_from_slice(&expiry_ledger.to_be_bytes());

    let network_id = env.ledger().network_id().to_array();
    let contract_hash = extract_contract_hash(env, contract_id);
    let digest = canonical_intent_digest_raw(env, &network_id, &contract_hash, &header);

    let sig = signing_key.sign(&digest.to_array());
    let sig_bytes = sig.to_bytes();

    let mut packet = [0u8; 93];
    packet[0..27].copy_from_slice(&header);
    packet[27..91].copy_from_slice(&sig_bytes);
    let crc = crc16_ccitt_false(&packet[0..91]);
    packet[91..93].copy_from_slice(&crc.to_be_bytes());

    (
        Bytes::from_slice(env, &packet),
        BytesN::from_array(env, &sig_bytes),
    )
}

fn setup_vault<'a>() -> (
    Env,
    ChirpletVaultClient<'a>,
    Address,
    token::Client<'a>,
    token::StellarAssetClient<'a>,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let relayer = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_id = sac.address();
    let token_client = token::Client::new(&env, &token_id);
    let token_admin = token::StellarAssetClient::new(&env, &token_id);

    let contract_id = env.register(ChirpletVault, ());
    let client = ChirpletVaultClient::new(&env, &contract_id);
    client.initialize(&admin, &token_id);

    (
        env,
        client,
        contract_id,
        token_client,
        token_admin,
        admin,
        relayer,
    )
}

#[test]
fn test_crc16_vector() {
    assert_eq!(crc16_ccitt_false(b"123456789"), 0x29B1);
}

#[test]
fn test_canonical_digest_cross_language_vector() {
    let env = Env::default();
    let passphrase = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    let network_id = env.crypto().sha256(&passphrase).to_array();

    let mut contract_hash = [0u8; 32];
    for (i, b) in contract_hash.iter_mut().enumerate() {
        *b = (i as u8) + 1;
    }

    let mut header = [0u8; 27];
    header[0] = OP_INTERNAL_TRANSFER;
    header[1..9].copy_from_slice(&1001u64.to_be_bytes());
    header[9..17].copy_from_slice(&2002u64.to_be_bytes());
    header[17..21].copy_from_slice(&12500u32.to_be_bytes());
    header[21..23].copy_from_slice(&1u16.to_be_bytes());
    header[23..27].copy_from_slice(&1_000_000u32.to_be_bytes());

    let digest = canonical_intent_digest_raw(&env, &network_id, &contract_hash, &header);
    // Exact byte-for-byte parity checked against packages/protocol/src/packet.test.ts
    let expected: [u8; 32] = [
        0xb7, 0x33, 0x80, 0x46, 0xe6, 0x60, 0x45, 0xc7,
        0x1b, 0x8f, 0x6f, 0x28, 0x31, 0xd5, 0x8d, 0xe2,
        0x44, 0xec, 0xba, 0xd9, 0x40, 0x50, 0x52, 0xe0,
        0x18, 0x3a, 0xf4, 0xa3, 0xcd, 0x09, 0x82, 0x9d,
    ];
    assert_eq!(digest.to_array(), expected);
}

#[test]
fn test_muxed_deposit_and_execute_intent() {
    let (env, client, contract_id, token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[11u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    let bob_sk = SigningKey::from_bytes(&[22u8; 32]);
    let bob_pk = BytesN::from_array(&env, &bob_sk.verifying_key().to_bytes());

    client.register_subaccount(&1001, &alice_pk);
    client.register_subaccount(&2002, &bob_pk);

    assert_eq!(client.get_pubkey(&1001), Some(alice_pk));

    // Mint 500.0 tokens to admin and deposit 250.0 into Alice's W... MuxedAddress
    let alice_muxed: MuxedAddress = client.get_muxed_address(&1001);
    assert_eq!(alice_muxed.id(), Some(1001));

    token_admin.mint(&admin, &5_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &2_500_000_000);
    assert_eq!(client.get_balance(&1001), 2_500_000_000);

    // Execute 12.500 token intent (12_500 units = 125_000_000 stroops)
    let (payload, sig) = build_signed_packet(
        &env,
        &contract_id,
        &alice_sk,
        1001,
        2002,
        12_500,
        1,
        1000,
    );
    let credited = client.execute_intent(&relayer, &payload, &sig);
    assert_eq!(credited, 125_000_000 - 10_000);
    assert_eq!(client.get_balance(&1001), 2_500_000_000 - 125_000_000);
    assert_eq!(client.get_balance(&2002), 125_000_000 - 10_000);
    assert_eq!(client.get_nonce(&1001), 1);
    assert_eq!(token_client.balance(&relayer), 10_000);
}

#[test]
#[should_panic]
fn test_replay_protection_rejects_duplicate_nonce() {
    let (env, client, contract_id, _token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[33u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let (payload, sig) = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 1000, 1, 1000);
    client.execute_intent(&relayer, &payload, &sig);
    // Replay same nonce=1 must fail
    client.execute_intent(&relayer, &payload, &sig);
}

#[test]
#[should_panic]
fn test_expired_intent_rejected() {
    let (env, client, contract_id, _token_client, token_admin, admin, relayer) = setup_vault();
    env.ledger().set_sequence_number(500);

    let alice_sk = SigningKey::from_bytes(&[44u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let (payload, sig) = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 1000, 1, 499);
    client.execute_intent(&relayer, &payload, &sig);
}

#[test]
#[should_panic]
fn test_bad_signature_rejected() {
    let (env, client, contract_id, _token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[55u8; 32]);
    let attacker_sk = SigningKey::from_bytes(&[99u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let (payload, sig) = build_signed_packet(&env, &contract_id, &attacker_sk, 1001, 2002, 1000, 1, 1000);
    client.execute_intent(&relayer, &payload, &sig);
}

#[test]
fn test_withdraw_to_destination_address() {
    let (env, client, contract_id, token_client, token_admin, admin, _relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[66u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let destination = Address::generate(&env);
    let withdraw_amount = 300_000_000i128;
    let nonce = 1u32;
    let expiry_ledger = 1000u32;

    let digest = env.as_contract(&contract_id, || {
        canonical_withdraw_digest(&env, 1001, &destination, withdraw_amount, nonce, expiry_ledger)
    });
    let sig = alice_sk.sign(&digest.to_array());
    let sig_n = BytesN::from_array(&env, &sig.to_bytes());

    client.withdraw(&1001, &destination, &withdraw_amount, &nonce, &expiry_ledger, &sig_n);

    assert_eq!(client.get_balance(&1001), 700_000_000);
    assert_eq!(client.get_nonce(&1001), 1);
    assert_eq!(token_client.balance(&destination), withdraw_amount);
}

#[test]
fn test_execute_batch_three_sequential_payments() {
    let (env, client, contract_id, token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[77u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    let bob_sk = SigningKey::from_bytes(&[88u8; 32]);
    let bob_pk = BytesN::from_array(&env, &bob_sk.verifying_key().to_bytes());

    client.register_subaccount(&1001, &alice_pk);
    client.register_subaccount(&2002, &bob_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &2_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &2_000_000_000);

    let i1 = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 5_000, 1, 1000);
    let i2 = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 7_500, 2, 1000);
    let i3 = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 2_500, 3, 1000);

    let mut batch = Vec::new(&env);
    batch.push_back(i1);
    batch.push_back(i2);
    batch.push_back(i3);

    let total_credited = client.execute_batch(&relayer, &batch);
    // 50_000_000 + 75_000_000 + 25_000_000 = 150_000_000 minus 3 * 10_000 relayer fees
    assert_eq!(total_credited, 150_000_000 - 30_000);
    assert_eq!(client.get_balance(&1001), 2_000_000_000 - 150_000_000);
    assert_eq!(client.get_balance(&2002), 150_000_000 - 30_000);
    assert_eq!(client.get_nonce(&1001), 3);
    assert_eq!(token_client.balance(&relayer), 30_000);
}

#[test]
#[should_panic]
fn test_execute_batch_reverts_on_stale_nonce() {
    let (env, client, contract_id, _token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[71u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let i1 = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 1_000, 1, 1000);
    // Stale/duplicate nonce 1 in second slot must revert the entire batch
    let i2_bad = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 1_000, 1, 1000);

    let mut batch = Vec::new(&env);
    batch.push_back(i1);
    batch.push_back(i2_bad);
    client.execute_batch(&relayer, &batch);
}

#[test]
#[should_panic]
fn test_execute_batch_reverts_on_invalid_signature() {
    let (env, client, contract_id, _token_client, token_admin, admin, relayer) = setup_vault();

    let alice_sk = SigningKey::from_bytes(&[72u8; 32]);
    let attacker_sk = SigningKey::from_bytes(&[92u8; 32]);
    let alice_pk = BytesN::from_array(&env, &alice_sk.verifying_key().to_bytes());
    client.register_subaccount(&1001, &alice_pk);

    let alice_muxed = client.get_muxed_address(&1001);
    token_admin.mint(&admin, &1_000_000_000);
    client.deposit_muxed(&admin, &alice_muxed, &1_000_000_000);

    let i1 = build_signed_packet(&env, &contract_id, &alice_sk, 1001, 2002, 1_000, 1, 1000);
    let i2_bad = build_signed_packet(&env, &contract_id, &attacker_sk, 1001, 2002, 1_000, 2, 1000);

    let mut batch = Vec::new(&env);
    batch.push_back(i1);
    batch.push_back(i2_bad);
    client.execute_batch(&relayer, &batch);
}
