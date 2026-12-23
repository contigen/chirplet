import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");

const RPC_URL = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const NETWORK_PASSPHRASE =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;

function deriveMuxedContractAddress(contractId: string, muxId: bigint): string {
  const contractBytes = StrKey.decodeContract(contractId);
  const buf = Buffer.alloc(40);
  Buffer.from(contractBytes).copy(buf, 0);
  buf.writeBigUInt64BE(muxId, 32);
  return StrKey.encodeMuxedContract(buf);
}

async function fundWithFriendbot(publicKey: string, label: string): Promise<void> {
  const url = `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (res.ok) {
    console.log(`[friendbot] Funded ${label}: ${publicKey}`);
    return;
  }
  const body = await res.text();
  if (body.includes("createAccountAlreadyExist") || body.includes("already funded")) {
    console.log(`[friendbot] ${label} already funded: ${publicKey}`);
    return;
  }
  throw new Error(`Friendbot failed for ${label} (${publicKey}): ${res.status} ${body}`);
}

async function withRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        msg.includes("-32004") ||
        msg.includes("preflight queue full") ||
        msg.includes("ECONNRESET") ||
        msg.includes("ETIMEDOUT") ||
        msg.includes("429") ||
        msg.includes("503");
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 2000 * attempt;
      console.log(`  [retry ${attempt}/${maxAttempts}] ${label} hit transient RPC load — waiting ${delayMs}ms...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

async function execCliWithRetry(cmd: string, label: string, maxAttempts = 5): Promise<string> {
  return withRetry(label, async () => {
    try {
      return execSync(cmd, { cwd: ROOT_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err: unknown) {
      const e = err as { message?: string; stderr?: string | Buffer; stdout?: string | Buffer };
      const stderrText = e.stderr ? e.stderr.toString() : "";
      throw new Error(`${e.message || String(err)}\n${stderrText}`.trim());
    }
  }, maxAttempts);
}

async function invokeContractTx(
  server: rpc.Server,
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<string> {
  return withRetry(`invoke(${method})`, async () => {
    const account = await server.getAccount(signer.publicKey());
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(account, {
      fee: "100000",
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const prepared = await server.prepareTransaction(tx);
    prepared.sign(signer);

    const sendRes = await server.sendTransaction(prepared);
    if (sendRes.status === "ERROR") {
      throw new Error(
        `sendTransaction(${method}) failed: ${JSON.stringify(sendRes.errorResult?.toXDR("base64"))}`
      );
    }

    for (let i = 0; i < 40; i++) {
      const getRes = await server.getTransaction(sendRes.hash);
      if (getRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return sendRes.hash;
      }
      if (getRes.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Transaction ${method} (${sendRes.hash}) FAILED on-chain`);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error(`Timed out waiting for ${method} (${sendRes.hash})`);
  });
}

function findWasmPath(): string {
  const candidates = [
    path.join(
      ROOT_DIR,
      "contracts/chirplet_vault/target/wasm32v1-none/release/chirplet_vault.wasm"
    ),
    path.join(
      ROOT_DIR,
      "contracts/chirplet_vault/target/wasm32-unknown-unknown/release/chirplet_vault.wasm"
    ),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Compiled chirplet_vault.wasm not found in expected target directories.`);
}

export async function runSetupTestnet(): Promise<Record<string, string>> {
  if (fs.existsSync(ENV_PATH)) {
    dotenv.config({ path: ENV_PATH });
  }

  const deployer = process.env.DEPLOYER_SECRET_KEY
    ? Keypair.fromSecret(process.env.DEPLOYER_SECRET_KEY)
    : Keypair.random();
  const relayer = process.env.RELAYER_SECRET_KEY
    ? Keypair.fromSecret(process.env.RELAYER_SECRET_KEY)
    : Keypair.random();
  const alice = process.env.DEMO_ALICE_SECRET_KEY
    ? Keypair.fromSecret(process.env.DEMO_ALICE_SECRET_KEY)
    : Keypair.random();
  const bob = process.env.DEMO_BOB_SECRET_KEY
    ? Keypair.fromSecret(process.env.DEMO_BOB_SECRET_KEY)
    : Keypair.random();

  const aliceMuxId = BigInt(process.env.DEMO_ALICE_MUX_ID || "1001");
  const bobMuxId = BigInt(process.env.DEMO_BOB_MUX_ID || "2002");

  console.log("=== Chirplet Testnet Provisioning ===");
  console.log(`Deployer: ${deployer.publicKey()}`);
  console.log(`Relayer:  ${relayer.publicKey()}`);
  console.log(`Alice (${aliceMuxId}): ${alice.publicKey()}`);
  console.log(`Bob   (${bobMuxId}): ${bob.publicKey()}`);

  await fundWithFriendbot(deployer.publicKey(), "Deployer");
  await fundWithFriendbot(relayer.publicKey(), "Relayer");

  console.log("\n[1/5] Building Soroban v30 vault contract...");
  execSync("stellar contract build --manifest-path contracts/chirplet_vault/Cargo.toml", {
    cwd: ROOT_DIR,
    stdio: "inherit",
  });
  const wasmPath = findWasmPath();
  console.log(`WASM built: ${wasmPath}`);

  console.log("\n[2/5] Deploying chirplet_vault to Stellar Testnet...");
  const vaultDeployOut = await execCliWithRetry(
    `stellar contract deploy --wasm "${wasmPath}" --source-account "${deployer.secret()}" --network testnet`,
    "stellar contract deploy"
  );
  const vaultContractId = vaultDeployOut.trim().split(/\s+/).pop()!;
  console.log(`Vault Contract ID: ${vaultContractId}`);

  console.log("\n[3/5] Deploying or reusing mock SEP-41 Stellar Asset Contract (CHIRP)...");
  const assetSpec = `CHIRP:${deployer.publicKey()}`;
  let tokenContractId = "";
  try {
    const assetOut = await execCliWithRetry(
      `stellar contract asset deploy --asset "${assetSpec}" --source-account "${deployer.secret()}" --network testnet`,
      "stellar contract asset deploy"
    );
    tokenContractId = assetOut.trim().split(/\s+/).pop()!;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("already exists") || process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID) {
      const idOut = execSync(
        `stellar contract id asset --asset "${assetSpec}" --network testnet`,
        { cwd: ROOT_DIR, encoding: "utf8" }
      );
      tokenContractId = idOut.trim().split(/\s+/).pop()!;
      console.log(`  Reusing existing CHIRP SAC for deployer: ${tokenContractId}`);
    } else {
      throw err;
    }
  }
  console.log(`Token Contract ID: ${tokenContractId}`);

  const server = new rpc.Server(RPC_URL);

  console.log("\n[4/5] Initializing vault & registering Alice (1001) and Bob (2002)...");
  const initTx = await invokeContractTx(server, deployer, vaultContractId, "initialize", [
    new Address(deployer.publicKey()).toScVal(),
    new Address(tokenContractId).toScVal(),
  ]);
  console.log(`  initialize tx: https://stellar.expert/explorer/testnet/tx/${initTx}`);

  const regAliceTx = await invokeContractTx(
    server,
    relayer,
    vaultContractId,
    "register_subaccount",
    [
      nativeToScVal(aliceMuxId, { type: "u64" }),
      nativeToScVal(Buffer.from(alice.rawPublicKey()), { type: "bytes" }),
    ]
  );
  console.log(`  register Alice (1001) tx: https://stellar.expert/explorer/testnet/tx/${regAliceTx}`);

  const regBobTx = await invokeContractTx(
    server,
    relayer,
    vaultContractId,
    "register_subaccount",
    [
      nativeToScVal(bobMuxId, { type: "u64" }),
      nativeToScVal(Buffer.from(bob.rawPublicKey()), { type: "bytes" }),
    ]
  );
  console.log(`  register Bob   (2002) tx: https://stellar.expert/explorer/testnet/tx/${regBobTx}`);

  console.log("\n[5/5] Establishing CHIRP trustline for Relayer, minting 1000.0 CHIRP, and depositing 250.0 CHIRP into Alice's W... muxed address...");
  const chirpAsset = new Asset("CHIRP", deployer.publicKey());
  const relayerAcct = await server.getAccount(relayer.publicKey());
  const trustTx = new TransactionBuilder(relayerAcct, {
    fee: "100000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.changeTrust({ asset: chirpAsset }))
    .setTimeout(60)
    .build();
  trustTx.sign(relayer);
  const trustSend = await server.sendTransaction(trustTx);
  if (trustSend.status === "ERROR") {
    throw new Error(`changeTrust failed: ${JSON.stringify(trustSend.errorResult?.toXDR("base64"))}`);
  }
  for (let i = 0; i < 40; i++) {
    const st = await server.getTransaction(trustSend.hash);
    if (st.status === rpc.Api.GetTransactionStatus.SUCCESS) break;
    if (st.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`changeTrust tx ${trustSend.hash} failed`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.log(`  changeTrust (CHIRP) tx: https://stellar.expert/explorer/testnet/tx/${trustSend.hash}`);

  const mintTx = await invokeContractTx(server, deployer, tokenContractId, "mint", [
    new Address(relayer.publicKey()).toScVal(),
    nativeToScVal(10_000_000_000n, { type: "i128" }),
  ]);
  console.log(`  mint 1000.0 CHIRP tx: https://stellar.expert/explorer/testnet/tx/${mintTx}`);

  const aliceMuxedAddr = deriveMuxedContractAddress(vaultContractId, aliceMuxId);
  const bobMuxedAddr = deriveMuxedContractAddress(vaultContractId, bobMuxId);
  console.log(`  Alice W... Muxed Address: ${aliceMuxedAddr}`);
  console.log(`  Bob   W... Muxed Address: ${bobMuxedAddr}`);

  const depositTx = await invokeContractTx(server, relayer, vaultContractId, "deposit_muxed", [
    new Address(relayer.publicKey()).toScVal(),
    Address.fromString(aliceMuxedAddr).toScVal(),
    nativeToScVal(2_500_000_000n, { type: "i128" }),
  ]);
  console.log(`  deposit_muxed 250.0 CHIRP tx: https://stellar.expert/explorer/testnet/tx/${depositTx}`);

  const envVars: Record<string, string> = {
    NEXT_PUBLIC_STELLAR_NETWORK: "TESTNET",
    NEXT_PUBLIC_STELLAR_RPC_URL: RPC_URL,
    NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: NETWORK_PASSPHRASE,
    NEXT_PUBLIC_VAULT_CONTRACT_ID: vaultContractId,
    NEXT_PUBLIC_TOKEN_CONTRACT_ID: tokenContractId,
    DEPLOYER_SECRET_KEY: deployer.secret(),
    RELAYER_SECRET_KEY: relayer.secret(),
    DEMO_ALICE_MUX_ID: aliceMuxId.toString(),
    DEMO_ALICE_SECRET_KEY: alice.secret(),
    DEMO_BOB_MUX_ID: bobMuxId.toString(),
    DEMO_BOB_SECRET_KEY: bob.secret(),
  };

  const envContent = Object.entries(envVars)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n";

  fs.writeFileSync(ENV_PATH, envContent, { mode: 0o600 });
  console.log(`\nWrote Testnet configuration to ${ENV_PATH}`);
  return envVars;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSetupTestnet().catch((err) => {
    console.error("Setup failed:", err);
    process.exit(1);
  });
}
