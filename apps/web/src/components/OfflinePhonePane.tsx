"use client";

import React, { useEffect, useRef, useState } from "react";
import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  OP_INTERNAL_TRANSFER,
  bytesToHex,
  computeCanonicalDigest,
  computeCanonicalWithdrawDigest,
  encodeHeader,
  encodeSms,
  hexToBytes,
  packPacket,
  rsEncode,
  tokensToUnits,
} from "@chirplet/protocol";
import { Button } from "@/components/glaze/ui/button";
import { Card, CardFooter, CardMeta } from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Chip, ChipGroup } from "@/components/glaze/ui/chip";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/components/glaze/ui/field";
import { Input } from "@/components/glaze/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/glaze/ui/segmented-control";
import {
  Tabs,
  TabsContent,
  TabsCount,
  TabsList,
  TabsTrigger,
} from "@/components/glaze/ui/tabs";
import { Status } from "@/components/glaze/ui/status";
import { Badge } from "@/components/glaze/ui/badge";
import { Progress, ProgressLabel, ProgressValue } from "@/components/glaze/ui/progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/glaze/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/glaze/ui/empty-state";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/glaze/ui/item";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/glaze/ui/dialog";
import {
  Icon,
  Add,
  ArrowDown,
  ArrowUpRight,
  Download,
  External,
  Microphone,
  MicrophoneOff,
  Play,
  Retry,
  Send,
  Stop,
  Time,
  TrashCan,
} from "@/components/glaze/icon";
import {
  downloadPacketWav,
  playFskChirp,
  startAckMicListener,
  type ChirpPlaybackHandle,
  type MicListenerHandle,
} from "@/lib/audioModem";
import { connectFreighterWallet, signWithFreighter } from "@/lib/freighter";
import { useOfflineServiceWorker } from "./SwRegistrar";
import { QrCodeSvg } from "./QrCodeSvg";
import { AcousticStage } from "./AcousticStage";

export interface OfflineWalletIdentity {
  muxId: string;
  secretKey: string;
  publicKey: string;
  muxedAddress: string;
  balanceTokens: string;
  nonce: number;
  latestLedger: number;
  label: string;
}

export interface QueuedOfflineIntent {
  id: string;
  createdAt: string;
  senderMuxId: string;
  recipientMuxId: string;
  amountTokens: string;
  nonce: number;
  expiryLedger: number;
  packetHex: string;
  digestHex: string;
  sms: string;
  fec?: boolean;
  status?: "queued" | "sent_offline" | "settled_ack";
  ackTxHashPrefix?: string;
}

interface OfflinePhonePaneProps {
  vaultContractId: string;
  networkPassphrase: string;
  relayerPublicKey: string;
  accounts: OfflineWalletIdentity[];
  activeMuxId: string;
  onSelectAccount: (muxId: string) => void;
  onRefreshAccount: (muxId: string) => Promise<void>;
  onAddAccount: (identity: OfflineWalletIdentity) => void;
  onPacketGenerated: (packet: Uint8Array, digestHex: string, sms: string) => void;
  onAudioLoopbackTransmit: (pcm: Float32Array, sampleRate: number, packet: Uint8Array) => void;
  onSendSimulatedSms: (sms: string) => Promise<boolean>;
  outbox: QueuedOfflineIntent[];
  onAddToOutbox: (item: QueuedOfflineIntent) => void;
  onRemoveFromOutbox: (id: string) => void;
  onRelayOutboxItem: (item: QueuedOfflineIntent) => Promise<boolean>;
  onBatchSettleOutbox: (items: QueuedOfflineIntent[]) => Promise<boolean>;
  onMarkOutboxAck: (nonce: number, txHashPrefix: string, status: number) => void;
  lastAck?: { nonce: number; txHashPrefix: string; status: number; source: string } | null;
  loopbackEnabled?: boolean;
  relayBusy: boolean;
  standalone?: boolean;
}

export function OfflinePhonePane({
  vaultContractId,
  networkPassphrase,
  relayerPublicKey,
  accounts,
  activeMuxId,
  onSelectAccount,
  onRefreshAccount,
  onAddAccount,
  onPacketGenerated,
  onAudioLoopbackTransmit,
  onSendSimulatedSms,
  outbox,
  onAddToOutbox,
  onRemoveFromOutbox,
  onRelayOutboxItem,
  onBatchSettleOutbox,
  onMarkOutboxAck,
  lastAck = null,
  loopbackEnabled = false,
  relayBusy,
  standalone = false,
}: OfflinePhonePaneProps) {
  const wallet = accounts.find((a) => a.muxId === activeMuxId) || accounts[0] || null;
  const otherAccounts = accounts.filter((a) => a.muxId !== wallet?.muxId);
  const sw = useOfflineServiceWorker();

  const [activeTab, setActiveTab] = useState<string>("pay");
  const [deliveryMethod, setDeliveryMethod] = useState<string>("chirp");
  const [encodingMode, setEncodingMode] = useState<string>("rs");
  const useFec = encodingMode === "rs";
  const [recipientMuxId, setRecipientMuxId] = useState("2002");
  const [amount, setAmount] = useState("12.50");
  const [smsString, setSmsString] = useState<string>("");
  const [lastSignedPacket, setLastSignedPacket] = useState<Uint8Array | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playProgress, setPlayProgress] = useState(0);
  const [liveLevels, setLiveLevels] = useState<number[] | undefined>(undefined);
  const [ackListening, setAckListening] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Controlled dialogs
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [depositAmount, setDepositAmount] = useState("50");
  const [depositing, setDepositing] = useState(false);
  const [freighterBusy, setFreighterBusy] = useState(false);
  const [freighterAddress, setFreighterAddress] = useState<string | null>(null);
  const [depositResult, setDepositResult] = useState<{
    txHash: string;
    explorerUrl: string;
  } | null>(null);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [newMuxId, setNewMuxId] = useState(() =>
    String(3000 + Math.floor(Math.random() * 6000))
  );
  const [registering, setRegistering] = useState(false);

  // Withdraw tab state
  const [withdrawDest, setWithdrawDest] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("5.00");
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawResult, setWithdrawResult] = useState<{
    txHash: string;
    explorerUrl: string;
    amountTokens: string;
  } | null>(null);

  const playbackRef = useRef<ChirpPlaybackHandle | null>(null);
  const ackMicRef = useRef<MicListenerHandle | null>(null);

  useEffect(() => {
    if (!withdrawDest && relayerPublicKey) {
      setWithdrawDest(relayerPublicKey);
    }
  }, [relayerPublicKey, withdrawDest]);

  useEffect(() => {
    if (wallet && recipientMuxId === wallet.muxId && otherAccounts[0]) {
      setRecipientMuxId(otherAccounts[0].muxId);
    }
  }, [wallet, recipientMuxId, otherAccounts]);

  useEffect(() => {
    return () => {
      playbackRef.current?.stop();
      ackMicRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    setSmsString("");
    setLastSignedPacket(null);
  }, [wallet?.nonce, wallet?.muxId, amount, recipientMuxId, encodingMode]);

  const walletOutbox = outbox.filter((o) => o.senderMuxId === wallet?.muxId);
  const pendingOutbox = walletOutbox.filter((o) => o.status !== "settled_ack");

  const nextAvailableNonce = () => {
    if (!wallet) return 1;
    const maxQueued = pendingOutbox.reduce((max, item) => Math.max(max, item.nonce), wallet.nonce);
    return maxQueued + 1;
  };

  const stopAckListening = () => {
    ackMicRef.current?.stop();
    ackMicRef.current = null;
    setAckListening(false);
  };

  const beginAckMicListening = async () => {
    stopAckListening();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    try {
      setAckListening(true);
      const handle = await startAckMicListener(
        (decoded) => {
          ackMicRef.current = null;
          setAckListening(false);
          onMarkOutboxAck(
            decoded.ack.nonce,
            decoded.ack.txHashPrefixHex,
            decoded.ack.status
          );
          setStatusMsg(
            `Acoustic ACK received offline for nonce ${decoded.ack.nonce} (tx: ${decoded.ack.txHashPrefixHex}...).`
          );
        },
        {
          timeoutMs: 12_000,
          onTimeout: () => {
            ackMicRef.current = null;
            setAckListening(false);
          },
        }
      );
      ackMicRef.current = handle;
    } catch {
      setAckListening(false);
    }
  };

  const signOfflineIntent = (useQueueNonce = false) => {
    if (!wallet) throw new Error("Account is still loading.");
    if (!vaultContractId) throw new Error("Vault contract ID is not configured.");
    const targetMux = recipientMuxId.trim();
    if (!/^\d+$/.test(targetMux) || BigInt(targetMux) <= 0n) {
      throw new Error("Recipient mux ID must be a positive integer.");
    }

    const kp = Keypair.fromSecret(wallet.secretKey);
    const nonce = useQueueNonce ? nextAvailableNonce() : wallet.nonce + 1;
    const expiryLedger = (wallet.latestLedger || 1_000_000) + 500;
    const header = {
      versionOp: OP_INTERNAL_TRANSFER,
      senderMuxId: BigInt(wallet.muxId),
      recipientMuxId: BigInt(targetMux),
      amountUnits: tokensToUnits(amount),
      nonce,
      expiryLedger,
    };

    const headerBytes = encodeHeader(header);
    const contractHash = new Uint8Array(StrKey.decodeContract(vaultContractId));
    const digest = computeCanonicalDigest(networkPassphrase, contractHash, headerBytes);
    const signature = new Uint8Array(kp.sign(Buffer.from(digest)));
    const packet = packPacket(header, signature);
    const wireBytes = useFec ? rsEncode(packet) : packet;
    const sms = encodeSms(packet, { fec: useFec });
    return {
      packet,
      wireBytes,
      digestHex: bytesToHex(digest),
      sms,
      nonce,
      expiryLedger,
      recipientMuxId: targetMux,
      fec: useFec,
    };
  };

  const playPacketAudio = (
    packet: Uint8Array,
    digestHex: string,
    sms: string,
    triggerLoopback: boolean,
    opts: { fec?: boolean; autoListenAck?: boolean } = {}
  ) => {
    const fecEnabled = opts.fec ?? useFec;
    const wireBytes = fecEnabled && packet.length === 93 ? rsEncode(packet) : packet;
    setLastSignedPacket(packet);
    setSmsString(sms);
    onPacketGenerated(wireBytes, digestHex, sms);

    stopAckListening();
    setPlaying(true);
    setPlayProgress(0);
    const handle = playFskChirp(
      packet,
      (bins, progress) => {
        setPlayProgress(progress);
        const sampled: number[] = [];
        const step = Math.max(1, Math.floor(bins.length / 24));
        for (let i = 0; i < 24; i++) {
          sampled.push(Math.max(0.1, bins[i * step] / 255));
        }
        setLiveLevels(sampled);
      },
      () => {
        setPlaying(false);
        setPlayProgress(0);
        setLiveLevels(undefined);
        if (opts.autoListenAck && (standalone || !loopbackEnabled)) {
          beginAckMicListening();
        }
      },
      { fec: fecEnabled }
    );
    playbackRef.current = handle;
    setStatusMsg(
      `Broadcasting ${handle.durationSec.toFixed(1)}s ${
        fecEnabled ? "RS-FEC (109B)" : "raw (93B)"
      } FSK chirp at 150 bps.`
    );

    if (triggerLoopback) {
      onAudioLoopbackTransmit(handle.pcm, handle.sampleRate, wireBytes);
    }
  };

  const handlePrimarySendAction = () => {
    setErrorMsg(null);
    setStatusMsg(null);

    if (deliveryMethod === "chirp") {
      if (playing) {
        playbackRef.current?.stop();
        setPlaying(false);
        return;
      }
      try {
        const signed = signOfflineIntent(false);
        // Track chirp in Outbox as SENT (OFFLINE) so two-way Acoustic ACK flips it to SETTLED ON STELLAR
        const alreadyTracked = outbox.some(
          (o) => o.senderMuxId === wallet!.muxId && o.nonce === signed.nonce
        );
        if (!alreadyTracked) {
          onAddToOutbox({
            id: `${wallet!.muxId}-${signed.nonce}-${Date.now()}`,
            createdAt: new Date().toLocaleTimeString(),
            senderMuxId: wallet!.muxId,
            recipientMuxId: signed.recipientMuxId,
            amountTokens: Number(amount).toFixed(2),
            nonce: signed.nonce,
            expiryLedger: signed.expiryLedger,
            packetHex: bytesToHex(signed.packet),
            digestHex: signed.digestHex,
            sms: signed.sms,
            fec: signed.fec,
            status: "sent_offline",
          });
        }
        playPacketAudio(signed.packet, signed.digestHex, signed.sms, true, {
          fec: signed.fec,
          autoListenAck: true,
        });
      } catch (e) {
        setPlaying(false);
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
      return;
    }

    if (deliveryMethod === "sms") {
      try {
        const signed = signOfflineIntent(false);
        setLastSignedPacket(signed.packet);
        setSmsString(signed.sms);
        onPacketGenerated(signed.wireBytes, signed.digestHex, signed.sms);
        setStatusMsg(
          `Signed ${signed.fec ? "109-byte RS-FEC" : "93-byte raw"} intent offline into ${
            signed.sms.length
          } GSM SMS characters.`
        );
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
      return;
    }

    if (deliveryMethod === "queue") {
      try {
        const signed = signOfflineIntent(true);
        const item: QueuedOfflineIntent = {
          id: `${wallet!.muxId}-${signed.nonce}-${Date.now()}`,
          createdAt: new Date().toLocaleTimeString(),
          senderMuxId: wallet!.muxId,
          recipientMuxId: signed.recipientMuxId,
          amountTokens: Number(amount).toFixed(2),
          nonce: signed.nonce,
          expiryLedger: signed.expiryLedger,
          packetHex: bytesToHex(signed.packet),
          digestHex: signed.digestHex,
          sms: signed.sms,
          fec: signed.fec,
          status: "queued",
        };
        onAddToOutbox(item);
        setLastSignedPacket(signed.packet);
        onPacketGenerated(signed.wireBytes, signed.digestHex, signed.sms);
        setStatusMsg(`Queued offline payment with nonce ${signed.nonce} in Outbox.`);
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const handleDownloadWav = () => {
    setErrorMsg(null);
    try {
      let pkt = lastSignedPacket;
      let nonceNum = wallet ? wallet.nonce + 1 : 1;
      if (!pkt) {
        const signed = signOfflineIntent(false);
        pkt = signed.packet;
        nonceNum = signed.nonce;
        setLastSignedPacket(pkt);
        setSmsString(signed.sms);
        onPacketGenerated(signed.wireBytes, signed.digestHex, signed.sms);
      }
      const filename = `chirplet-mux${wallet?.muxId || "1001"}-n${nonceNum}.wav`;
      downloadPacketWav(pkt, filename, { fec: useFec });
      setStatusMsg(
        `Saved ${filename} (${useFec ? "109B RS-FEC" : "93B raw"}). Drop it onto any relay terminal to settle.`
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDepositMuxed = async () => {
    if (!wallet) return;
    setDepositing(true);
    setErrorMsg(null);
    setDepositResult(null);
    try {
      const res = await fetch("/api/account/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          muxId: wallet.muxId,
          amountTokens: Number.parseFloat(depositAmount),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Deposit failed");
      setDepositResult({ txHash: data.txHash, explorerUrl: data.explorerUrl });
      await onRefreshAccount(wallet.muxId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDepositing(false);
    }
  };

  const handleDepositFromFreighter = async () => {
    if (!wallet) return;
    setFreighterBusy(true);
    setErrorMsg(null);
    setDepositResult(null);
    try {
      const userAddress = await connectFreighterWallet();
      setFreighterAddress(userAddress);
      const amtNum = Number.parseFloat(depositAmount);

      let prepRes = await fetch("/api/account/deposit/freighter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prepare",
          fromPublicKey: userAddress,
          muxId: wallet.muxId,
          amountTokens: amtNum,
        }),
      });
      let prep = await prepRes.json();
      if (!prepRes.ok) throw new Error(prep.error || "Could not prepare Freighter deposit");

      // Step 1 (one-time per Testnet wallet): add CHIRP trustline and drip Testnet CHIRP
      if (prep.needsTrustline) {
        setStatusMsg("Step 1/2: Approve CHIRP trustline in Freighter (auto-funds Testnet CHIRP)...");
        const signedTrustXdr = await signWithFreighter(
          prep.xdr,
          prep.networkPassphrase || networkPassphrase,
          userAddress
        );
        const trustSubRes = await fetch("/api/account/deposit/freighter", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "submit",
            signedXdr: signedTrustXdr,
            fromPublicKey: userAddress,
            amountTokens: amtNum,
          }),
        });
        const trustSub = await trustSubRes.json();
        if (!trustSubRes.ok) {
          throw new Error(trustSub.error || "Could not add CHIRP trustline");
        }

        setStatusMsg("Step 2/2: Approve deposit_muxed to W... address in Freighter...");
        prepRes = await fetch("/api/account/deposit/freighter", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "prepare",
            fromPublicKey: userAddress,
            muxId: wallet.muxId,
            amountTokens: amtNum,
          }),
        });
        prep = await prepRes.json();
        if (!prepRes.ok) throw new Error(prep.error || "Could not prepare Freighter deposit");
      }

      const signedXdr = await signWithFreighter(
        prep.xdr,
        prep.networkPassphrase || networkPassphrase,
        userAddress
      );

      const subRes = await fetch("/api/account/deposit/freighter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          signedXdr,
          muxId: wallet.muxId,
        }),
      });
      const sub = await subRes.json();
      if (!subRes.ok) throw new Error(sub.error || "Freighter deposit failed on-chain");

      setStatusMsg(null);
      setDepositResult({ txHash: sub.txHash, explorerUrl: sub.explorerUrl });
      await onRefreshAccount(wallet.muxId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setFreighterBusy(false);
    }
  };

  const handleUseFreighterWithdrawAddress = async () => {
    setErrorMsg(null);
    setFreighterBusy(true);
    try {
      const addr = await connectFreighterWallet();
      setFreighterAddress(addr);
      setWithdrawDest(addr);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setFreighterBusy(false);
    }
  };

  const handleWithdraw = async () => {
    if (!wallet || !vaultContractId) return;
    setWithdrawing(true);
    setErrorMsg(null);
    setWithdrawResult(null);
    try {
      const amtNum = Number.parseFloat(withdrawAmount);
      if (!Number.isFinite(amtNum) || amtNum <= 0) {
        throw new Error("Enter a positive withdrawal amount.");
      }
      const dest = withdrawDest.trim();
      if (!StrKey.isValidEd25519PublicKey(dest)) {
        throw new Error("Destination must be a valid Stellar G address.");
      }

      const amountStroops = BigInt(Math.round(amtNum * 10_000_000));
      const nonce = wallet.nonce + 1;
      const expiryLedger = (wallet.latestLedger || 1_000_000) + 500;
      const contractHash = new Uint8Array(StrKey.decodeContract(vaultContractId));
      const destXdr = new Uint8Array(new Address(dest).toScVal().toXDR());
      const digest = computeCanonicalWithdrawDigest(
        networkPassphrase,
        contractHash,
        BigInt(wallet.muxId),
        amountStroops,
        nonce,
        expiryLedger,
        destXdr
      );

      const kp = Keypair.fromSecret(wallet.secretKey);
      const signature = new Uint8Array(kp.sign(Buffer.from(digest)));

      const res = await fetch("/api/account/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          muxId: wallet.muxId,
          destination: dest,
          amountStroops: amountStroops.toString(),
          nonce,
          expiryLedger,
          signatureHex: bytesToHex(signature),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Withdrawal failed");
      setWithdrawResult({
        txHash: data.txHash,
        explorerUrl: data.explorerUrl,
        amountTokens: data.amountTokens,
      });
      await onRefreshAccount(wallet.muxId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setWithdrawing(false);
    }
  };

  const handleRegisterNewAccount = async () => {
    setRegistering(true);
    setErrorMsg(null);
    try {
      const kp = Keypair.random();
      const pubkeyHex = bytesToHex(new Uint8Array(kp.rawPublicKey()));
      const res = await fetch("/api/account/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          muxId: newMuxId.trim(),
          pubkeyHex,
          starterDepositTokens: 25,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Registration failed");

      onAddAccount({
        muxId: data.muxId,
        secretKey: kp.secret(),
        publicKey: kp.publicKey(),
        muxedAddress: data.muxedAddress,
        balanceTokens: data.balanceTokens,
        nonce: data.nonce,
        latestLedger: data.latestLedger,
        label: `Wallet ${data.muxId}`,
      });
      setRegisterOpen(false);
      setNewMuxId(String(3000 + Math.floor(Math.random() * 6000)));
      setStatusMsg(`Registered sub-account ${data.muxId} with 25.00 CHIRP.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRegistering(false);
    }
  };

  const handleBatchSettleAll = async () => {
    if (pendingOutbox.length === 0) return;
    const sorted = [...pendingOutbox].sort((a, b) => a.nonce - b.nonce);
    await onBatchSettleOutbox(sorted);
  };

  const primaryFooterLabel =
    activeTab === "pay"
      ? deliveryMethod === "chirp"
        ? playing
          ? "Stop chirp"
          : `Send ${amount || "0"} CHIRP`
        : deliveryMethod === "sms"
        ? "Create single SMS"
        : "Queue payment"
      : activeTab === "outbox"
      ? `Batch settle all (${pendingOutbox.length})`
      : "Sign and withdraw";

  return (
    <section
      aria-label="Offline wallet"
      className={standalone ? "mx-auto flex w-full max-w-sm flex-col gap-4" : "flex flex-col gap-4"}
    >
      {/* Account switcher row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChipGroup>
          {accounts.map((acct) => (
            <Chip
              key={acct.muxId}
              pressed={acct.muxId === wallet?.muxId}
              onPressedChange={() => onSelectAccount(acct.muxId)}
            >
              {acct.label}
            </Chip>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRegisterOpen(true)}
          >
            <Icon icon={Add} size={12} />
            New wallet
          </Button>
        </ChipGroup>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Sync balance"
          pending={syncing}
          disabled={!wallet}
          onClick={async () => {
            if (!wallet) return;
            setSyncing(true);
            try {
              await onRefreshAccount(wallet.muxId);
            } finally {
              setSyncing(false);
            }
          }}
        >
          <Icon icon={Retry} size={14} />
        </Button>
      </div>

      {/* Main Wallet Shell Card: Balance Panel + Action Tabs Panel + Footer */}
      <Card>
        <Panel className="flex flex-col gap-3 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="type-caption text-text-2">Available vault balance</div>
              <div className="data mt-0.5 flex items-baseline gap-2">
                <span className="type-title text-text-1">
                  {wallet ? wallet.balanceTokens : "0.00"}
                </span>
                <span className="type-label text-ok-text">CHIRP</span>
              </div>
            </div>
            <Status status="ok" size="sm">
              {sw ? "Offline ready (SW cached)" : "Offline ready"}
            </Status>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-faint pt-3">
            <span className="type-caption text-text-2">
              mux <span className="mono text-text-1">{wallet?.muxId ?? "none"}</span> · Next nonce{" "}
              <span className="data text-text-1">{wallet ? wallet.nonce + 1 : 1}</span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={!wallet}
              onClick={() => {
                setDepositResult(null);
                setReceiveOpen(true);
              }}
            >
              <Icon icon={ArrowDown} size={12} />
              Receive and deposit
            </Button>
          </div>
        </Panel>

        <Panel className="flex flex-col gap-3 p-4">
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList size="sm">
              <TabsTrigger value="pay">Send</TabsTrigger>
              <TabsTrigger value="outbox">
                Outbox
                {walletOutbox.length > 0 && <TabsCount>{walletOutbox.length}</TabsCount>}
              </TabsTrigger>
              <TabsTrigger value="withdraw">Withdraw</TabsTrigger>
            </TabsList>

            {/* SEND TAB */}
            <TabsContent value="pay" className="flex flex-col gap-3 pt-1">
              <Field>
                <FieldLabel>Amount</FieldLabel>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  trailing={<span className="type-label-sm text-text-2">CHIRP</span>}
                />
                <ChipGroup className="pt-1">
                  {["5.00", "12.50", "25.00", "50.00"].map((preset) => (
                    <Chip
                      key={preset}
                      pressed={amount === preset}
                      onPressedChange={() => setAmount(preset)}
                    >
                      {preset}
                    </Chip>
                  ))}
                </ChipGroup>
              </Field>

              <Field>
                <FieldLabel>Recipient mux ID</FieldLabel>
                <Input
                  value={recipientMuxId}
                  onChange={(e) => setRecipientMuxId(e.target.value)}
                  placeholder="2002"
                />
                {otherAccounts.length > 0 && (
                  <ChipGroup className="pt-1">
                    {otherAccounts.slice(0, 3).map((acct) => (
                      <Chip
                        key={acct.muxId}
                        pressed={recipientMuxId === acct.muxId}
                        onPressedChange={() => setRecipientMuxId(acct.muxId)}
                      >
                        {acct.label} ({acct.muxId})
                      </Chip>
                    ))}
                  </ChipGroup>
                )}
              </Field>

              <Field>
                <FieldLabel>Delivery method</FieldLabel>
                <SegmentedControl
                  aria-label="Delivery method"
                  size="sm"
                  fill
                  value={deliveryMethod}
                  onValueChange={setDeliveryMethod}
                >
                  <SegmentedControlItem value="chirp">Chirp</SegmentedControlItem>
                  <SegmentedControlItem value="sms">SMS</SegmentedControlItem>
                  <SegmentedControlItem value="queue">Queue</SegmentedControlItem>
                </SegmentedControl>
              </Field>

              <Field>
                <FieldLabel>Wire framing</FieldLabel>
                <SegmentedControl
                  aria-label="Wire framing"
                  size="sm"
                  fill
                  value={encodingMode}
                  onValueChange={setEncodingMode}
                >
                  <SegmentedControlItem value="rs">RS-FEC (109B)</SegmentedControlItem>
                  <SegmentedControlItem value="raw">Raw (93B)</SegmentedControlItem>
                </SegmentedControl>
              </Field>

              {playing && (
                <AcousticStage state="active" levels={liveLevels} className="py-4">
                  <div className="flex flex-col gap-2 rounded-overlay border border-line bg-paper p-3">
                    <Status status="running" size="sm" live>
                      Transmitting {useFec ? "109B RS-FEC" : "93B raw"} chirp
                    </Status>
                    <Progress value={Math.round(playProgress * 100)} size="sm">
                      <ProgressLabel>Acoustic FSK frame</ProgressLabel>
                      <ProgressValue />
                    </Progress>
                  </div>
                </AcousticStage>
              )}

              {!playing && ackListening && (
                <AcousticStage state="active" className="py-3">
                  <div className="flex items-center justify-between gap-2 rounded-overlay border border-line bg-paper p-3">
                    <Status status="running" size="sm" live>
                      Listening for settlement ACK (12s)
                    </Status>
                    <Button variant="ghost" size="sm" onClick={stopAckListening}>
                      <Icon icon={MicrophoneOff} size={12} />
                      Stop
                    </Button>
                  </div>
                </AcousticStage>
              )}

              {!playing && !ackListening && lastAck && (
                <Alert status="ok">
                  <AlertTitle>Settled on Stellar (Acoustic ACK)</AlertTitle>
                  <AlertDescription>
                    Nonce {lastAck.nonce} confirmed via {lastAck.source} · tx{" "}
                    <span className="mono">{lastAck.txHashPrefix}...</span>
                  </AlertDescription>
                </Alert>
              )}

              {smsString && (
                <div className="flex flex-col gap-2.5 rounded-overlay border border-line-faint bg-field p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="type-label-sm text-text-1">Shareable SMS and claim note</span>
                    <Badge>{smsString.length} / 160 chars</Badge>
                  </div>
                  <Input
                    mode="copy"
                    size="sm"
                    value={smsString}
                    aria-label="Single SMS payload"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <a
                        href={`/claim?p=${encodeURIComponent(smsString)}`}
                        className="inline-flex items-center gap-1 type-caption text-ok-text hover:underline"
                      >
                        Open claim card
                        <Icon icon={External} size={12} />
                      </a>
                      <a
                        href={`sms:?&body=${encodeURIComponent(smsString)}`}
                        className="inline-flex items-center gap-1 type-caption text-text-2 hover:text-text-1 hover:underline"
                      >
                        Open in Messages
                        <Icon icon={Send} size={12} />
                      </a>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      pending={relayBusy}
                      onClick={() => onSendSimulatedSms(smsString)}
                    >
                      <Icon icon={Send} size={12} />
                      Relay via simulated SMS
                    </Button>
                  </div>
                </div>
              )}
            </TabsContent>

            {/* OUTBOX TAB */}
            <TabsContent value="outbox" className="pt-1">
              {walletOutbox.length === 0 ? (
                <Empty variant="plain" size="sm">
                  <EmptyHeader>
                    <EmptyTitle icon={Time}>No queued payments</EmptyTitle>
                    <EmptyDescription>
                      Choose Queue offline in Send to sign sequential nonces without internet, then
                      settle them in 1 Soroban batch transaction.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ItemGroup variant="plain">
                  {walletOutbox
                    .sort((a, b) => a.nonce - b.nonce)
                    .map((item) => (
                      <Item key={item.id} size="sm">
                        <ItemContent>
                          <ItemTitle>
                            <span className="data">{item.amountTokens} CHIRP</span> to mux{" "}
                            <span className="mono">{item.recipientMuxId}</span>
                          </ItemTitle>
                          <ItemDescription>
                            Nonce {item.nonce} · {item.createdAt}
                            {item.status === "settled_ack" && item.ackTxHashPrefix
                              ? ` · tx ${item.ackTxHashPrefix}...`
                              : ""}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          {item.status === "settled_ack" ? (
                            <Badge variant="ok" size="sm">
                              Settled on Stellar
                            </Badge>
                          ) : (
                            <>
                              {item.status === "sent_offline" ? (
                                <Badge variant="warn" size="sm">
                                  Sent (offline)
                                </Badge>
                              ) : null}
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={relayBusy}
                                onClick={() => onRelayOutboxItem(item)}
                              >
                                Relay
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Play chirp for nonce ${item.nonce}`}
                            onClick={() =>
                              playPacketAudio(
                                hexToBytes(item.packetHex),
                                item.digestHex,
                                item.sms,
                                false,
                                { fec: item.fec ?? true, autoListenAck: true }
                              )
                            }
                          >
                            <Icon icon={Play} size={12} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Download WAV for nonce ${item.nonce}`}
                            onClick={() =>
                              downloadPacketWav(
                                hexToBytes(item.packetHex),
                                `chirplet-mux${item.senderMuxId}-n${item.nonce}.wav`,
                                { fec: item.fec ?? true }
                              )
                            }
                          >
                            <Icon icon={Download} size={12} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove queued nonce ${item.nonce}`}
                            onClick={() => onRemoveFromOutbox(item.id)}
                          >
                            <Icon icon={TrashCan} size={12} />
                          </Button>
                        </ItemActions>
                      </Item>
                    ))}
                </ItemGroup>
              )}
            </TabsContent>

            {/* WITHDRAW TAB */}
            <TabsContent value="withdraw" className="flex flex-col gap-3 pt-1">
              <Field>
                <FieldLabel>Destination Stellar address</FieldLabel>
                <Input
                  value={withdrawDest}
                  onChange={(e) => setWithdrawDest(e.target.value)}
                  placeholder="G..."
                />
                <FieldDescription>
                  Pre-filled with the funded Testnet relayer address (already holds a CHIRP
                  trustline) for 1-click testing, or enter/connect any Stellar G address holding a
                  CHIRP trustline.
                </FieldDescription>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    pending={freighterBusy}
                    onClick={handleUseFreighterWithdrawAddress}
                  >
                    {freighterAddress ? "Use connected Freighter" : "Use Freighter address"}
                  </Button>
                  {relayerPublicKey && withdrawDest !== relayerPublicKey && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setWithdrawDest(relayerPublicKey)}
                    >
                      Use funded relayer address
                    </Button>
                  )}
                </div>
              </Field>

              <Field>
                <FieldLabel>Withdrawal amount</FieldLabel>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={withdrawAmount}
                  onChange={(e) => setWithdrawAmount(e.target.value)}
                  trailing={<span className="type-label-sm text-text-2">CHIRP</span>}
                />
              </Field>

              {withdrawResult && (
                <Alert status="ok">
                  <AlertTitle>Withdrew {withdrawResult.amountTokens} CHIRP</AlertTitle>
                  <AlertDescription>
                    Confirmed on Stellar Testnet.{" "}
                    <a
                      href={withdrawResult.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline"
                    >
                      View transaction
                      <Icon icon={External} size={12} />
                    </a>
                  </AlertDescription>
                </Alert>
              )}
            </TabsContent>
          </Tabs>
        </Panel>

        {/* Shell footer: meta + quiet secondary + ONE primary glass button */}
        <CardFooter className="flex-wrap">
          <CardMeta>
            {activeTab === "pay"
              ? deliveryMethod === "chirp"
                ? `${useFec ? "109B RS-FEC" : "93B raw"} · 150 bps`
                : deliveryMethod === "sms"
                ? `${useFec ? "151" : "129"}-char SMS`
                : `Next nonce ${nextAvailableNonce()}`
              : activeTab === "outbox"
              ? `${pendingOutbox.length} pending · 1 tx`
              : `OP_WITHDRAW · Nonce ${wallet ? wallet.nonce + 1 : 1}`}
          </CardMeta>

          {activeTab === "pay" && (
            <>
              {(standalone || !loopbackEnabled) && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => (ackListening ? stopAckListening() : beginAckMicListening())}
                >
                  <Icon icon={ackListening ? MicrophoneOff : Microphone} size={12} />
                  {ackListening ? "Stop ACK" : "Listen ACK"}
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                disabled={!wallet}
                onClick={handleDownloadWav}
              >
                <Icon icon={Download} size={12} />
                Save WAV
              </Button>
            </>
          )}

          <Button
            variant={activeTab === "pay" && playing ? "destructive" : "confirm"}
            size="sm"
            pending={
              (activeTab === "outbox" && relayBusy) ||
              (activeTab === "withdraw" && withdrawing)
            }
            disabled={
              activeTab === "pay"
                ? !wallet || (relayBusy && !playing)
                : activeTab === "outbox"
                ? pendingOutbox.length === 0
                : !wallet
            }
            onClick={() => {
              if (activeTab === "pay") handlePrimarySendAction();
              else if (activeTab === "outbox") handleBatchSettleAll();
              else handleWithdraw();
            }}
          >
            <Icon
              icon={
                activeTab === "withdraw"
                  ? ArrowUpRight
                  : activeTab === "pay" && playing
                  ? Stop
                  : Send
              }
              size={12}
            />
            {primaryFooterLabel}
          </Button>
        </CardFooter>
      </Card>

      {statusMsg && (
        <Alert status="neutral" dismissKey={statusMsg}>
          <AlertDescription>{statusMsg}</AlertDescription>
        </Alert>
      )}

      {errorMsg && (
        <Alert status="fail">
          <AlertTitle>Wallet error</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      )}

      {/* Controlled Dialog: Receive & Deposit to CAP-0084 W... address */}
      <Dialog open={receiveOpen} onOpenChange={setReceiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Receive to muxed address</DialogTitle>
            <DialogDescription>
              Deposit CHIRP into {wallet?.label ?? "this wallet"} using its CAP-0084 W address.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            {wallet && (
              <>
                <div className="flex flex-col items-center gap-2">
                  <QrCodeSvg value={wallet.muxedAddress} size={160} />
                  <span className="type-caption text-text-2">
                    mux <span className="mono text-text-1">{wallet.muxId}</span>
                  </span>
                </div>

                <Field>
                  <FieldLabel>CAP-0084 muxed contract address</FieldLabel>
                  <Input
                    mode="copy"
                    value={wallet.muxedAddress}
                    aria-label="Muxed contract address"
                  />
                </Field>

                <Field>
                  <FieldLabel>Testnet top-up amount</FieldLabel>
                  <ChipGroup>
                    {["25", "50", "100"].map((amt) => (
                      <Chip
                        key={amt}
                        pressed={depositAmount === amt}
                        onPressedChange={() => setDepositAmount(amt)}
                      >
                        {amt} CHIRP
                      </Chip>
                    ))}
                  </ChipGroup>
                </Field>

                {statusMsg && (
                  <Alert status="neutral">
                    <AlertDescription>{statusMsg}</AlertDescription>
                  </Alert>
                )}

                {errorMsg && (
                  <Alert status="fail">
                    <AlertTitle>Deposit error</AlertTitle>
                    <AlertDescription>{errorMsg}</AlertDescription>
                  </Alert>
                )}

                {depositResult && (
                  <Alert status="ok">
                    <AlertTitle>Deposit confirmed</AlertTitle>
                    <AlertDescription>
                      <a
                        href={depositResult.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline"
                      >
                        View deposit on StellarExpert
                        <Icon icon={External} size={12} />
                      </a>
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}
          </DialogBody>
          <DialogFooter className="flex-wrap">
            <DialogClose render={<Button variant="secondary" size="sm">Close</Button>} />
            <Button
              variant="secondary"
              size="sm"
              pending={freighterBusy}
              disabled={!wallet || depositing}
              onClick={handleDepositFromFreighter}
            >
              Fund from Freighter
            </Button>
            <Button
              variant="confirm"
              size="sm"
              pending={depositing}
              disabled={!wallet || freighterBusy}
              onClick={handleDepositMuxed}
            >
              Top up {depositAmount} CHIRP
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Controlled Dialog: Register New Sub-Account */}
      <Dialog open={registerOpen} onOpenChange={setRegisterOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create offline wallet</DialogTitle>
            <DialogDescription>
              Generates a local Ed25519 keypair, registers the mux ID on Stellar Testnet, and
              deposits 25 CHIRP.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field>
              <FieldLabel>64-bit mux ID</FieldLabel>
              <Input
                value={newMuxId}
                onChange={(e) => setNewMuxId(e.target.value)}
                placeholder="4004"
              />
            </Field>
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" size="sm">Cancel</Button>} />
            <Button
              variant="primary"
              size="sm"
              pending={registering}
              onClick={handleRegisterNewAccount}
            >
              Create wallet
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
