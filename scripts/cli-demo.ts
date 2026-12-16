import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  OP_INTERNAL_TRANSFER,
  bytesToHex,
  computeCanonicalDigest,
  demodulateFsk,
  encodeHeader,
  encodeSms,
  modulateFsk,
  packPacket,
  stroopsToTokens,
  tokensToUnits,
  unpackPacket,
} from "../packages/protocol/src/index.js";
import { runSetupTestnet } from "./setup-testnet.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");

async function readContractView<T>(
  server: rpc.Server,
  sourcePubKey: string,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<T> {
  const account = await server.getAccount(sourcePubKey);
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation error (${method}): ${sim.error}`);
  }
  if (!sim.result) {
    throw new Error(`No result from view call (${method})`);
  }
  return scValToNative(sim.result.retval) as T;
}

async function main() {
  if (fs.existsSync(ENV_PATH)) {
    dotenv.config({ path: ENV_PATH });
  }

  if (
    !process.env.NEXT_PUBLIC_VAULT_CONTRACT_ID ||
    !process.env.RELAYER_SECRET_KEY ||
    !process.env.DEMO_ALICE_SECRET_KEY
  ) {
    console.log("Missing Testnet deployment in .env — running automated setup first...\n");
    const vars = await runSetupTestnet();
    Object.assign(process.env, vars);
    console.log("");
  }

  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
  const networkPassphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
  const vaultContractId = process.env.NEXT_PUBLIC_VAULT_CONTRACT_ID!;
  const relayer = Keypair.fromSecret(process.env.RELAYER_SECRET_KEY!);
  const alice = Keypair.fromSecret(process.env.DEMO_ALICE_SECRET_KEY!);
  const aliceMuxId = BigInt(process.env.DEMO_ALICE_MUX_ID || "1001");
  const bobMuxId = BigInt(process.env.DEMO_BOB_MUX_ID || "2002");

  const server = new rpc.Server(rpcUrl);

  console.log("=== Chirplet (STL1) End-to-End Testnet Demo ===");
  console.log(`Vault Contract: ${vaultContractId}`);
  console.log(`Relayer:        ${relayer.publicKey()}`);

  const latestLedger = await server.getLatestLedger();
  const aliceBalBefore = BigInt(
    await readContractView<bigint | number>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_balance",
      [nativeToScVal(aliceMuxId, { type: "u64" })]
    )
  );
  const bobBalBefore = BigInt(
    await readContractView<bigint | number>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_balance",
      [nativeToScVal(bobMuxId, { type: "u64" })]
    )
  );
  const currentNonce = Number(
    await readContractView<number | bigint>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_nonce",
      [nativeToScVal(aliceMuxId, { type: "u64" })]
    )
  );

  console.log(`\n[Pre-Settlement Balances (Ledger #${latestLedger.sequence})]`);
  console.log(`  Alice (mux_id=${aliceMuxId}): ${stroopsToTokens(aliceBalBefore)} CHIRP (nonce=${currentNonce})`);
  console.log(`  Bob   (mux_id=${bobMuxId}):   ${stroopsToTokens(bobBalBefore)} CHIRP`);

  // Step 1: Offline phone signs a 93-byte binary payment intent (12.50 CHIRP)
  const nextNonce = currentNonce + 1;
  const expiryLedger = latestLedger.sequence + 500;
  const amountTokens = 12.5;
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: aliceMuxId,
    recipientMuxId: bobMuxId,
    amountUnits: tokensToUnits(amountTokens),
    nonce: nextNonce,
    expiryLedger,
  };
  const headerBytes = encodeHeader(header);
  const contractHash = new Uint8Array(StrKey.decodeContract(vaultContractId));
  const digest = computeCanonicalDigest(networkPassphrase, contractHash, headerBytes);
  const signature = new Uint8Array(alice.sign(Buffer.from(digest)));
  const packet = packPacket(header, signature);

  const smsPayload = encodeSms(packet);
  console.log(`\n[Offline Phone -> Encoded Transports]`);
  console.log(`  Packet size:  ${packet.length} bytes`);
  console.log(`  Digest:       ${bytesToHex(digest)}`);
  console.log(`  Single SMS (${smsPayload.length} chars): ${smsPayload}`);

  // Step 2: Modulate 93 bytes into 44.1 kHz PCM FSK audio (1200/1800 Hz, 150 bps)
  const pcm = modulateFsk(packet, { sampleRate: 44100 });
  const durationSec = (pcm.length / 44100).toFixed(2);
  console.log(`  FSK Waveform: ${pcm.length} samples (${durationSec}s @ 44.1 kHz, 1200/1800 Hz, 150 bps)`);

  // Step 3: Relay demodulates PCM audio -> verifies CRC-16 locally
  const demod = demodulateFsk(pcm, { sampleRate: 44100 });
  if (!demod) {
    throw new Error("FSK demodulation failed!");
  }
  const verified = unpackPacket(demod.packet);
  console.log(
    `\n[Online Relay -> Acoustic Demodulation & CRC-16 Gate]`
  );
  console.log(
    `  Recovered ${demod.packet.length} bytes (SNR ~${demod.snrDb.toFixed(1)} dB), CRC-16: 0x${verified.crc16
      .toString(16)
      .padStart(4, "0")} (VALID)`
  );

  // Step 4: Submit execute_intent to Stellar Testnet
  console.log(`\n[Online Relay -> Submitting execute_intent to Stellar Testnet]`);
  const relayerAccount = await server.getAccount(relayer.publicKey());
  const contract = new Contract(vaultContractId);
  const tx = new TransactionBuilder(relayerAccount, {
    fee: "100000",
    networkPassphrase,
  })
    .addOperation(
      contract.call(
        "execute_intent",
        new Address(relayer.publicKey()).toScVal(),
        nativeToScVal(Buffer.from(verified.raw), { type: "bytes" }),
        nativeToScVal(Buffer.from(verified.signature), { type: "bytes" })
      )
    )
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(relayer);
  const sendRes = await server.sendTransaction(prepared);
  if (sendRes.status === "ERROR") {
    throw new Error(
      `execute_intent rejected: ${JSON.stringify(sendRes.errorResult?.toXDR("base64"))}`
    );
  }

  let confirmed = false;
  for (let i = 0; i < 40; i++) {
    const status = await server.getTransaction(sendRes.hash);
    if (status.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      confirmed = true;
      break;
    }
    if (status.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`execute_intent FAILED on-chain: ${sendRes.hash}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (!confirmed) {
    throw new Error(`Timed out confirming tx ${sendRes.hash}`);
  }

  const aliceBalAfter = BigInt(
    await readContractView<bigint | number>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_balance",
      [nativeToScVal(aliceMuxId, { type: "u64" })]
    )
  );
  const bobBalAfter = BigInt(
    await readContractView<bigint | number>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_balance",
      [nativeToScVal(bobMuxId, { type: "u64" })]
    )
  );

  console.log(`\n[Confirmed On-Chain Settlement]`);
  console.log(`  Tx Hash:      ${sendRes.hash}`);
  console.log(`  Stellar Expert: https://stellar.expert/explorer/testnet/tx/${sendRes.hash}`);
  console.log(`  Alice (mux_id=${aliceMuxId}): ${stroopsToTokens(aliceBalAfter)} CHIRP`);
  console.log(`  Bob   (mux_id=${bobMuxId}):   ${stroopsToTokens(bobBalAfter)} CHIRP (incl. -0.001 relayer fee)`);
  console.log("\nDemo completed successfully.");
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
