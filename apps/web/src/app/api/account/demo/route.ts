import { NextResponse } from "next/server";
import { Keypair, Networks } from "@stellar/stellar-sdk";

/**
 * Exposes non-production Testnet demo configuration for the simulated
 * Offline Feature Phone pane. Never exposes RELAYER_SECRET_KEY or DEPLOYER_SECRET_KEY.
 */
export async function GET() {
  const relayerSecret = process.env.RELAYER_SECRET_KEY || "";
  const relayerPublicKey = relayerSecret ? Keypair.fromSecret(relayerSecret).publicKey() : "";

  return NextResponse.json({
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "TESTNET",
    networkPassphrase:
      process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET,
    vaultContractId: process.env.NEXT_PUBLIC_VAULT_CONTRACT_ID || "",
    tokenContractId: process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID || "",
    relayerPublicKey,
    aliceMuxId: process.env.DEMO_ALICE_MUX_ID || "1001",
    aliceSecretKey: process.env.DEMO_ALICE_SECRET_KEY || "",
    bobMuxId: process.env.DEMO_BOB_MUX_ID || "2002",
    bobSecretKey: process.env.DEMO_BOB_SECRET_KEY || "",
  });
}
