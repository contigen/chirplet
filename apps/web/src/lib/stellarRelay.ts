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
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  bytesToHex,
  stroopsToTokens,
  unpackPacket,
  unitsToTokens,
} from "@chirplet/protocol";

export function getRelayEnv() {
  const rpcUrl =
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
  const networkPassphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
  const vaultContractId = process.env.NEXT_PUBLIC_VAULT_CONTRACT_ID || "";
  const tokenContractId = process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID || "";
  const relayerSecret = process.env.RELAYER_SECRET_KEY || "";

  if (!vaultContractId) {
    throw new Error(
      "NEXT_PUBLIC_VAULT_CONTRACT_ID is not configured. Run `npm run deploy:testnet` first."
    );
  }
  if (!relayerSecret) {
    throw new Error(
      "RELAYER_SECRET_KEY is not configured. Run `npm run deploy:testnet` first."
    );
  }

  return {
    rpcUrl,
    networkPassphrase,
    vaultContractId,
    tokenContractId,
    relayer: Keypair.fromSecret(relayerSecret),
  };
}

export function deriveMuxedContractAddress(contractId: string, muxId: bigint): string {
  const contractBytes = StrKey.decodeContract(contractId);
  const buf = Buffer.alloc(40);
  Buffer.from(contractBytes).copy(buf, 0);
  buf.writeBigUInt64BE(muxId, 32);
  return StrKey.encodeMuxedContract(buf);
}

const SUBACCOUNT_CACHE_TTL_MS = 4000;
const subAccountCache = new Map<
  string,
  { expiresAt: number; data: Awaited<ReturnType<typeof fetchSubAccountStateUncached>> }
>();
const subAccountInflight = new Map<
  string,
  Promise<Awaited<ReturnType<typeof fetchSubAccountStateUncached>>>
>();
let relayerStatsCache: {
  expiresAt: number;
  data: Awaited<ReturnType<typeof fetchRelayerStatsUncached>>;
} | null = null;
let relayerStatsInflight: Promise<
  Awaited<ReturnType<typeof fetchRelayerStatsUncached>>
> | null = null;

function invalidateReadCaches(muxId?: bigint) {
  relayerStatsCache = null;
  if (muxId !== undefined) {
    subAccountCache.delete(muxId.toString());
  } else {
    subAccountCache.clear();
  }
}

async function readView<T>(
  server: rpc.Server,
  sourceAccountOrPubKey: string | Awaited<ReturnType<rpc.Server["getAccount"]>>,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const account =
        typeof sourceAccountOrPubKey === "string"
          ? await server.getAccount(sourceAccountOrPubKey)
          : sourceAccountOrPubKey;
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
        throw new Error(`Simulation failed (${method}): ${sim.error}`);
      }
      if (!sim.result) {
        throw new Error(`Empty simulation result (${method})`);
      }
      return scValToNative(sim.result.retval) as T;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        msg.includes("-32004") ||
        msg.includes("preflight queue full") ||
        msg.includes("429") ||
        msg.includes("503") ||
        msg.includes("fetch failed");
      if (!retryable || attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 350 * attempt));
    }
  }
  throw lastErr;
}

const VAULT_ERROR_MESSAGES: Record<number, string> = {
  1: "Vault already initialized.",
  2: "Vault not initialized.",
  3: "Invalid mux_id (must be > 0).",
  4: "Sub-account mux_id is already registered.",
  5: "Sub-account mux_id not found on-chain.",
  6: "Invalid amount.",
  7: "Invalid 93-byte payload length.",
  8: "On-chain CRC-16 checksum mismatch.",
  9: "Unsupported operation code.",
  10: "Intent expired (current ledger exceeded expiry_ledger).",
  11: "Replay protection (InvalidNonce): this nonce was already settled or is out of sequence. Generate a new intent or click Sync Cache.",
  12: "Insufficient sub-account balance.",
  13: "Signature mismatch.",
  14: "Batch must contain at least one payment intent.",
};

function formatStellarError(err: unknown, context: "vault" | "deposit" = "vault"): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/Error\(Contract,\s*#(\d+)\)/);
  if (match) {
    const code = Number(match[1]);
    if (context === "deposit") {
      if (code === 13) {
        return new Error(
          "This Stellar account does not have a CHIRP trustline yet. Click Fund from Freighter again to add the CHIRP trustline automatically."
        );
      }
      if (code === 10) {
        return new Error(
          "Insufficient CHIRP token balance in the source Stellar account for this deposit."
        );
      }
    }
    if (VAULT_ERROR_MESSAGES[code]) {
      return new Error(`${VAULT_ERROR_MESSAGES[code]} [Contract #${code}]`);
    }
  }
  return err instanceof Error ? err : new Error(msg);
}

async function submitContractCall(
  server: rpc.Server,
  relayer: Keypair,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<string> {
  try {
    const account = await server.getAccount(relayer.publicKey());
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(account, {
      fee: "100000",
      networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const prepared = await server.prepareTransaction(tx);
    prepared.sign(relayer);

    const sendRes = await server.sendTransaction(prepared);
    if (sendRes.status === "ERROR") {
      throw new Error(
        `Stellar RPC rejected ${method}: ${JSON.stringify(sendRes.errorResult?.toXDR("base64"))}`
      );
    }

    for (let i = 0; i < 40; i++) {
      const status = await server.getTransaction(sendRes.hash);
      if (status.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return sendRes.hash;
      }
      if (status.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Transaction ${sendRes.hash} failed on-chain`);
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    throw new Error(`Timed out confirming transaction ${sendRes.hash}`);
  } catch (err) {
    throw formatStellarError(err);
  }
}

async function fetchSubAccountStateUncached(muxId: bigint) {
  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  // Fetch relayer account & latest ledger once (instead of 3 redundant getAccount RPC calls)
  const [relayerAccount, latestLedger] = await Promise.all([
    server.getAccount(relayer.publicKey()),
    server.getLatestLedger(),
  ]);

  const [balRaw, nonceRaw, pubkeyRaw] = await Promise.all([
    readView<bigint | number>(
      server,
      relayerAccount,
      networkPassphrase,
      vaultContractId,
      "get_balance",
      [nativeToScVal(muxId, { type: "u64" })]
    ),
    readView<number | bigint>(
      server,
      relayerAccount,
      networkPassphrase,
      vaultContractId,
      "get_nonce",
      [nativeToScVal(muxId, { type: "u64" })]
    ),
    readView<Uint8Array | Buffer | null | undefined>(
      server,
      relayerAccount,
      networkPassphrase,
      vaultContractId,
      "get_pubkey",
      [nativeToScVal(muxId, { type: "u64" })]
    ),
  ]);

  const balanceStroops = BigInt(balRaw);
  const pubkeyBytes = pubkeyRaw ? new Uint8Array(pubkeyRaw) : null;

  return {
    muxId: muxId.toString(),
    muxedAddress: deriveMuxedContractAddress(vaultContractId, muxId),
    balanceStroops: balanceStroops.toString(),
    balanceTokens: stroopsToTokens(balanceStroops),
    nonce: Number(nonceRaw),
    registered: pubkeyBytes !== null,
    pubkeyHex: pubkeyBytes ? bytesToHex(pubkeyBytes) : null,
    latestLedger: latestLedger.sequence,
    vaultContractId,
  };
}

export async function getSubAccountState(muxId: bigint, opts: { fresh?: boolean } = {}) {
  const key = muxId.toString();
  const now = Date.now();
  if (!opts.fresh) {
    const cached = subAccountCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    const existing = subAccountInflight.get(key);
    if (existing) {
      return existing;
    }
  }

  const req = fetchSubAccountStateUncached(muxId)
    .then((data) => {
      subAccountCache.set(key, { data, expiresAt: Date.now() + SUBACCOUNT_CACHE_TTL_MS });
      return data;
    })
    .finally(() => {
      subAccountInflight.delete(key);
    });
  subAccountInflight.set(key, req);
  return req;
}

export async function registerSubAccountOnChain(
  muxId: bigint,
  pubkeyBytes: Uint8Array,
  starterDepositTokens = 25
) {
  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  const registerTxHash = await submitContractCall(
    server,
    relayer,
    networkPassphrase,
    vaultContractId,
    "register_subaccount",
    [
      nativeToScVal(muxId, { type: "u64" }),
      nativeToScVal(Buffer.from(pubkeyBytes), { type: "bytes" }),
    ]
  );

  const muxedAddress = deriveMuxedContractAddress(vaultContractId, muxId);
  let depositTxHash: string | null = null;

  if (starterDepositTokens > 0) {
    const amountStroops = BigInt(Math.round(starterDepositTokens * 10_000_000));
    try {
      depositTxHash = await submitContractCall(
        server,
        relayer,
        networkPassphrase,
        vaultContractId,
        "deposit_muxed",
        [
          new Address(relayer.publicKey()).toScVal(),
          Address.fromString(muxedAddress).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" }),
        ]
      );
    } catch {
      // Non-fatal if relayer demo treasury is depleted
      depositTxHash = null;
    }
  }

  invalidateReadCaches(muxId);
  const state = await getSubAccountState(muxId, { fresh: true });
  return {
    registerTxHash,
    depositTxHash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${registerTxHash}`,
    ...state,
  };
}

export async function submitIntentPacket(rawPacket: Uint8Array) {
  // Local RS(109,93) heal + CRC-16 validation gate before spending gas or hitting Stellar RPC
  const decoded = unpackPacket(rawPacket);

  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  const txHash = await submitContractCall(
    server,
    relayer,
    networkPassphrase,
    vaultContractId,
    "execute_intent",
    [
      new Address(relayer.publicKey()).toScVal(),
      nativeToScVal(Buffer.from(decoded.raw), { type: "bytes" }),
      nativeToScVal(Buffer.from(decoded.signature), { type: "bytes" }),
    ]
  );

  invalidateReadCaches();
  const [senderState, recipientState] = await Promise.all([
    getSubAccountState(decoded.header.senderMuxId, { fresh: true }),
    getSubAccountState(decoded.header.recipientMuxId, { fresh: true }),
  ]);

  return {
    txHash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
    packet: {
      versionOp: decoded.header.versionOp,
      senderMuxId: decoded.header.senderMuxId.toString(),
      recipientMuxId: decoded.header.recipientMuxId.toString(),
      amountUnits: decoded.header.amountUnits,
      amountTokens: unitsToTokens(decoded.header.amountUnits),
      nonce: decoded.header.nonce,
      expiryLedger: decoded.header.expiryLedger,
      crc16: `0x${decoded.crc16.toString(16).padStart(4, "0")}`,
      crcValid: decoded.crcValid,
      fecProtected: Boolean(decoded.fecProtected),
      correctedBytes: decoded.correctedBytes ?? 0,
      errorPositions: decoded.errorPositions ?? [],
      signatureHex: bytesToHex(decoded.signature),
      rawHex: bytesToHex(decoded.raw),
    },
    sender: senderState,
    recipient: recipientState,
  };
}

export async function submitBatchPackets(rawPackets: Uint8Array[]) {
  if (rawPackets.length === 0) {
    throw new Error("Provide at least one packet for batch settlement.");
  }

  // Heal RS(109,93) and verify CRC-16 locally for every packet before touching Stellar RPC
  const decodedList = rawPackets.map((raw) => unpackPacket(raw));

  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  const tupleVec = xdr.ScVal.scvVec(
    decodedList.map((decoded) =>
      xdr.ScVal.scvVec([
        nativeToScVal(Buffer.from(decoded.raw), { type: "bytes" }),
        nativeToScVal(Buffer.from(decoded.signature), { type: "bytes" }),
      ])
    )
  );

  const txHash = await submitContractCall(
    server,
    relayer,
    networkPassphrase,
    vaultContractId,
    "execute_batch",
    [new Address(relayer.publicKey()).toScVal(), tupleVec]
  );

  const affectedMuxIds = new Set<string>();
  let totalUnits = 0;
  for (const d of decodedList) {
    affectedMuxIds.add(d.header.senderMuxId.toString());
    affectedMuxIds.add(d.header.recipientMuxId.toString());
    totalUnits += d.header.amountUnits;
  }

  invalidateReadCaches();
  const accountEntries = await Promise.all(
    Array.from(affectedMuxIds).map(
      async (id) => [id, await getSubAccountState(BigInt(id), { fresh: true })] as const
    )
  );
  const accountsByMuxId = Object.fromEntries(accountEntries);

  return {
    txHash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
    count: decodedList.length,
    totalAmountTokens: unitsToTokens(totalUnits),
    packets: decodedList.map((decoded) => ({
      versionOp: decoded.header.versionOp,
      senderMuxId: decoded.header.senderMuxId.toString(),
      recipientMuxId: decoded.header.recipientMuxId.toString(),
      amountUnits: decoded.header.amountUnits,
      amountTokens: unitsToTokens(decoded.header.amountUnits),
      nonce: decoded.header.nonce,
      expiryLedger: decoded.header.expiryLedger,
      crc16: `0x${decoded.crc16.toString(16).padStart(4, "0")}`,
      crcValid: decoded.crcValid,
      fecProtected: Boolean(decoded.fecProtected),
      correctedBytes: decoded.correctedBytes ?? 0,
      errorPositions: decoded.errorPositions ?? [],
      signatureHex: bytesToHex(decoded.signature),
      rawHex: bytesToHex(decoded.raw),
    })),
    accounts: accountsByMuxId,
  };
}

export async function depositToMuxedAccount(muxId: bigint, amountTokens: number) {
  if (!Number.isFinite(amountTokens) || amountTokens <= 0 || amountTokens > 250) {
    throw new Error("Deposit amount must be between 0.01 and 250 CHIRP.");
  }

  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);
  const muxedAddress = deriveMuxedContractAddress(vaultContractId, muxId);
  const amountStroops = BigInt(Math.round(amountTokens * 10_000_000));

  const txHash = await submitContractCall(
    server,
    relayer,
    networkPassphrase,
    vaultContractId,
    "deposit_muxed",
    [
      new Address(relayer.publicKey()).toScVal(),
      Address.fromString(muxedAddress).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ]
  );

  invalidateReadCaches(muxId);
  const account = await getSubAccountState(muxId, { fresh: true });
  return {
    txHash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
    amountTokens: amountTokens.toFixed(2),
    muxedAddress,
    account,
  };
}

export async function withdrawFromSubAccount(params: {
  muxId: bigint;
  destination: string;
  amountStroops: bigint;
  nonce: number;
  expiryLedger: number;
  signatureBytes: Uint8Array;
}) {
  if (!StrKey.isValidEd25519PublicKey(params.destination)) {
    throw new Error("Destination must be a valid Stellar G... public key.");
  }
  if (params.signatureBytes.length !== 64) {
    throw new Error("Withdrawal signature must be 64 bytes.");
  }

  const { rpcUrl, networkPassphrase, vaultContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  const txHash = await submitContractCall(
    server,
    relayer,
    networkPassphrase,
    vaultContractId,
    "withdraw",
    [
      nativeToScVal(params.muxId, { type: "u64" }),
      new Address(params.destination).toScVal(),
      nativeToScVal(params.amountStroops, { type: "i128" }),
      nativeToScVal(params.nonce, { type: "u32" }),
      nativeToScVal(params.expiryLedger, { type: "u32" }),
      nativeToScVal(Buffer.from(params.signatureBytes), { type: "bytes" }),
    ]
  );

  invalidateReadCaches(params.muxId);
  const account = await getSubAccountState(params.muxId, { fresh: true });
  return {
    txHash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
    destination: params.destination,
    amountTokens: stroopsToTokens(params.amountStroops),
    account,
  };
}

async function fetchRelayerStatsUncached() {
  const { rpcUrl, networkPassphrase, vaultContractId, tokenContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  let balanceStroops = 0n;
  if (tokenContractId) {
    try {
      const rawBal = await readView<bigint | number>(
        server,
        relayer.publicKey(),
        networkPassphrase,
        tokenContractId,
        "balance",
        [new Address(relayer.publicKey()).toScVal()]
      );
      balanceStroops = BigInt(rawBal);
    } catch {
      balanceStroops = 0n;
    }
  }

  return {
    relayerPublicKey: relayer.publicKey(),
    vaultContractId,
    tokenContractId,
    feePerIntentTokens: "0.001",
    balanceStroops: balanceStroops.toString(),
    balanceTokens: stroopsToTokens(balanceStroops),
  };
}

export async function getRelayerStats() {
  const now = Date.now();
  if (relayerStatsCache && relayerStatsCache.expiresAt > now) {
    return relayerStatsCache.data;
  }
  if (relayerStatsInflight) {
    return relayerStatsInflight;
  }
  const req = fetchRelayerStatsUncached()
    .then((data) => {
      relayerStatsCache = { data, expiresAt: Date.now() + SUBACCOUNT_CACHE_TTL_MS };
      return data;
    })
    .finally(() => {
      relayerStatsInflight = null;
    });
  relayerStatsInflight = req;
  return req;
}

export async function getChirpAssetInfo(): Promise<{ code: string; issuer: string }> {
  const { rpcUrl, networkPassphrase, tokenContractId, relayer } = getRelayEnv();
  if (!tokenContractId) {
    throw new Error("NEXT_PUBLIC_TOKEN_CONTRACT_ID is not configured.");
  }
  const server = new rpc.Server(rpcUrl);
  const rawName = await readView<string>(
    server,
    relayer.publicKey(),
    networkPassphrase,
    tokenContractId,
    "name",
    []
  );
  const [code, issuer] = String(rawName).split(":");
  if (!code || !issuer || !StrKey.isValidEd25519PublicKey(issuer)) {
    throw new Error(`Could not parse CHIRP asset issuer from SAC name: ${rawName}`);
  }
  return { code, issuer };
}

export async function prepareExternalMuxedDeposit(params: {
  fromPublicKey: string;
  muxId: bigint;
  amountTokens: number;
}) {
  if (!StrKey.isValidEd25519PublicKey(params.fromPublicKey)) {
    throw new Error("Freighter source address must be a valid Stellar G... public key.");
  }
  if (!Number.isFinite(params.amountTokens) || params.amountTokens <= 0 || params.amountTokens > 10_000) {
    throw new Error("Deposit amount must be between 0.01 and 10,000 CHIRP.");
  }

  const { rpcUrl, networkPassphrase, vaultContractId, tokenContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);
  const muxedAddress = deriveMuxedContractAddress(vaultContractId, params.muxId);
  const amountStroops = BigInt(Math.round(params.amountTokens * 10_000_000));

  // Verify account exists on Testnet and check if it has a CHIRP trustline + sufficient CHIRP
  let account;
  try {
    account = await server.getAccount(params.fromPublicKey);
  } catch {
    throw new Error(
      "Your Freighter account is not funded on Stellar Testnet yet. Switch Freighter to Testnet and fund it with Friendbot first."
    );
  }

  if (tokenContractId) {
    let userChirpBalance: bigint | null = null;
    try {
      const bal = await readView<bigint | number>(
        server,
        relayer.publicKey(),
        networkPassphrase,
        tokenContractId,
        "balance",
        [new Address(params.fromPublicKey).toScVal()]
      );
      userChirpBalance = BigInt(bal);
    } catch {
      userChirpBalance = null;
    }

    // Check Horizon / trustline by simulating a tiny check or building changeTrust if balance is 0
    // On classic SAC, balance() returns 0 even without a trustline; check Horizon account balances directly
    let hasTrustline = false;
    try {
      const { code, issuer } = await getChirpAssetInfo();
      const horizonRes = await fetch(
        `https://horizon-testnet.stellar.org/accounts/${encodeURIComponent(params.fromPublicKey)}`
      );
      if (horizonRes.ok) {
        const acctJson = (await horizonRes.json()) as {
          balances?: Array<{ asset_code?: string; asset_issuer?: string; balance?: string }>;
        };
        const match = acctJson.balances?.find(
          (b) => b.asset_code === code && b.asset_issuer === issuer
        );
        hasTrustline = Boolean(match);
        if (match?.balance) {
          userChirpBalance = BigInt(Math.round(Number.parseFloat(match.balance) * 10_000_000));
        }
      }

      if (!hasTrustline) {
        const trustTx = new TransactionBuilder(account, {
          fee: "100000",
          networkPassphrase,
        })
          .addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) }))
          .setTimeout(120)
          .build();
        return {
          needsTrustline: true,
          xdr: trustTx.toXDR(),
          networkPassphrase,
          muxedAddress,
          amountTokens: params.amountTokens.toFixed(2),
          assetCode: code,
        };
      }

      // Account has a trustline! If it needs Testnet CHIRP, drip from the Demo Relayer first
      if (userChirpBalance !== null && userChirpBalance < amountStroops) {
        const needed = amountStroops - userChirpBalance;
        const dripAmount = needed > 1_000_000_000n ? needed : 1_000_000_000n; // at least 100 CHIRP
        await submitContractCall(
          server,
          relayer,
          networkPassphrase,
          tokenContractId,
          "transfer",
          [
            new Address(relayer.publicKey()).toScVal(),
            new Address(params.fromPublicKey).toScVal(),
            nativeToScVal(dripAmount, { type: "i128" }),
          ]
        );
        // Re-fetch account after drip
        account = await server.getAccount(params.fromPublicKey);
      }
    } catch (e) {
      throw formatStellarError(e, "deposit");
    }
  }

  try {
    const contract = new Contract(vaultContractId);
    const tx = new TransactionBuilder(account, {
      fee: "100000",
      networkPassphrase,
    })
      .addOperation(
        contract.call(
          "deposit_muxed",
          new Address(params.fromPublicKey).toScVal(),
          Address.fromString(muxedAddress).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" })
        )
      )
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(tx);
    return {
      needsTrustline: false,
      xdr: prepared.toXDR(),
      networkPassphrase,
      muxedAddress,
      amountTokens: params.amountTokens.toFixed(2),
    };
  } catch (err) {
    throw formatStellarError(err, "deposit");
  }
}

export async function submitSignedExternalTx(
  signedXdr: string,
  muxId?: bigint,
  options: { dripToPublicKey?: string; dripAmountTokens?: number } = {}
) {
  const { rpcUrl, networkPassphrase, tokenContractId, relayer } = getRelayEnv();
  const server = new rpc.Server(rpcUrl);

  try {
    const parsed = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
    const sendRes = await server.sendTransaction(parsed);
    if (sendRes.status === "ERROR") {
      throw new Error(
        `Stellar RPC rejected Freighter transaction: ${JSON.stringify(
          sendRes.errorResult?.toXDR("base64")
        )}`
      );
    }

    for (let i = 0; i < 40; i++) {
      const status = await server.getTransaction(sendRes.hash);
      if (status.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        // If this was a trustline setup tx, drip Testnet CHIRP from Demo Relayer so deposit succeeds immediately
        if (options.dripToPublicKey && tokenContractId) {
          const dripTokens = Math.max(100, options.dripAmountTokens ?? 100);
          const dripStroops = BigInt(Math.round(dripTokens * 10_000_000));
          await submitContractCall(
            server,
            relayer,
            networkPassphrase,
            tokenContractId,
            "transfer",
            [
              new Address(relayer.publicKey()).toScVal(),
              new Address(options.dripToPublicKey).toScVal(),
              nativeToScVal(dripStroops, { type: "i128" }),
            ]
          );
        }
        invalidateReadCaches(muxId);
        const account = muxId !== undefined ? await getSubAccountState(muxId, { fresh: true }) : null;
        return {
          txHash: sendRes.hash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sendRes.hash}`,
          account,
        };
      }
      if (status.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Freighter transaction ${sendRes.hash} failed on-chain`);
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    throw new Error(`Timed out confirming Freighter transaction ${sendRes.hash}`);
  } catch (err) {
    throw formatStellarError(err, "deposit");
  }
}
