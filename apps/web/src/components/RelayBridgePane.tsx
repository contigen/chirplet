"use client";

import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/glaze/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardMeta,
  CardTitle,
} from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Switch } from "@/components/glaze/ui/switch";
import { Field, FieldLabel } from "@/components/glaze/ui/field";
import { Input, InputAction } from "@/components/glaze/ui/input";
import { Status } from "@/components/glaze/ui/status";
import { Badge } from "@/components/glaze/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/glaze/ui/alert";
import { Progress, ProgressLabel, ProgressValue } from "@/components/glaze/ui/progress";
import {
  Steps,
  Step,
  StepIndicator,
  StepSeparator,
  StepText,
  StepTitle,
  StepTrigger,
} from "@/components/glaze/ui/steps";
import {
  AttachmentDrop,
  AttachmentDropDescription,
  AttachmentDropTitle,
  AttachmentDropTrigger,
} from "@/components/glaze/ui/attachment";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMeta,
  ItemTitle,
} from "@/components/glaze/ui/item";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/glaze/ui/empty-state";
import { Truncate } from "@/components/glaze/ui/truncate";
import {
  Icon,
  External,
  FileAudio,
  Microphone,
  MicrophoneOff,
  Retry,
  Send,
  Sparkle,
  TrashCan,
  Warning,
} from "@/components/glaze/icon";
import {
  demodulateWavFile,
  startMicFskListener,
  type MicListenerHandle,
  type MicTelemetry,
} from "@/lib/audioModem";
import type { OfflineWalletIdentity } from "./OfflinePhonePane";
import { PacketInspector, type PacketHealReport } from "./PacketInspector";
import { AcousticStage } from "./AcousticStage";

export type PipelineStage =
  | "idle"
  | "capture"
  | "decode"
  | "crc_check"
  | "soroban_verify"
  | "settled"
  | "blocked_crc"
  | "blocked_onchain";

export interface SettlementRecord {
  id: string;
  timestamp: string;
  transport: string;
  txHash: string;
  explorerUrl: string;
  senderMuxId: string;
  recipientMuxId: string;
  amountTokens: string;
  senderBalanceAfter: string;
  recipientBalanceAfter: string;
  nonce: number;
  rawHex: string;
}

export interface RelayerStats {
  relayerPublicKey: string;
  feePerIntentTokens: string;
  balanceTokens: string;
  sessionEarnedTokens: string;
  sessionSettledIntents: number;
}

interface RelayBridgePaneProps {
  accounts: OfflineWalletIdentity[];
  relayerStats?: RelayerStats | null;
  showLoopbackToggle?: boolean;
  loopbackEnabled: boolean;
  onToggleLoopback: (enabled: boolean) => void;
  autoAckEnabled: boolean;
  onToggleAutoAck: (enabled: boolean) => void;
  ackChirping: boolean;
  lastAckSummary: string | null;
  onLoopbackAck?: () => void;
  inspectedPacket: Uint8Array | null;
  inspectedDigestHex: string | null;
  inspectedSource: string;
  healReport: PacketHealReport | null;
  pipelineStage: PipelineStage;
  relayBusy: boolean;
  relayLog: string | null;
  relayError: string | null;
  securityProofBanner: {
    kind: "crc" | "replay" | "rs_heal";
    message: string;
    explorerUrl?: string;
  } | null;
  settlements: SettlementRecord[];
  pendingOutboxCount: number;
  onBatchSettlePending: () => Promise<void>;
  onClearSettlements: () => void;
  onSubmitSms: (sms: string) => Promise<boolean>;
  onSubmitPacketBytes: (packet: Uint8Array, transport: string) => Promise<boolean>;
  onTestTamper: () => Promise<void>;
  onTestRsHeal: () => Promise<void>;
  onTestReplay: () => Promise<void>;
  standalone?: boolean;
}

const PIPELINE_STEPS = [
  { step: 1, title: "Capture" },
  { step: 2, title: "Decode" },
  { step: 3, title: "CRC-16" },
  { step: 4, title: "Soroban" },
  { step: 5, title: "Settled" },
] as const;

function pipelineValue(stage: PipelineStage): number {
  switch (stage) {
    case "idle":
      return 0;
    case "capture":
      return 1;
    case "decode":
      return 2;
    case "crc_check":
    case "blocked_crc":
      return 3;
    case "soroban_verify":
    case "blocked_onchain":
      return 4;
    case "settled":
      return 6;
  }
}

export function RelayBridgePane({
  accounts,
  relayerStats = null,
  showLoopbackToggle = true,
  loopbackEnabled,
  onToggleLoopback,
  autoAckEnabled,
  onToggleAutoAck,
  ackChirping,
  lastAckSummary,
  onLoopbackAck,
  inspectedPacket,
  inspectedDigestHex,
  inspectedSource,
  healReport,
  pipelineStage,
  relayBusy,
  relayLog,
  relayError,
  securityProofBanner,
  settlements,
  pendingOutboxCount,
  onBatchSettlePending,
  onClearSettlements,
  onSubmitSms,
  onSubmitPacketBytes,
  onTestTamper,
  onTestRsHeal,
  onTestReplay,
  standalone = false,
}: RelayBridgePaneProps) {
  const [micActive, setMicActive] = useState(false);
  const [telemetry, setTelemetry] = useState<MicTelemetry | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [manualSms, setManualSms] = useState("");
  const micRef = useRef<MicListenerHandle | null>(null);

  useEffect(() => {
    return () => {
      micRef.current?.stop();
    };
  }, []);

  const toggleMicrophone = async () => {
    setMicError(null);
    if (micActive) {
      micRef.current?.stop();
      micRef.current = null;
      setMicActive(false);
      setTelemetry(null);
      return;
    }

    try {
      const handle = await startMicFskListener(
        (decoded) => {
          // Stop listening automatically once a valid FSK packet is captured
          micRef.current?.stop();
          micRef.current = null;
          setMicActive(false);
          setTelemetry(null);
          onSubmitPacketBytes(decoded.packet, "FSK microphone");
        },
        (t) => setTelemetry(t),
        (err) => setMicError(err)
      );
      micRef.current = handle;
      setMicActive(true);
    } catch (e) {
      setMicError(
        e instanceof Error ? e.message : "Microphone permission was denied or unavailable."
      );
    }
  };

  const handleWavFiles = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setMicError(null);
    try {
      const decoded = await demodulateWavFile(file);
      await onSubmitPacketBytes(decoded.packet, "WAV audio");
    } catch (e) {
      setMicError(e instanceof Error ? e.message : "Could not decode WAV file.");
    }
  };

  const handleSmsRelaySubmit = async () => {
    if (!manualSms.trim()) return;
    const ok = await onSubmitSms(manualSms.trim());
    if (ok) setManualSms("");
  };

  const norm1200 = telemetry ? Math.min(100, Math.round(Math.sqrt(telemetry.power1200) * 18)) : 0;
  const norm1800 = telemetry ? Math.min(100, Math.round(Math.sqrt(telemetry.power1800) * 18)) : 0;
  const currentStep = pipelineValue(pipelineStage);

  return (
    <section
      aria-label="Relay terminal"
      className={standalone ? "mx-auto flex w-full max-w-2xl flex-col gap-4" : "flex flex-col gap-4"}
    >
      {/* Card 1: Live Vault Ledger + Settlement Pipeline + Acoustic/SMS Capture */}
      <Card>
        {accounts.length > 0 && (
          <Panel>
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-line-faint">
              <span className="type-label text-text-1">Live vault balances</span>
              <Status status={relayBusy ? "running" : "ok"} size="sm" live>
                {relayBusy ? "Relaying" : "Relayer online"}
              </Status>
            </div>
            <ItemGroup variant="plain">
              {accounts.slice(0, 4).map((acct) => (
                <Item key={acct.muxId} size="sm">
                  <ItemContent>
                    <ItemTitle>{acct.label}</ItemTitle>
                    <ItemDescription>
                      mux <span className="mono">{acct.muxId}</span> · Nonce {acct.nonce}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="data type-label text-text-1">
                      {acct.balanceTokens}{" "}
                      <span className="text-ok-text">CHIRP</span>
                    </span>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
            {relayerStats && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-faint px-3 py-2.5">
                <div className="flex flex-col">
                  <span className="type-label-sm text-text-1">Kiosk relayer economics</span>
                  <span className="type-caption text-text-2">
                    Earns +{relayerStats.feePerIntentTokens} CHIRP on-chain per settled payment
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="ok">
                    Session +{relayerStats.sessionEarnedTokens} CHIRP
                  </Badge>
                  <span className="data type-caption text-text-2">
                    Vault relayer: {relayerStats.balanceTokens} CHIRP
                  </span>
                </div>
              </div>
            )}
          </Panel>
        )}

        <Panel className="flex flex-col gap-4 p-4">
          {/* 5-Stage Settlement Flow: horizontal on wide screens, vertical on narrow phones */}
          {(["horizontal", "vertical"] as const).map((orient) => (
            <Steps
              key={orient}
              value={currentStep}
              orientation={orient}
              size="sm"
              aria-label="Settlement pipeline"
              className={orient === "horizontal" ? "hidden sm:flex" : "flex sm:hidden"}
            >
              {PIPELINE_STEPS.map((s) => {
                let state: "done" | "current" | "upcoming" | "pending" | "error" | undefined;
                if (pipelineStage === "blocked_crc" && s.step === 3) state = "error";
                else if (pipelineStage === "blocked_onchain" && s.step === 4) state = "error";
                else if (
                  (pipelineStage === "capture" && s.step === 1) ||
                  (pipelineStage === "decode" && s.step === 2) ||
                  (pipelineStage === "crc_check" && s.step === 3) ||
                  (pipelineStage === "soroban_verify" && s.step === 4)
                ) {
                  state = "pending";
                }
                return (
                  <Step key={s.step} step={s.step} state={state}>
                    <StepTrigger>
                      <StepIndicator />
                      <StepText>
                        <StepTitle>{s.title}</StepTitle>
                      </StepText>
                    </StepTrigger>
                    {s.step < 5 && <StepSeparator />}
                  </Step>
                );
              })}
            </Steps>
          ))}

          {/* Direct Audio Loopback & Two-Way Acoustic ACK Settings */}
          <div className="flex flex-col gap-2">
            {showLoopbackToggle && (
              <div className="flex items-center justify-between gap-3 rounded-overlay border border-line-faint bg-field px-3 py-2.5">
                <div>
                  <div className="type-label text-text-1">Audio loopback</div>
                  <div className="type-caption text-text-2">
                    Routes synthesized PCM directly to the Goertzel demodulator for quiet rooms.
                  </div>
                </div>
                <Switch
                  aria-label="Audio loopback"
                  checked={loopbackEnabled}
                  onCheckedChange={onToggleLoopback}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 rounded-overlay border border-line-faint bg-field px-3 py-2.5">
              <div>
                <div className="type-label text-text-1">Auto-chirp acoustic ACK</div>
                <div className="type-caption text-text-2">
                  Emits a 1s 14-byte ACK chirp (400 ms guard) with the Stellar tx hash after
                  settlement.
                </div>
              </div>
              <Switch
                aria-label="Auto-chirp acoustic ACK"
                checked={autoAckEnabled}
                onCheckedChange={onToggleAutoAck}
              />
            </div>

            {ackChirping && (
              <div className="flex items-center justify-between gap-2 rounded-overlay border border-line bg-paper px-3 py-2">
                <Status status="running" size="sm" live>
                  Chirping 14-byte settlement ACK (0xAA 0x55 0x0E)
                </Status>
                <Badge>150 bps · 1.0s</Badge>
              </div>
            )}

            {!ackChirping && lastAckSummary && showLoopbackToggle && onLoopbackAck && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-overlay border border-line-faint bg-field px-3 py-2">
                <span className="type-caption text-text-2">{lastAckSummary}</span>
                <Button variant="secondary" size="sm" onClick={onLoopbackAck}>
                  Loopback ACK to phone
                </Button>
              </div>
            )}

            {pendingOutboxCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-overlay border border-line-faint bg-field px-3 py-2">
                <span className="type-caption text-text-2">
                  {pendingOutboxCount} offline payment{pendingOutboxCount === 1 ? "" : "s"} queued in
                  outbox
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  pending={relayBusy}
                  onClick={onBatchSettlePending}
                >
                  Batch settle all (1 tx)
                </Button>
              </div>
            )}
          </div>

          {/* Live Microphone Acoustic Stage + Dual-Tone Meter */}
          {micActive && (
            <AcousticStage
              state="active"
              levels={Array.from({ length: 24 }, (_, idx) => {
                const mix = idx % 2 === 0 ? norm1200 : norm1800;
                const bell = 1 - Math.abs(idx - 11.5) / 13;
                return Math.max(0.12, Math.min(1, (mix / 100) * bell + 0.15 * bell));
              })}
              className="py-4"
            >
              <div className="flex flex-col gap-2.5 rounded-overlay border border-line bg-paper p-3">
                <div className="flex items-center justify-between gap-2">
                  <Status status="running" size="sm" live>
                    Listening for FSK preamble
                  </Status>
                  <span className="type-caption text-text-2">
                    {telemetry?.dominantTone === "1"
                      ? "1800 Hz (bit 1)"
                      : telemetry?.dominantTone === "0"
                      ? "1200 Hz (bit 0)"
                      : "Scanning"}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Progress mode="meter" size="sm" value={norm1200} max={100}>
                    <ProgressLabel>1200 Hz (bit 0)</ProgressLabel>
                    <ProgressValue />
                  </Progress>
                  <Progress mode="meter" size="sm" value={norm1800} max={100}>
                    <ProgressLabel>1800 Hz (bit 1)</ProgressLabel>
                    <ProgressValue />
                  </Progress>
                </div>
              </div>
            </AcousticStage>
          )}

          {/* WAV Audio Dropzone */}
          <AttachmentDrop
            variant="zone"
            accept=".wav,audio/wav"
            multiple={false}
            onFiles={handleWavFiles}
          >
            <Icon icon={FileAudio} size={16} />
            <AttachmentDropTitle>Drop a Chirplet WAV file</AttachmentDropTitle>
            <AttachmentDropDescription>
              Demodulates 16-bit mono FSK audio and relays to Stellar Testnet.
            </AttachmentDropDescription>
            <AttachmentDropTrigger>Choose WAV file</AttachmentDropTrigger>
          </AttachmentDrop>

          {/* Single SMS Relay Field */}
          <Field>
            <FieldLabel>Single SMS relay (Twilio / Africa&apos;s Talking TwiML-ready)</FieldLabel>
            <Input
              value={manualSms}
              onChange={(e) => setManualSms(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSmsRelaySubmit();
                }
              }}
              placeholder="Paste STL1:... SMS payload (129 or 151 chars)"
              trailing={
                <InputAction
                  size="text"
                  variant="secondary"
                  disabled={relayBusy || !manualSms.trim()}
                  onClick={handleSmsRelaySubmit}
                >
                  <Icon icon={Send} size={12} />
                  Relay SMS
                </InputAction>
              }
            />
          </Field>
        </Panel>

        <CardFooter>
          <CardMeta>1200/1800 Hz Goertzel · Local CRC-16 gate</CardMeta>
          <Button
            variant={micActive ? "destructive" : "primary"}
            size="sm"
            onClick={toggleMicrophone}
          >
            <Icon icon={micActive ? MicrophoneOff : Microphone} size={12} />
            {micActive ? "Stop microphone" : "Listen with microphone"}
          </Button>
        </CardFooter>
      </Card>

      {/* Live Alerts & Interactive Security Proof Results */}
      {securityProofBanner && (
        <Alert status="ok">
          <AlertTitle>
            {securityProofBanner.kind === "crc"
              ? "Tamper rejected locally before RPC"
              : securityProofBanner.kind === "rs_heal"
              ? "Reed-Solomon RS(109, 93) healed 4/8 bytes & settled"
              : "Replay rejected on-chain by Soroban"}
          </AlertTitle>
          <AlertDescription>
            {securityProofBanner.message}
            {securityProofBanner.explorerUrl ? (
              <>
                {" "}
                <a
                  href={securityProofBanner.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  View on StellarExpert
                  <Icon icon={External} size={12} />
                </a>
              </>
            ) : null}
          </AlertDescription>
        </Alert>
      )}

      {relayLog && !securityProofBanner && (
        <Alert status="ok" dismissKey={relayLog}>
          <AlertDescription>{relayLog}</AlertDescription>
        </Alert>
      )}

      {(relayError || micError) && !securityProofBanner && (
        <Alert status="fail">
          <AlertTitle>Relay rejected</AlertTitle>
          <AlertDescription>{relayError || micError}</AlertDescription>
        </Alert>
      )}

      {/* Card 2: Protocol Inspector + Security Verification Actions */}
      <Card>
        <CardContent>
          <PacketInspector
            packetBytes={inspectedPacket}
            digestHex={inspectedDigestHex}
            sourceLabel={inspectedSource}
            healReport={healReport}
          />
        </CardContent>
        <CardFooter className="flex-wrap">
          <CardMeta>Verify RS-FEC self-heal, CRC-16 gate, and replay protection</CardMeta>
          <Button
            variant="secondary"
            size="sm"
            disabled={relayBusy || (!inspectedPacket && accounts.length === 0)}
            onClick={onTestRsHeal}
          >
            <Icon icon={Sparkle} size={12} />
            Corrupt 4 bytes &amp; self-heal
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={relayBusy || !inspectedPacket}
            onClick={onTestTamper}
          >
            <Icon icon={Warning} size={12} />
            Flip one bit
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={relayBusy || settlements.length === 0}
            onClick={onTestReplay}
          >
            <Icon icon={Retry} size={12} />
            Replay last payment
          </Button>
        </CardFooter>
      </Card>

      {/* Card 3: Settled Payment Receipts */}
      <Card>
        <CardHeader>
          <CardTitle>Settled payments</CardTitle>
          <CardDescription>
            Confirmed Soroban v30 settlements with 0.001 CHIRP relayer fee.
          </CardDescription>
          {settlements.length > 0 && (
            <CardAction>
              <Button variant="ghost" size="sm" onClick={onClearSettlements}>
                <Icon icon={TrashCan} size={12} />
                Clear
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent flush>
          {settlements.length === 0 ? (
            <Empty variant="plain" size="sm">
              <EmptyHeader>
                <EmptyTitle>No settlements yet</EmptyTitle>
                <EmptyDescription>
                  Send an acoustic chirp, drop a WAV file, or relay an STL1 SMS to settle on
                  Stellar Testnet.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ItemGroup variant="plain">
              {settlements.map((s) => (
                <Item key={s.id}>
                  <ItemContent>
                    <ItemTitle>
                      <span className="data">{s.amountTokens} CHIRP</span> · mux{" "}
                      <span className="mono">{s.senderMuxId}</span> to mux{" "}
                      <span className="mono">{s.recipientMuxId}</span>
                    </ItemTitle>
                    <ItemDescription>
                      {s.timestamp} · Nonce {s.nonce} · Balances {s.senderBalanceAfter} /{" "}
                      {s.recipientBalanceAfter} CHIRP
                    </ItemDescription>
                  </ItemContent>
                  <ItemMeta>
                    <Badge>{s.transport}</Badge>
                  </ItemMeta>
                  <ItemActions>
                    <a
                      href={s.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-1 transition hover:border-line-control"
                    >
                      <Truncate position="middle" tail={6} className="mono max-w-28">
                        {s.txHash}
                      </Truncate>
                      <Icon icon={External} size={12} />
                    </a>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
