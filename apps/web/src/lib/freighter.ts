"use client";

import {
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";

export async function connectFreighterWallet(): Promise<string> {
  const conn = await isConnected();
  if (!conn.isConnected) {
    throw new Error(
      "Freighter browser extension was not detected. Install Freighter or use the 1-click Testnet top-up below."
    );
  }

  const access = await requestAccess();
  if (access.error || !access.address) {
    throw new Error(
      typeof access.error === "string"
        ? access.error
        : "Freighter access was rejected."
    );
  }

  return access.address;
}

export async function signWithFreighter(
  xdr: string,
  networkPassphrase: string,
  address: string
): Promise<string> {
  const signed = await signTransaction(xdr, {
    networkPassphrase,
    address,
  });
  if (signed.error || !signed.signedTxXdr) {
    throw new Error(
      typeof signed.error === "string"
        ? signed.error
        : "Freighter declined to sign the transaction."
    );
  }
  return signed.signedTxXdr;
}
