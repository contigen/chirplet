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
  ACK_STATUS_SETTLED,
  OP_INTERNAL_TRANSFER,
  RS_MAX_ERRORS,
  bytesToHex,
  computeCanonicalDigest,
  demodulateAckFsk,
  demodulateFsk,
  encodeHeader,
  encodeSms,
  modulateAckFsk,
  modulateFsk,
  packAck,
  packPacket,
  rsEncode,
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

async function submitAndConfirm(
  server: rpc.Server,
  signer: Keypair,
  networkPassphrase: string,
  operation: xdr.Operation,
  label: string
): Promise<string> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const relayerAccount = await server.getAccount(signer.publicKey());
      const tx = new TransactionBuilder(relayerAccount, {
        fee: "100000",
        networkPassphrase,
      })
        .addOperation(operation)
        .setTimeout(60)
        .build();

      const prepared = await server.prepareTransaction(tx);
      prepared.sign(signer);
      const sendRes = await server.sendTransaction(prepared);
      if (sendRes.status === "ERROR") {
        throw new Error(
          `${label} rejected: ${JSON.stringify(sendRes.errorResult?.toXDR("base64"))}`
        );
      }

      for (let i = 0; i < 40; i++) {
        const status = await server.getTransaction(sendRes.hash);
        if (status.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          return sendRes.hash;
        }
        if (status.status === rpc.Api.GetTransactionStatus.FAILED) {
          throw new Error(`${label} FAILED on-chain: ${sendRes.hash}`);
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      throw new Error(`Timed out confirming ${label} tx ${sendRes.hash}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if ((msg.includes("-32004") || msg.includes("preflight queue full")) && attempt < 4) {
        console.log(`  [retry ${attempt}/4] ${label} hit transient RPC load, retrying...`);
        await new Promise((r) => setTimeout(r, 2000 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`${label} failed after retries`);
}

function buildSignedIntent(params: {
  sender: Keypair;
  senderMuxId: bigint;
  recipientMuxId: bigint;
  amountTokens: number;
  nonce: number;
  expiryLedger: number;
  networkPassphrase: string;
  contractHash: Uint8Array;
}) {
  const header = {
    versionOp: OP_INTERNAL_TRANSFER,
    senderMuxId: params.senderMuxId,
    recipientMuxId: params.recipientMuxId,
    amountUnits: tokensToUnits(params.amountTokens),
    nonce: params.nonce,
    expiryLedger: params.expiryLedger,
  };
  const headerBytes = encodeHeader(header);
  const digest = computeCanonicalDigest(params.networkPassphrase, params.contractHash, headerBytes);
  const signature = new Uint8Array(params.sender.sign(Buffer.from(digest)));
  const packet = packPacket(header, signature);
  return { packet, digest, header, signature };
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
  const contractHash = new Uint8Array(StrKey.decodeContract(vaultContractId));

  const server = new rpc.Server(rpcUrl);
  const contract = new Contract(vaultContractId);

  console.log("=== Chirplet V2 (STL1) End-to-End Testnet Demo ===");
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
  console.log(
    `  Alice (mux_id=${aliceMuxId}): ${stroopsToTokens(aliceBalBefore)} CHIRP (nonce=${currentNonce})`
  );
  console.log(`  Bob   (mux_id=${bobMuxId}):   ${stroopsToTokens(bobBalBefore)} CHIRP`);

  // ---------------------------------------------------------------------------
  // Phase 1: RS(109, 93) Self-Heal + FSK Audio + Live execute_intent + 14B ACK
  // ---------------------------------------------------------------------------
  const nonce1 = currentNonce + 1;
  const expiryLedger = latestLedger.sequence + 500;
  const intent1 = buildSignedIntent({
    sender: alice,
    senderMuxId: aliceMuxId,
    recipientMuxId: bobMuxId,
    amountTokens: 12.5,
    nonce: nonce1,
    expiryLedger,
    networkPassphrase,
    contractHash,
  });

  const smsRs = encodeSms(intent1.packet, { fec: true });
  const smsRaw = encodeSms(intent1.packet, { fec: false });
  const codeword109 = rsEncode(intent1.packet);

  // Deliberately corrupt 4 byte offsets inside the 109-byte RS codeword before FSK modulation
  const corruptedOffsets = [5, 19, 64, 102];
  const damagedCodeword = codeword109.slice();
  for (const pos of corruptedOffsets) {
    damagedCodeword[pos] ^= 0xa5;
  }

  console.log(`\n[Phase 1: Offline Phone -> RS(109,93) FEC + 4-Byte Corruption + FSK Chirp]`);
  console.log(`  Digest:           ${bytesToHex(intent1.digest)}`);
  console.log(`  RS-FEC SMS (${smsRs.length}c): ${smsRs}`);
  console.log(`  Raw SMS    (${smsRaw.length}c): ${smsRaw}`);
  console.log(`  Injected errors:  4 corrupted bytes at offsets [${corruptedOffsets.join(", ")}]`);

  const pcm = modulateFsk(damagedCodeword, { sampleRate: 44100 });
  const durationSec = (pcm.length / 44100).toFixed(2);
  console.log(
    `  FSK Waveform:     ${pcm.length} samples (${durationSec}s @ 44.1 kHz, 1200/1800 Hz, 150 bps, preamble 0xAA556D)`
  );

  const demod = demodulateFsk(pcm, { sampleRate: 44100 });
  if (!demod) {
    throw new Error("FSK demodulation failed!");
  }
  const verified = unpackPacket(demod.packet);
  console.log(`\n[Phase 1: Online Relay -> Goertzel Demodulation & RS(109,93) Self-Heal]`);
  console.log(
    `  Recovered:        ${demod.packet.length}B payload (SNR ~${demod.snrDb.toFixed(1)} dB)`
  );
  console.log(
    `  RS-FEC Healed:    ${demod.correctedBytes}/${RS_MAX_ERRORS} byte budget at offsets [${demod.errorPositions.join(", ")}]`
  );
  console.log(
    `  CRC-16/CCITT:     0x${verified.crc16.toString(16).padStart(4, "0")} (VALID)`
  );

  console.log(`\n[Phase 1: Submitting Healed Intent via execute_intent on Stellar Testnet]`);
  const singleTxHash = await submitAndConfirm(
    server,
    relayer,
    networkPassphrase,
    contract.call(
      "execute_intent",
      new Address(relayer.publicKey()).toScVal(),
      nativeToScVal(Buffer.from(verified.raw), { type: "bytes" }),
      nativeToScVal(Buffer.from(verified.signature), { type: "bytes" })
    ),
    "execute_intent"
  );
  console.log(`  Tx Hash:          ${singleTxHash}`);
  console.log(`  Stellar Expert:   https://stellar.expert/explorer/testnet/tx/${singleTxHash}`);

  // Two-Way Acoustic ACK round-trip (14 bytes, 0xAA 0x55 0x0E)
  const ackBytes = packAck({
    status: ACK_STATUS_SETTLED,
    nonce: nonce1,
    txHashPrefix: singleTxHash,
  });
  const ackPcm = modulateAckFsk(ackBytes, { sampleRate: 44100 });
  const ackDemod = demodulateAckFsk(ackPcm, { sampleRate: 44100 });
  if (!ackDemod || ackDemod.ack.nonce !== nonce1) {
    throw new Error("Two-Way Acoustic ACK demodulation failed!");
  }
  console.log(`\n[Phase 1: Two-Way Acoustic ACK (Relay -> Offline Phone)]`);
  console.log(
    `  ACK Chirp:        ${ackBytes.length}B frame (${(ackPcm.length / 44100).toFixed(
      2
    )}s @ 150 bps, preamble 0xAA550E)`
  );
  console.log(
    `  Offline Receipt:  SETTLED ON STELLAR (nonce=${ackDemod.ack.nonce}, tx=${ackDemod.ack.txHashPrefixHex}...)`
  );

  // ---------------------------------------------------------------------------
  // Phase 2: Atomic Batch Settlement (2 Sequential Offline Payments in 1 Tx)
  // ---------------------------------------------------------------------------
  const intent2 = buildSignedIntent({
    sender: alice,
    senderMuxId: aliceMuxId,
    recipientMuxId: bobMuxId,
    amountTokens: 2.5,
    nonce: nonce1 + 1,
    expiryLedger,
    networkPassphrase,
    contractHash,
  });
  const intent3 = buildSignedIntent({
    sender: alice,
    senderMuxId: aliceMuxId,
    recipientMuxId: bobMuxId,
    amountTokens: 3.5,
    nonce: nonce1 + 2,
    expiryLedger,
    networkPassphrase,
    contractHash,
  });

  console.log(`\n[Phase 2: Atomic Soroban execute_batch (2 Offline Payments in 1 Tx)]`);
  console.log(`  Batch Item #1:    2.50 CHIRP (nonce=${intent2.header.nonce})`);
  console.log(`  Batch Item #2:    3.50 CHIRP (nonce=${intent3.header.nonce})`);

  const intentsScVal = xdr.ScVal.scvVec(
    [intent2, intent3].map((item) =>
      xdr.ScVal.scvVec([
        nativeToScVal(Buffer.from(item.packet), { type: "bytes" }),
        nativeToScVal(Buffer.from(item.signature), { type: "bytes" }),
      ])
    )
  );

  const batchTxHash = await submitAndConfirm(
    server,
    relayer,
    networkPassphrase,
    contract.call(
      "execute_batch",
      new Address(relayer.publicKey()).toScVal(),
      intentsScVal
    ),
    "execute_batch"
  );
  console.log(`  Batch Tx Hash:    ${batchTxHash}`);
  console.log(`  Stellar Expert:   https://stellar.expert/explorer/testnet/tx/${batchTxHash}`);

  // ---------------------------------------------------------------------------
  // Post-Settlement Balances
  // ---------------------------------------------------------------------------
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
  const nonceAfter = Number(
    await readContractView<number | bigint>(
      server,
      relayer.publicKey(),
      networkPassphrase,
      vaultContractId,
      "get_nonce",
      [nativeToScVal(aliceMuxId, { type: "u64" })]
    )
  );

  console.log(`\n[Confirmed Post-Settlement Balances]`);
  console.log(
    `  Alice (mux_id=${aliceMuxId}): ${stroopsToTokens(aliceBalAfter)} CHIRP (nonce=${nonceAfter})`
  );
  console.log(
    `  Bob   (mux_id=${bobMuxId}):   ${stroopsToTokens(bobBalAfter)} CHIRP (incl. -0.001 relayer fee/intent)`
  );
  console.log("\nChirplet V2 end-to-end demo completed successfully.");
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
