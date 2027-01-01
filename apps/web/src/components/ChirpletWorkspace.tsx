"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  ACK_STATUS_SETTLED,
  OP_INTERNAL_TRANSFER,
  bytesToHex,
  computeCanonicalDigest,
  demodulateAckFsk,
  demodulateFsk,
  encodeHeader,
  hexToBytes,
  inspectPacket,
  modulateAckFsk,
  packAck,
  packPacket,
  rsDecode,
  rsEncode,
  tokensToUnits,
} from "@chirplet/protocol";
import { SegmentedControl, SegmentedControlItem } from "@/components/glaze/ui/segmented-control";
import { playAckChirp } from "@/lib/audioModem";
import { AppShell } from "./AppShell";
import {
  OfflinePhonePane,
  type OfflineWalletIdentity,
  type QueuedOfflineIntent,
} from "./OfflinePhonePane";
import {
  RelayBridgePane,
  type PipelineStage,
  type RelayerStats,
  type SettlementRecord,
} from "./RelayBridgePane";
import type { PacketHealReport } from "./PacketInspector";

const STORAGE_SETTLEMENTS_KEY = "chirplet_v2_settlements";
const STORAGE_OUTBOX_KEY = "chirplet_v2_outbox";
const STORAGE_CUSTOM_ACCOUNTS_KEY = "chirplet_v2_custom_accounts";
const STORAGE_OFFLINE_SNAPSHOT_KEY = "chirplet_v3_offline_snapshot";

interface ChirpletWorkspaceProps {
  mode: "studio" | "phone" | "relay";
}

export function ChirpletWorkspace({ mode }: ChirpletWorkspaceProps) {
  const [vaultContractId, setVaultContractId] = useState(
    () => process.env.NEXT_PUBLIC_VAULT_CONTRACT_ID || ""
  );
  const [networkPassphrase, setNetworkPassphrase] = useState(
    () =>
      process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ||
      "Test SDF Network ; September 2015"
  );
  const [relayerPublicKey, setRelayerPublicKey] = useState("");

  const [accounts, setAccounts] = useState<OfflineWalletIdentity[]>([]);
  const [activeMuxId, setActiveMuxId] = useState("1001");
  const [narrowPane, setNarrowPane] = useState<string>("phone");

  const [loopbackEnabled, setLoopbackEnabled] = useState(mode === "studio");
  const [autoAckEnabled, setAutoAckEnabled] = useState(true);
  const [ackChirping, setAckChirping] = useState(false);
  const [lastAck, setLastAck] = useState<{
    nonce: number;
    txHashPrefix: string;
    status: number;
    source: string;
    ackBytes: Uint8Array;
  } | null>(null);
  const ackTimerRef = useRef<number | null>(null);

  const [inspectedPacket, setInspectedPacket] = useState<Uint8Array | null>(null);
  const [inspectedDigestHex, setInspectedDigestHex] = useState<string | null>(null);
  const [inspectedSource, setInspectedSource] = useState<string>("Ready");
  const [healReport, setHealReport] = useState<PacketHealReport | null>(null);

  const [pipelineStage, setPipelineStage] = useState<PipelineStage>("idle");
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayLog, setRelayLog] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [securityProofBanner, setSecurityProofBanner] = useState<{
    kind: "crc" | "replay" | "rs_heal";
    message: string;
    explorerUrl?: string;
  } | null>(null);

  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);
  const [outbox, setOutbox] = useState<QueuedOfflineIntent[]>([]);
  const [relayerBalanceTokens, setRelayerBalanceTokens] = useState<string>("0.00");
  const [sessionSettledIntents, setSessionSettledIntents] = useState<number>(0);

  const refreshRelayerStats = useCallback(async () => {
    try {
      const res = await fetch("/api/relayer/stats");
      if (!res.ok) return;
      const data = await res.json();
      if (data.balanceTokens) setRelayerBalanceTokens(data.balanceTokens);
      if (data.relayerPublicKey) setRelayerPublicKey(data.relayerPublicKey);
    } catch {
      // offline or unavailable
    }
  }, []);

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

  const accountsRef = useRef<OfflineWalletIdentity[]>([]);
  useEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  const refreshAllAccounts = useCallback(async () => {
    const current = accountsRef.current;
    if (current.length === 0) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const updated = await Promise.all(
      current.map((acct) =>
        fetchAccountState(acct.muxId, acct.secretKey, acct.label).catch(() => acct)
      )
    );
    setAccounts(updated);
    refreshRelayerStats();
  }, [fetchAccountState, refreshRelayerStats]);

  const notifyCrossTabSync = useCallback(() => {
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const bc = new BroadcastChannel("chirplet_sync");
        bc.postMessage({ type: "balances_updated", at: Date.now() });
        bc.close();
      }
      window.localStorage.setItem("chirplet_last_sync", String(Date.now()));
    } catch {
      // ignore in restricted contexts
    }
  }, []);

  const refreshAccount = useCallback(
    async (muxId: string) => {
      const existing = accountsRef.current.find((a) => a.muxId === muxId);
      const updated = await fetchAccountState(
        muxId,
        existing?.secretKey || "",
        existing?.label || `Wallet ${muxId}`
      );
      setAccounts((prev) => prev.map((a) => (a.muxId === muxId ? updated : a)));
      refreshRelayerStats();
      notifyCrossTabSync();
    },
    [fetchAccountState, refreshRelayerStats, notifyCrossTabSync]
  );

  // Automatic background balance & nonce sync (every 8s when visible + instant cross-tab sync)
  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        refreshAllAccounts();
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === "chirplet_last_sync") {
        refreshAllAccounts();
      }
    };
    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        bc = new BroadcastChannel("chirplet_sync");
        bc.onmessage = () => {
          refreshAllAccounts();
        };
      }
    } catch {
      bc = null;
    }

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshAllAccounts();
      }
    }, 20_000);

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("storage", onStorage);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("storage", onStorage);
      bc?.close();
    };
  }, [refreshAllAccounts]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const demoRes = await fetch("/api/account/demo");
        if (!demoRes.ok) {
          // Offline (e.g. Airplane Mode SW 503): keep hydrated localStorage snapshot intact
          return;
        }
        const demo = await demoRes.json();
        if (cancelled) return;
        if (demo.vaultContractId) setVaultContractId(demo.vaultContractId);
        if (demo.networkPassphrase) setNetworkPassphrase(demo.networkPassphrase);
        if (demo.relayerPublicKey) setRelayerPublicKey(demo.relayerPublicKey);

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
          if (valid.length > 0) {
            setAccounts(valid);
            setActiveMuxId((prev) => (valid.some((a) => a.muxId === prev) ? prev : valid[0].muxId));
          }
          refreshRelayerStats();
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

  useEffect(() => {
    return () => {
      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
    };
  }, []);

  const markOutboxAck = useCallback(
    (nonce: number, txHashPrefix: string, status: number, source = "Acoustic mic ACK") => {
      setOutbox((prev) =>
        prev.map((item) =>
          item.nonce === nonce
            ? {
                ...item,
                status: "settled_ack",
                ackTxHashPrefix: txHashPrefix,
              }
            : item
        )
      );
      setLastAck((prev) => ({
        nonce,
        txHashPrefix,
        status,
        source,
        ackBytes:
          prev?.nonce === nonce
            ? prev.ackBytes
            : packAck({ status, nonce, txHashPrefix }),
      }));
    },
    []
  );

  const deliverLoopbackAck = useCallback(
    (ackBytes: Uint8Array) => {
      const pcm = modulateAckFsk(ackBytes, { sampleRate: 44100 });
      const demod = demodulateAckFsk(pcm, { sampleRate: 44100 });
      if (!demod) return;
      markOutboxAck(
        demod.ack.nonce,
        demod.ack.txHashPrefixHex,
        demod.ack.status,
        "Studio FSK loopback ACK"
      );
    },
    [markOutboxAck]
  );

  const triggerPostSettlementAck = useCallback(
    (nonce: number, txHash: string) => {
      const ackBytes = packAck({
        status: ACK_STATUS_SETTLED,
        nonce,
        txHashPrefix: txHash,
      });
      setLastAck({
        nonce,
        txHashPrefix: txHash.slice(0, 16),
        status: ACK_STATUS_SETTLED,
        source: autoAckEnabled ? "Acoustic ACK ready" : "ACK muted",
        ackBytes,
      });
      if (!autoAckEnabled) return;

      if (ackTimerRef.current) window.clearTimeout(ackTimerRef.current);
      // 400ms echo guard before emitting the 1s 14-byte ACK chirp
      ackTimerRef.current = window.setTimeout(() => {
        setAckChirping(true);
        try {
          playAckChirp(ackBytes, () => setAckChirping(false));
        } catch {
          setAckChirping(false);
        }
        if (mode === "studio" && loopbackEnabled) {
          deliverLoopbackAck(ackBytes);
        }
      }, 400);
    },
    [autoAckEnabled, mode, loopbackEnabled, deliverLoopbackAck]
  );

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

    setSessionSettledIntents((n) => n + 1);
    refreshRelayerStats();
    notifyCrossTabSync();
    triggerPostSettlementAck(data.packet.nonce, data.txHash);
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
      if (demod.correctedBytes > 0) {
        setHealReport({
          corruptedPositions: demod.errorPositions,
          healedPositions: demod.errorPositions,
          correctedBytes: demod.correctedBytes,
          fecProtected: true,
        });
      }
      handleSubmitPacketBytes(
        demod.packet,
        demod.fecProtected ? "FSK loopback (RS-FEC)" : "FSK loopback"
      );
    }, 180);
  };

  const handleRelayOutboxItem = async (item: QueuedOfflineIntent): Promise<boolean> => {
    const ok = await handleSubmitPacketBytes(hexToBytes(item.packetHex), "Offline outbox");
    if (ok) {
      setOutbox((prev) => prev.filter((o) => o.id !== item.id));
    }
    return ok;
  };

  const handleBatchSettleOutbox = async (items: QueuedOfflineIntent[]): Promise<boolean> => {
    if (items.length === 0) return false;
    const sorted = [...items].sort((a, b) => a.nonce - b.nonce);
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setHealReport(null);
    setPipelineStage("soroban_verify");
    setRelayLog(
      `Submitting ${sorted.length} offline payment${sorted.length === 1 ? "" : "s"} in 1 atomic Soroban execute_batch tx...`
    );
    try {
      const res = await fetch("/api/relay/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packets: sorted.map((i) => i.sms) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPipelineStage(
          data.stage === "local_crc16_validation" ? "blocked_crc" : "blocked_onchain"
        );
        throw new Error(data.error || "Batch settlement failed");
      }

      const settledIds = new Set(sorted.map((i) => i.id));
      const txPrefix = String(data.txHash || "").slice(0, 16);
      setOutbox((prev) =>
        prev.map((o) =>
          settledIds.has(o.id)
            ? { ...o, status: "settled_ack", ackTxHashPrefix: txPrefix }
            : o
        )
      );

      // Refresh affected accounts from chain
      const affected = new Set<string>();
      for (const item of sorted) {
        affected.add(item.senderMuxId);
        affected.add(item.recipientMuxId);
      }
      await Promise.all(Array.from(affected).map((id) => refreshAccount(id).catch(() => {})));

      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const totalBatchTokens = String(data.totalAmountTokens || data.totalTokens || "0.00");
      setSettlements((prev) => [
        {
          id: `${data.txHash}-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString(),
          transport: `Atomic batch (${sorted.length} tx)`,
          txHash: data.txHash,
          explorerUrl: data.explorerUrl,
          senderMuxId: first.senderMuxId,
          recipientMuxId: first.recipientMuxId,
          amountTokens: totalBatchTokens,
          senderBalanceAfter: "synced",
          recipientBalanceAfter: "synced",
          nonce: last.nonce,
          rawHex: last.packetHex,
        },
        ...prev,
      ]);
      setSessionSettledIntents((n) => n + sorted.length);
      refreshRelayerStats();
      notifyCrossTabSync();
      setPipelineStage("settled");
      setRelayLog(
        `Atomically settled ${sorted.length} payments (${totalBatchTokens} CHIRP total) in 1 Soroban tx.`
      );
      triggerPostSettlementAck(last.nonce, data.txHash);
      return true;
    } catch (e) {
      setRelayError(e instanceof Error ? e.message : String(e));
      setRelayLog(null);
      return false;
    } finally {
      setRelayBusy(false);
    }
  };

  const handleTestRsHeal = async () => {
    setRelayBusy(true);
    setRelayError(null);
    setSecurityProofBanner(null);
    setPipelineStage("crc_check");

    try {
      // Obtain a valid 93-byte packet whose nonce is fresh for on-chain settlement when possible
      let basePacket93: Uint8Array | null = null;
      const activeWallet = accounts.find((a) => a.muxId === activeMuxId) || accounts[0] || null;
      const recipientWallet =
        accounts.find((a) => a.muxId !== activeWallet?.muxId) || null;

      if (inspectedPacket) {
        try {
          const parsed = inspectPacket(inspectedPacket);
          const matchingWallet = accounts.find(
            (a) => a.muxId === parsed.header.senderMuxId.toString()
          );
          if (parsed.crcValid && (!matchingWallet || parsed.header.nonce === matchingWallet.nonce + 1)) {
            basePacket93 = parsed.raw;
          }
        } catch {
          // fall through to sign fresh intent
        }
      }

      if (!basePacket93 && activeWallet && vaultContractId) {
        const kp = Keypair.fromSecret(activeWallet.secretKey);
        const nonce = activeWallet.nonce + 1;
        const expiryLedger = (activeWallet.latestLedger || 1_000_000) + 500;
        const targetMux = recipientWallet ? recipientWallet.muxId : "2002";
        const header = {
          versionOp: OP_INTERNAL_TRANSFER,
          senderMuxId: BigInt(activeWallet.muxId),
          recipientMuxId: BigInt(targetMux),
          amountUnits: tokensToUnits("1.00"),
          nonce,
          expiryLedger,
        };
        const headerBytes = encodeHeader(header);
        const contractHash = new Uint8Array(StrKey.decodeContract(vaultContractId));
        const digest = computeCanonicalDigest(networkPassphrase, contractHash, headerBytes);
        const signature = new Uint8Array(kp.sign(Buffer.from(digest)));
        basePacket93 = packPacket(header, signature);
        setInspectedDigestHex(bytesToHex(digest));
      }

      if (!basePacket93) {
        throw new Error("Sign a payment first to run the Reed-Solomon self-heal proof.");
      }

      // Encode 93B -> 109B RS(109, 93) codeword and corrupt 4 distinct random byte offsets
      const codeword = rsEncode(basePacket93);
      const corrupted = codeword.slice();
      const chosenOffsets = new Set<number>();
      while (chosenOffsets.size < 4) {
        chosenOffsets.add(Math.floor(Math.random() * codeword.length));
      }
      const corruptedPositions = Array.from(chosenOffsets).sort((a, b) => a - b);
      for (const pos of corruptedPositions) {
        corrupted[pos] ^= 0x5a;
      }

      // Verify local RS decode heals all 4 bytes
      const localHealed = rsDecode(corrupted);
      setInspectedPacket(corrupted);
      setInspectedSource("RS(109, 93) 4-byte heal proof");
      setHealReport({
        corruptedPositions,
        healedPositions: localHealed.errorPositions,
        correctedBytes: localHealed.correctedBytes,
        fecProtected: true,
      });

      setPipelineStage("soroban_verify");
      setRelayLog(
        `Corrupted bytes [${corruptedPositions.join(", ")}] -> RS(109,93) healed 4/8 bytes -> settling on Stellar Testnet...`
      );

      // Submit the CORRUPTED 109-byte codeword directly to /api/relay/packet to prove server-side healing + live settlement
      const res = await fetch("/api/relay/packet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packetHex: bytesToHex(corrupted),
          transport: "RS-FEC self-heal (4B)",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPipelineStage("blocked_onchain");
        setSecurityProofBanner({
          kind: "rs_heal",
          message: `Mutated 4 bytes [${corruptedPositions.join(
            ", "
          )}]. RS(109, 93) healed ${localHealed.correctedBytes}/8 bytes locally & CRC-16 passed (on-chain relay returned: ${
            data.error
          }).`,
        });
        return;
      }

      recordSettlement({ ...data, transport: "RS-FEC self-heal (4B)" });
      setPipelineStage("settled");
      setHealReport({
        corruptedPositions,
        healedPositions: data.packet?.errorPositions ?? localHealed.errorPositions,
        correctedBytes: data.packet?.correctedBytes ?? localHealed.correctedBytes,
        fecProtected: true,
        txExplorerUrl: data.explorerUrl,
      });
      setSecurityProofBanner({
        kind: "rs_heal",
        message: `Mutated 4 bytes [${corruptedPositions.join(
          ", "
        )}] in the 109-byte codeword. Relayer healed 4/8 byte budget via RS(109,93), verified CRC-16 + Ed25519, and settled ${
          data.packet.amountTokens
        } CHIRP on Stellar Testnet.`,
        explorerUrl: data.explorerUrl,
      });
      setRelayLog(null);
    } catch (e) {
      setRelayError(e instanceof Error ? e.message : String(e));
      setRelayLog(null);
    } finally {
      setRelayBusy(false);
    }
  };

  const handleTestTamper = async () => {
    if (!inspectedPacket) return;
    // Use raw 93-byte slice to demonstrate the 0-gas CRC-16 tamper gate (without RS parity)
    const raw93 = inspectedPacket.length === 109 ? rsDecode(inspectedPacket).data : inspectedPacket;
    const corrupted = raw93.slice();
    corrupted[17] ^= 0x01;
    setInspectedPacket(corrupted);
    setInspectedSource("Tamper check");
    setHealReport(null);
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
          message: `Flipped one bit in amount_units (raw 93B). Rejected locally with zero RPC calls: ${data.error}`,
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

  const pendingOutboxAll = outbox.filter((o) => o.status !== "settled_ack");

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
        setHealReport(null);
        setSecurityProofBanner(null);
      }}
      onAudioLoopbackTransmit={handleAudioLoopbackTransmit}
      onSendSimulatedSms={handleSubmitSms}
      outbox={outbox}
      onAddToOutbox={(item) => setOutbox((prev) => [...prev, item])}
      onRemoveFromOutbox={(id) => setOutbox((prev) => prev.filter((o) => o.id !== id))}
      onRelayOutboxItem={handleRelayOutboxItem}
      onBatchSettleOutbox={handleBatchSettleOutbox}
      onMarkOutboxAck={(nonce, txHashPrefix, status) =>
        markOutboxAck(nonce, txHashPrefix, status, "Acoustic mic ACK")
      }
      lastAck={lastAck}
      loopbackEnabled={loopbackEnabled}
      relayBusy={relayBusy}
      standalone={mode === "phone"}
    />
  );

  const relayerStats: RelayerStats | null = relayerPublicKey
    ? {
        relayerPublicKey,
        feePerIntentTokens: "0.001",
        balanceTokens: relayerBalanceTokens,
        sessionEarnedTokens: (sessionSettledIntents * 0.001).toFixed(3),
        sessionSettledIntents,
      }
    : null;

  const relayPane = (
    <RelayBridgePane
      accounts={accounts}
      relayerStats={relayerStats}
      showLoopbackToggle={mode === "studio"}
      loopbackEnabled={loopbackEnabled}
      onToggleLoopback={setLoopbackEnabled}
      autoAckEnabled={autoAckEnabled}
      onToggleAutoAck={setAutoAckEnabled}
      ackChirping={ackChirping}
      lastAckSummary={
        lastAck
          ? `Last ACK: nonce ${lastAck.nonce} · tx ${lastAck.txHashPrefix}... (${lastAck.source})`
          : null
      }
      onLoopbackAck={
        lastAck ? () => deliverLoopbackAck(lastAck.ackBytes) : undefined
      }
      inspectedPacket={inspectedPacket}
      inspectedDigestHex={inspectedDigestHex}
      inspectedSource={inspectedSource}
      healReport={healReport}
      pipelineStage={pipelineStage}
      relayBusy={relayBusy}
      relayLog={relayLog}
      relayError={relayError}
      securityProofBanner={securityProofBanner}
      settlements={settlements}
      pendingOutboxCount={pendingOutboxAll.length}
      onBatchSettlePending={async () => {
        await handleBatchSettleOutbox(pendingOutboxAll);
      }}
      onClearSettlements={() => setSettlements([])}
      onSubmitSms={handleSubmitSms}
      onSubmitPacketBytes={handleSubmitPacketBytes}
      onTestTamper={handleTestTamper}
      onTestRsHeal={handleTestRsHeal}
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
