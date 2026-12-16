"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Keypair } from "@stellar/stellar-sdk";
import { bytesToHex, demodulateFsk, hexToBytes } from "@chirplet/protocol";
import { SegmentedControl, SegmentedControlItem } from "@/components/glaze/ui/segmented-control";
import { AppShell } from "./AppShell";
import {
  OfflinePhonePane,
  type OfflineWalletIdentity,
  type QueuedOfflineIntent,
} from "./OfflinePhonePane";
import {
  RelayBridgePane,
  type PipelineStage,
  type SettlementRecord,
} from "./RelayBridgePane";

const STORAGE_SETTLEMENTS_KEY = "chirplet_v2_settlements";
const STORAGE_OUTBOX_KEY = "chirplet_v2_outbox";
const STORAGE_CUSTOM_ACCOUNTS_KEY = "chirplet_v2_custom_accounts";
const STORAGE_OFFLINE_SNAPSHOT_KEY = "chirplet_v3_offline_snapshot";

interface ChirpletWorkspaceProps {
  mode: "studio" | "phone" | "relay";
}

export function ChirpletWorkspace({ mode }: ChirpletWorkspaceProps) {
  const [vaultContractId, setVaultContractId] = useState("");
  const [networkPassphrase, setNetworkPassphrase] = useState(
    "Test SDF Network ; September 2015"
  );
  const [relayerPublicKey, setRelayerPublicKey] = useState("");

  const [accounts, setAccounts] = useState<OfflineWalletIdentity[]>([]);
  const [activeMuxId, setActiveMuxId] = useState("1001");
  const [narrowPane, setNarrowPane] = useState<string>("phone");

  const [loopbackEnabled, setLoopbackEnabled] = useState(mode === "studio");
  const [inspectedPacket, setInspectedPacket] = useState<Uint8Array | null>(null);
  const [inspectedDigestHex, setInspectedDigestHex] = useState<string | null>(null);
  const [inspectedSource, setInspectedSource] = useState<string>("Ready");

  const [pipelineStage, setPipelineStage] = useState<PipelineStage>("idle");
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayLog, setRelayLog] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [securityProofBanner, setSecurityProofBanner] = useState<{
    kind: "crc" | "replay";
    message: string;
  } | null>(null);

  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);
  const [outbox, setOutbox] = useState<QueuedOfflineIntent[]>([]);

  useEffect(() => {
    try {
      const savedReceipts = window.localStorage.getItem(STORAGE_SETTLEMENTS_KEY);
      if (savedReceipts) setSettlements(JSON.parse(savedReceipts));
      const savedOutbox = window.localStorage.getItem(STORAGE_OUTBOX_KEY);
      if (savedOutbox) setOutbox(JSON.parse(savedOutbox));

      // Hydrate last-known offline snapshot immediately so /phone works even in real Airplane Mode
      const savedSnap = window.localStorage.getItem(STORAGE_OFFLINE_SNAPSHOT_KEY);
      if (savedSnap) {
        const snap = JSON.parse(savedSnap) as {
          vaultContractId?: string;
          networkPassphrase?: string;
          relayerPublicKey?: string;
          accounts?: OfflineWalletIdentity[];
        };
        if (snap.vaultContractId) setVaultContractId(snap.vaultContractId);
        if (snap.networkPassphrase) setNetworkPassphrase(snap.networkPassphrase);
        if (snap.relayerPublicKey) setRelayerPublicKey(snap.relayerPublicKey);
        if (snap.accounts && snap.accounts.length > 0) {
          setAccounts(snap.accounts);
          setActiveMuxId(snap.accounts[0].muxId);
        }
      }
    } catch {
      // ignore storage parse issues
    }
  }, []);

  useEffect(() => {
    if (!vaultContractId || accounts.length === 0) return;
    try {
      window.localStorage.setItem(
        STORAGE_OFFLINE_SNAPSHOT_KEY,
        JSON.stringify({
          vaultContractId,
          networkPassphrase,
          relayerPublicKey,
          accounts,
        })
      );
    } catch {
      // ignore
    }
  }, [vaultContractId, networkPassphrase, relayerPublicKey, accounts]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_SETTLEMENTS_KEY,
        JSON.stringify(settlements.slice(0, 30))
      );
    } catch {
      // ignore
    }
  }, [settlements]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_OUTBOX_KEY, JSON.stringify(outbox));
    } catch {
      // ignore
    }
  }, [outbox]);

  const fetchAccountState = useCallback(
    async (muxId: string, secretKey: string, label: string): Promise<OfflineWalletIdentity> => {
      const res = await fetch(`/api/account/${encodeURIComponent(muxId)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to load mux ${muxId}`);
      }
      const publicKey = secretKey ? Keypair.fromSecret(secretKey).publicKey() : "";
      return {
        muxId: data.muxId,
        secretKey,
        publicKey,
        muxedAddress: data.muxedAddress,
        balanceTokens: data.balanceTokens,
        nonce: data.nonce,
        latestLedger: data.latestLedger,
        label,
      };
    },
    []
  );

  const refreshAccount = useCallback(
    async (muxId: string) => {
      const existing = accounts.find((a) => a.muxId === muxId);
      const updated = await fetchAccountState(
        muxId,
        existing?.secretKey || "",
        existing?.label || `Wallet ${muxId}`
      );
      setAccounts((prev) => prev.map((a) => (a.muxId === muxId ? updated : a)));
    },
    [accounts, fetchAccountState]
  );

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const demoRes = await fetch("/api/account/demo");
        const demo = await demoRes.json();
        if (cancelled) return;
        setVaultContractId(demo.vaultContractId || "");
        setNetworkPassphrase(demo.networkPassphrase || "Test SDF Network ; September 2015");
        setRelayerPublicKey(demo.relayerPublicKey || "");

        const toLoad: Array<{ muxId: string; secretKey: string; label: string }> = [];
        if (demo.vaultContractId && demo.aliceSecretKey) {
          toLoad.push({
            muxId: demo.aliceMuxId || "1001",
            secretKey: demo.aliceSecretKey,
            label: "Alice",
          });
        }
        if (demo.vaultContractId && demo.bobSecretKey) {
          toLoad.push({
            muxId: demo.bobMuxId || "2002",
            secretKey: demo.bobSecretKey,
            label: "Bob",
          });
        }

        try {
          const savedCustom = window.localStorage.getItem(STORAGE_CUSTOM_ACCOUNTS_KEY);
          if (savedCustom) {
            const parsed = JSON.parse(savedCustom) as Array<{
              muxId: string;
              secretKey: string;
              label: string;
            }>;
            for (const c of parsed) {
              if (!toLoad.some((x) => x.muxId === c.muxId)) {
                toLoad.push(c);
              }
            }
          }
        } catch {
          // ignore
        }

        const loaded = await Promise.all(
          toLoad.map((item) =>
            fetchAccountState(item.muxId, item.secretKey, item.label).catch(() => null)
          )
        );
        if (!cancelled) {
          const valid = loaded.filter((x): x is OfflineWalletIdentity => x !== null);
          setAccounts(valid);
          if (valid[0]) setActiveMuxId(valid[0].muxId);
        }
      } catch (e) {
        if (!cancelled) {
          setRelayError(
            e instanceof Error
              ? e.message
              : "Could not load Testnet configuration. Run npm run deploy:testnet first."
          );
        }
      }
    }
    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [fetchAccountState]);

  const handleAddAccount = (identity: OfflineWalletIdentity) => {
    setAccounts((prev) => {
      const next = [...prev.filter((a) => a.muxId !== identity.muxId), identity];
      try {
        const customOnly = next
          .filter((a) => a.muxId !== "1001" && a.muxId !== "2002")
          .map(({ muxId, secretKey, label }) => ({ muxId, secretKey, label }));
        window.localStorage.setItem(STORAGE_CUSTOM_ACCOUNTS_KEY, JSON.stringify(customOnly));
      } catch {
        // ignore
      }
      return next;
    });
    setActiveMuxId(identity.muxId);
  };

  const recordSettlement = (data: {
    transport: string;
    txHash: string;
    explorerUrl: string;
    packet: {
      senderMuxId: string;
      recipientMuxId: string;
      amountTokens: string;
      nonce: number;
      rawHex: string;
    };
    sender: { balanceTokens: string; nonce: number; latestLedger: number };
    recipient: { balanceTokens: string; nonce: number; latestLedger: number };
  }) => {
    setSettlements((prev) => [
      {
        id: `${data.txHash}-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString(),
        transport: data.transport,
        txHash: data.txHash,
        explorerUrl: data.explorerUrl,
        senderMuxId: data.packet.senderMuxId,
        recipientMuxId: data.packet.recipientMuxId,
        amountTokens: data.packet.amountTokens,
        senderBalanceAfter: data.sender.balanceTokens,
        recipientBalanceAfter: data.recipient.balanceTokens,
        nonce: data.packet.nonce,
        rawHex: data.packet.rawHex,
      },
      ...prev,
    ]);

    setAccounts((prev) =>
      prev.map((acct) => {
        if (acct.muxId === data.packet.senderMuxId) {
          return {
            ...acct,
            balanceTokens: data.sender.balanceTokens,
            nonce: data.sender.nonce,
            latestLedger: data.sender.latestLedger,
          };
        }
        if (acct.muxId === data.packet.recipientMuxId) {
          return {
            ...acct,
            balanceTokens: data.recipient.balanceTokens,
            nonce: data.recipient.nonce,
            latestLedger: data.recipient.latestLedger,
          };
        }
        return acct;
      })
    );
  };

  const handleSubmitSms = async (sms: string): Promise<boolean> => {
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("decode");
    setRelayLog("Decoding 129-character STL1 SMS and checking CRC-16 locally...");
    try {
      setPipelineStage("soroban_verify");
      const res = await fetch("/api/relay/sms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sms }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPipelineStage(
          data.stage === "local_crc16_validation" ? "blocked_crc" : "blocked_onchain"
        );
        throw new Error(data.error || "SMS relay failed");
      }
      setInspectedPacket(hexToBytes(data.packet.rawHex));
      setInspectedSource("Single SMS");
      recordSettlement({ ...data, transport: "Single SMS" });
      setPipelineStage("settled");
      setRelayLog(`Settled ${data.packet.amountTokens} CHIRP via Single SMS on Stellar Testnet.`);
      return true;
    } catch (e) {
      setRelayError(e instanceof Error ? e.message : String(e));
      setRelayLog(null);
      return false;
    } finally {
      setRelayBusy(false);
    }
  };

  const handleSubmitPacketBytes = async (
    packet: Uint8Array,
    transport: string
  ): Promise<boolean> => {
    setInspectedPacket(packet);
    setInspectedSource(transport);
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("crc_check");
    setRelayLog(`Checking CRC-16 and submitting ${transport} packet to Stellar Testnet...`);
    try {
      setPipelineStage("soroban_verify");
      const res = await fetch("/api/relay/packet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packetHex: bytesToHex(packet),
          transport,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPipelineStage(
          data.stage === "local_crc16_validation" ? "blocked_crc" : "blocked_onchain"
        );
        throw new Error(data.error || "Packet relay failed");
      }
      recordSettlement({ ...data, transport });
      setPipelineStage("settled");
      setRelayLog(`Settled ${data.packet.amountTokens} CHIRP via ${transport} on Stellar Testnet.`);
      return true;
    } catch (e) {
      setRelayError(e instanceof Error ? e.message : String(e));
      setRelayLog(null);
      return false;
    } finally {
      setRelayBusy(false);
    }
  };

  const handleAudioLoopbackTransmit = (
    pcm: Float32Array,
    sampleRate: number,
    _originalPacket: Uint8Array
  ) => {
    if (!loopbackEnabled) return;
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("capture");
    setRelayLog("Running Goertzel FSK demodulator on synthesized 44.1 kHz PCM...");
    window.setTimeout(() => {
      setPipelineStage("decode");
      const demod = demodulateFsk(pcm, { sampleRate });
      if (!demod) {
        setPipelineStage("blocked_crc");
        setRelayError("Loopback FSK demodulation failed.");
        setRelayLog(null);
        return;
      }
      handleSubmitPacketBytes(demod.packet, "FSK loopback");
    }, 180);
  };

  const handleRelayOutboxItem = async (item: QueuedOfflineIntent): Promise<boolean> => {
    const ok = await handleSubmitPacketBytes(hexToBytes(item.packetHex), "Offline outbox");
    if (ok) {
      setOutbox((prev) => prev.filter((o) => o.id !== item.id));
    }
    return ok;
  };

  const handleTestTamper = async () => {
    if (!inspectedPacket) return;
    const corrupted = inspectedPacket.slice();
    corrupted[17] ^= 0x01;
    setInspectedPacket(corrupted);
    setInspectedSource("Tamper check");
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("crc_check");
    try {
      const res = await fetch("/api/relay/packet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packetHex: bytesToHex(corrupted),
          transport: "Tamper check",
        }),
      });
      const data = await res.json();
      if (!res.ok && data.stage === "local_crc16_validation") {
        setPipelineStage("blocked_crc");
        setSecurityProofBanner({
          kind: "crc",
          message: `Flipped one bit in amount_units. Rejected locally with zero RPC calls: ${data.error}`,
        });
      } else {
        setRelayError(data.error || "Unexpected tamper response.");
      }
    } finally {
      setRelayBusy(false);
    }
  };

  const handleTestReplay = async () => {
    const latest = settlements[0];
    if (!latest?.rawHex) return;
    const raw = hexToBytes(latest.rawHex);
    setInspectedPacket(raw);
    setInspectedSource(`Replay check (nonce ${latest.nonce})`);
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("soroban_verify");
    try {
      const res = await fetch("/api/relay/packet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packetHex: latest.rawHex,
          transport: "Replay check",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPipelineStage("blocked_onchain");
        setSecurityProofBanner({
          kind: "replay",
          message: `Re-submitted settled nonce ${latest.nonce}. Soroban v30 vault rejected it on-chain: ${data.error}`,
        });
      }
    } finally {
      setRelayBusy(false);
    }
  };

  const phonePane = (
    <OfflinePhonePane
      vaultContractId={vaultContractId}
      networkPassphrase={networkPassphrase}
      relayerPublicKey={relayerPublicKey}
      accounts={accounts}
      activeMuxId={activeMuxId}
      onSelectAccount={setActiveMuxId}
      onRefreshAccount={refreshAccount}
      onAddAccount={handleAddAccount}
      onPacketGenerated={(packet, digestHex) => {
        setInspectedPacket(packet);
        setInspectedDigestHex(digestHex);
        setInspectedSource("Offline wallet");
        setSecurityProofBanner(null);
      }}
      onAudioLoopbackTransmit={handleAudioLoopbackTransmit}
      onSendSimulatedSms={handleSubmitSms}
      outbox={outbox}
      onAddToOutbox={(item) => setOutbox((prev) => [...prev, item])}
      onRemoveFromOutbox={(id) => setOutbox((prev) => prev.filter((o) => o.id !== id))}
      onRelayOutboxItem={handleRelayOutboxItem}
      relayBusy={relayBusy}
      standalone={mode === "phone"}
    />
  );

  const relayPane = (
    <RelayBridgePane
      accounts={accounts}
      showLoopbackToggle={mode === "studio"}
      loopbackEnabled={loopbackEnabled}
      onToggleLoopback={setLoopbackEnabled}
      inspectedPacket={inspectedPacket}
      inspectedDigestHex={inspectedDigestHex}
      inspectedSource={inspectedSource}
      pipelineStage={pipelineStage}
      relayBusy={relayBusy}
      relayLog={relayLog}
      relayError={relayError}
      securityProofBanner={securityProofBanner}
      settlements={settlements}
      onClearSettlements={() => setSettlements([])}
      onSubmitSms={handleSubmitSms}
      onSubmitPacketBytes={handleSubmitPacketBytes}
      onTestTamper={handleTestTamper}
      onTestReplay={handleTestReplay}
      standalone={mode === "relay"}
    />
  );

  return (
    <AppShell vaultContractId={vaultContractId}>
      {mode === "studio" && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <h1 className="type-title text-text-1">Offline payments on Stellar</h1>
            <p className="max-w-(--measure) type-body-sm text-text-2">
              Sign a 93-byte payment intent without internet, transmit it as 1200/1800 Hz FSK audio
              or one 129-character SMS, and settle it through a Soroban v30 CAP-0084 vault.
            </p>
          </div>

          <div className="lg:hidden">
            <SegmentedControl
              aria-label="Studio pane"
              fill
              value={narrowPane}
              onValueChange={setNarrowPane}
            >
              <SegmentedControlItem value="phone">Offline phone</SegmentedControlItem>
              <SegmentedControlItem value="relay" count={settlements.length || undefined}>
                Relay terminal
              </SegmentedControlItem>
            </SegmentedControl>
          </div>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            <div className={narrowPane === "phone" ? "block lg:col-span-5" : "hidden lg:col-span-5 lg:block"}>
              {phonePane}
            </div>
            <div className={narrowPane === "relay" ? "block lg:col-span-7" : "hidden lg:col-span-7 lg:block"}>
              {relayPane}
            </div>
          </div>
        </div>
      )}

      {mode === "phone" && (
        <div className="flex flex-col items-center gap-5">
          <div className="w-full max-w-sm">
            <h1 className="type-title text-text-1">Offline phone</h1>
            <p className="mt-1 type-body-sm text-text-2">
              Sign payments in airplane mode and transmit via speaker or single SMS.
            </p>
          </div>
          {phonePane}
        </div>
      )}

      {mode === "relay" && (
        <div className="flex flex-col items-center gap-5">
          <div className="w-full max-w-2xl">
            <h1 className="type-title text-text-1">Relay terminal</h1>
            <p className="mt-1 type-body-sm text-text-2">
              Listen via microphone, drop a WAV chirp, or paste an STL1 SMS to settle on Stellar
              Testnet.
            </p>
          </div>
          {relayPane}
        </div>
      )}
    </AppShell>
  );
}
