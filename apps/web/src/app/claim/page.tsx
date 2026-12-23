"use client";

import React, { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  bytesToHex,
  decodeSms,
  encodeSms,
  inspectPacket,
  unitsToTokens,
  type DecodedPacket,
} from "@chirplet/protocol";
import { AppShell } from "@/components/AppShell";
import { AcousticStage } from "@/components/AcousticStage";
import { PacketInspector } from "@/components/PacketInspector";
import { Card, CardContent, CardFooter, CardMeta } from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Button } from "@/components/glaze/ui/button";
import { Status } from "@/components/glaze/ui/status";
import { Badge } from "@/components/glaze/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/glaze/ui/alert";
import { Field, FieldLabel } from "@/components/glaze/ui/field";
import { Input, InputAction } from "@/components/glaze/ui/input";
import {
  AttachmentDrop,
  AttachmentDropDescription,
  AttachmentDropTitle,
  AttachmentDropTrigger,
} from "@/components/glaze/ui/attachment";
import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@/components/glaze/ui/data-list";
import {
  Icon,
  Check,
  Download,
  External,
  FileAudio,
  Play,
  Stop,
} from "@/components/glaze/icon";
import {
  demodulateWavFile,
  downloadPacketWav,
  playFskChirp,
  type ChirpPlaybackHandle,
} from "@/lib/audioModem";

function ClaimAudioContent() {
  const searchParams = useSearchParams();
  const [vaultContractId, setVaultContractId] = useState("");
  const [packet, setPacket] = useState<DecodedPacket | null>(null);
  const [inputCode, setInputCode] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [liveLevels, setLiveLevels] = useState<number[] | undefined>(undefined);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState<{
    txHash: string;
    explorerUrl: string;
    amountTokens: string;
    recipientBalance: string;
  } | null>(null);

  const playbackRef = useRef<ChirpPlaybackHandle | null>(null);

  useEffect(() => {
    fetch("/api/account/demo")
      .then((r) => r.json())
      .then((d) => setVaultContractId(d.vaultContractId || ""))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const param = searchParams.get("p");
    if (!param) return;
    try {
      const normalized = param.startsWith("STL1:") ? param : `STL1:${param}`;
      const decoded = decodeSms(normalized);
      setPacket(decoded);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Invalid Audio Cash Note link.");
    }
  }, [searchParams]);

  useEffect(() => {
    return () => {
      playbackRef.current?.stop();
    };
  }, []);

  const loadFromText = () => {
    const trimmed = inputCode.trim();
    if (!trimmed) return;
    setLoadError(null);
    setClaimError(null);
    setClaimed(null);
    try {
      let candidate = trimmed;
      if (candidate.includes("?p=")) {
        const u = new URL(candidate);
        candidate = u.searchParams.get("p") || candidate;
      }
      const normalized = candidate.startsWith("STL1:") ? candidate : `STL1:${candidate}`;
      const decoded = decodeSms(normalized);
      setPacket(decoded);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not decode STL1 payment note.");
    }
  };

  const handleWavFiles = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setLoadError(null);
    setClaimError(null);
    setClaimed(null);
    try {
      const demod = await demodulateWavFile(file);
      setPacket(inspectPacket(demod.packet));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not demodulate WAV audio note.");
    }
  };

  const togglePlay = () => {
    if (!packet) return;
    if (playing) {
      playbackRef.current?.stop();
      setPlaying(false);
      setLiveLevels(undefined);
      return;
    }
    setPlaying(true);
    playbackRef.current = playFskChirp(
      packet.raw,
      (bins) => {
        const sampled: number[] = [];
        const step = Math.max(1, Math.floor(bins.length / 30));
        for (let i = 0; i < 30; i++) {
          sampled.push(Math.max(0.1, bins[i * step] / 255));
        }
        setLiveLevels(sampled);
      },
      () => {
        setPlaying(false);
        setLiveLevels(undefined);
      }
    );
  };

  const handleClaimOnStellar = async () => {
    if (!packet) return;
    setClaiming(true);
    setClaimError(null);
    try {
      const res = await fetch("/api/relay/packet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packetHex: bytesToHex(packet.raw),
          transport: "Audio cash note",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Settlement rejected");
      }
      setClaimed({
        txHash: data.txHash,
        explorerUrl: data.explorerUrl,
        amountTokens: data.packet.amountTokens,
        recipientBalance: data.recipient.balanceTokens,
      });
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : String(e));
    } finally {
      setClaiming(false);
    }
  };

  const formatClaimAmount = (units: number) => {
    const raw = unitsToTokens(units); // e.g. "12.500" or "12.499"
    return raw.endsWith("0") ? raw.slice(0, -1) : raw;
  };

  const formattedAmount = packet ? formatClaimAmount(packet.header.amountUnits) : "0.00";

  const stageState = claimed
    ? "settled"
    : playing || claiming
    ? "active"
    : claimError || loadError
    ? "error"
    : "idle";

  return (
    <AppShell vaultContractId={vaultContractId}>
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h1 className="type-title text-text-1">Claim an audio cash note</h1>
          <p className="max-w-(--measure) type-body-sm text-text-2">
            Share a 5-second WAV chirp or STL1 link over any channel and convert it into settled
            CHIRP on Stellar later. Only the signed recipient receives the funds.
          </p>
        </div>

        <AcousticStage state={stageState} levels={liveLevels}>
          <Card>
            {packet ? (
              <>
                <Panel className="flex flex-col gap-4 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <Status
                      status={
                        claimed
                          ? "ok"
                          : claiming
                          ? "running"
                          : playing
                          ? "running"
                          : packet.crcValid
                          ? "ok"
                          : "fail"
                      }
                      size="sm"
                      live
                    >
                      {claimed
                        ? "Settled on Stellar"
                        : claiming
                        ? "Settling on Stellar"
                        : playing
                        ? "Playing 1200/1800 Hz"
                        : packet.crcValid
                        ? "Ready to claim"
                        : "Corrupted packet"}
                    </Status>
                    <div className="flex items-center gap-1.5">
                      {packet.correctedBytes && packet.correctedBytes > 0 ? (
                        <Badge variant="ok">Healed {packet.correctedBytes}/8B</Badge>
                      ) : null}
                      <Badge>{packet.fecProtected ? "109B RS-FEC" : "93B FSK note"}</Badge>
                    </div>
                  </div>

                  <div>
                    <div className="type-caption text-text-2">Signed payment note</div>
                    <div className="data mt-0.5 flex items-baseline gap-2">
                      <span className="type-title text-text-1">{formattedAmount}</span>
                      <span className="type-label text-ok-text">CHIRP</span>
                    </div>
                  </div>

                  <DataList variant="plain">
                    <DataListItem>
                      <DataListLabel>From</DataListLabel>
                      <DataListValue mono>mux {packet.header.senderMuxId.toString()}</DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Recipient</DataListLabel>
                      <DataListValue mono>
                        mux {packet.header.recipientMuxId.toString()}
                      </DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Nonce and expiry</DataListLabel>
                      <DataListValue>
                        Nonce {packet.header.nonce} · Ledger {packet.header.expiryLedger}
                      </DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Relayer fee</DataListLabel>
                      <DataListValue>0.001 CHIRP</DataListValue>
                    </DataListItem>
                  </DataList>
                </Panel>

                <CardFooter className="flex-wrap">
                  <Button variant="secondary" size="sm" onClick={togglePlay}>
                    <Icon icon={playing ? Stop : Play} size={12} />
                    {playing ? "Stop" : "Listen"}
                  </Button>
                  <Button
                    variant="secondary"
                    size="icon-sm"
                    aria-label="Download WAV audio note"
                    onClick={() =>
                      downloadPacketWav(
                        packet.raw,
                        `chirplet-mux${packet.header.senderMuxId}-n${packet.header.nonce}.wav`
                      )
                    }
                  >
                    <Icon icon={Download} size={12} />
                  </Button>
                  <Button
                    variant="confirm"
                    size="sm"
                    pending={claiming}
                    disabled={!packet.crcValid || Boolean(claimed)}
                    onClick={handleClaimOnStellar}
                  >
                    <Icon icon={Check} size={12} />
                    {claimed ? "Claimed" : `Claim ${formattedAmount} CHIRP`}
                  </Button>
                </CardFooter>
              </>
            ) : (
              <Panel className="flex flex-col gap-4 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="type-heading-sm text-text-1">Load an audio payment note</span>
                  <Badge>Async settlement</Badge>
                </div>

                <AttachmentDrop
                  variant="zone"
                  accept=".wav,audio/wav"
                  multiple={false}
                  onFiles={handleWavFiles}
                >
                  <Icon icon={FileAudio} size={16} />
                  <AttachmentDropTitle>Drop a shared Chirplet WAV file</AttachmentDropTitle>
                  <AttachmentDropDescription>
                    Demodulates the 1200/1800 Hz payment chirp and prepares on-chain redemption.
                  </AttachmentDropDescription>
                  <AttachmentDropTrigger>Choose WAV file</AttachmentDropTrigger>
                </AttachmentDrop>

                <Field>
                  <FieldLabel>Or paste an STL1 SMS or claim link</FieldLabel>
                  <Input
                    value={inputCode}
                    onChange={(e) => setInputCode(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        loadFromText();
                      }
                    }}
                    placeholder="STL1:... or /claim?p=..."
                    trailing={
                      <InputAction
                        size="text"
                        variant="confirm"
                        disabled={!inputCode.trim()}
                        onClick={loadFromText}
                      >
                        Load note
                      </InputAction>
                    }
                  />
                </Field>
              </Panel>
            )}
          </Card>
        </AcousticStage>

        {claimed && (
          <Alert status="ok">
            <AlertTitle>Claimed {claimed.amountTokens} CHIRP on Stellar Testnet</AlertTitle>
            <AlertDescription>
              Recipient balance is now {claimed.recipientBalance} CHIRP.{" "}
              <a
                href={claimed.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                View on StellarExpert
                <Icon icon={External} size={12} />
              </a>
            </AlertDescription>
          </Alert>
        )}

        {(loadError || claimError) && (
          <Alert status="fail">
            <AlertTitle>Could not redeem note</AlertTitle>
            <AlertDescription>{loadError || claimError}</AlertDescription>
          </Alert>
        )}

        {packet && (
          <Card>
            <CardContent>
              <PacketInspector
                packetBytes={packet.raw}
                sourceLabel={encodeSms(packet.raw).slice(0, 14) + "..."}
              />
            </CardContent>
            <CardFooter>
              <CardMeta>Load another WAV file or link</CardMeta>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPacket(null);
                  setClaimed(null);
                  setClaimError(null);
                  setInputCode("");
                }}
              >
                Load different note
              </Button>
            </CardFooter>
          </Card>
        )}
      </div>
    </AppShell>
  );
}

export default function ClaimPage() {
  return (
    <Suspense>
      <ClaimAudioContent />
    </Suspense>
  );
}
