"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { OP_INTERNAL_TRANSFER, packPacket, tokensToUnits } from "@chirplet/protocol";
import { AppShell } from "./AppShell";
import { AcousticStage } from "./AcousticStage";
import { Button } from "@/components/glaze/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardMeta,
  CardTitle,
} from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Badge } from "@/components/glaze/ui/badge";
import { Status } from "@/components/glaze/ui/status";
import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@/components/glaze/ui/data-list";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/glaze/ui/item";
import {
  Icon,
  ArrowRight,
  ArrowUpRight,
  External,
  FileAudio,
  Microphone,
  Play,
  Send,
  Sparkle,
  Stop,
  Terminal,
} from "@/components/glaze/icon";
import { playFskChirp, type ChirpPlaybackHandle } from "@/lib/audioModem";

const DEFAULT_VAULT_CONTRACT_ID = "CCOPQVRM23C7A5NB2GEBBCBH3BKOGHEZAL5EGXMTCAHUY2RULVAS7K3C";
const RS_HEAL_TX_HASH = "5d0936a443ab7983af4b67d34c06cd398fdb643aef86c3c5584bcd58965f9222";
const BATCH_TX_HASH = "8afc6f51f6e91e22ed6c9e566f75713f50687ff7f6bff923cb7263fdf020dabf";
const DEPOSIT_TX_HASH = "21d175e684babbaeebb2df68e3847538031bf4665a3bda3d4a1073e6684e3750";

const BENCHMARK_ROWS = [
  { profile: "1. Clean loopback", raw: "100% (20/20)", rs: "100% (20/20)", healed: "0.00 B/pkt" },
  { profile: "2. Room noise (15 dB AWGN)", raw: "100% (20/20)", rs: "100% (20/20)", healed: "0.00 B/pkt" },
  { profile: "3. Street market (8 dB AWGN)", raw: "100% (20/20)", rs: "100% (20/20)", healed: "0.00 B/pkt" },
  { profile: "4. Speaker tilt (±18 dB)", raw: "100% (20/20)", rs: "100% (20/20)", healed: "0.00 B/pkt" },
  { profile: "5. ±0.5% drift + 4 burst errors", raw: "0% (0/20)", rs: "100% (20/20)", healed: "4.00 B/pkt" },
] as const;

function buildDemoSamplePacket(): Uint8Array {
  const sig = new Uint8Array(64);
  for (let i = 0; i < 64; i++) sig[i] = (i * 19 + 7) & 0xff;
  return packPacket(
    {
      versionOp: OP_INTERNAL_TRANSFER,
      senderMuxId: 1001n,
      recipientMuxId: 2002n,
      amountUnits: tokensToUnits("12.50"),
      nonce: 1,
      expiryLedger: 6_400_000,
    },
    sig
  );
}

export function LandingPage() {
  const [vaultContractId, setVaultContractId] = useState(DEFAULT_VAULT_CONTRACT_ID);
  const [playingSample, setPlayingSample] = useState(false);
  const [liveLevels, setLiveLevels] = useState<number[] | undefined>(undefined);
  const playbackRef = useRef<ChirpPlaybackHandle | null>(null);

  useEffect(() => {
    fetch("/api/account/demo")
      .then((r) => r.json())
      .then((d) => {
        if (d.vaultContractId) setVaultContractId(d.vaultContractId);
      })
      .catch(() => {});
    return () => {
      playbackRef.current?.stop();
    };
  }, []);

  const toggleSampleChirp = () => {
    if (playingSample) {
      playbackRef.current?.stop();
      playbackRef.current = null;
      setPlayingSample(false);
      setLiveLevels(undefined);
      return;
    }

    const packet = buildDemoSamplePacket();
    setPlayingSample(true);
    playbackRef.current = playFskChirp(
      packet,
      (bins) => {
        const sampled: number[] = [];
        const step = Math.max(1, Math.floor(bins.length / 28));
        for (let i = 0; i < 28; i++) {
          sampled.push(Math.max(0.12, bins[i * step] / 255));
        }
        setLiveLevels(sampled);
      },
      () => {
        playbackRef.current = null;
        setPlayingSample(false);
        setLiveLevels(undefined);
      },
      { fec: true }
    );
  };

  return (
    <AppShell vaultContractId={vaultContractId}>
      <div className="flex flex-col gap-10 pb-8">
        {/* HERO SECTION */}
        <section className="grid grid-cols-1 items-center gap-8 pt-2 lg:grid-cols-12">
          <div className="flex flex-col gap-5 lg:col-span-6">
            <div className="flex flex-wrap items-center gap-2">
              <Status status="ok" size="sm">
                Live on Stellar Protocol 30 Testnet
              </Status>
              <Badge>CAP-0084 W... Vault</Badge>
              <Badge>RS(109, 93) FEC</Badge>
            </div>

            <div className="flex flex-col gap-3">
              <h1 className="type-title text-text-1">
                Pay offline by sound or single SMS. Settle on Stellar.
              </h1>
              <p className="max-w-(--measure) type-body text-text-2">
                Built for emerging-market shoppers and corner kiosks where mobile data drops out
                and today&apos;s only offline rail is custodial mobile money. Sign a 93-byte
                Ed25519 payment in Airplane Mode, chirp it through market noise, and receive a
                1-second acoustic receipt back on-chain.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="primary"
                size="lg"
                render={<Link href="/studio" />}
                nativeButton={false}
              >
                Open interactive Studio
                <Icon icon={ArrowRight} size={14} />
              </Button>
              <Button
                variant="secondary"
                size="lg"
                render={<Link href="/phone" />}
                nativeButton={false}
              >
                Launch Offline Phone PWA
              </Button>
              <Button
                variant="ghost"
                size="lg"
                render={<Link href="/relay" />}
                nativeButton={false}
              >
                Merchant Relay
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3 border-t border-line-faint pt-4 sm:grid-cols-4">
              <div>
                <div className="data type-heading text-text-1">109 B</div>
                <div className="type-caption text-text-2">RS-FEC wire packet</div>
              </div>
              <div>
                <div className="data type-heading text-ok-text">100%</div>
                <div className="type-caption text-text-2">100-pkt noise recovery</div>
              </div>
              <div>
                <div className="data type-heading text-text-1">1.0 s</div>
                <div className="type-caption text-text-2">Two-way acoustic ACK</div>
              </div>
              <div>
                <div className="data type-heading text-text-1">151 ch</div>
                <div className="type-caption text-text-2">Fits 1 GSM SMS</div>
              </div>
            </div>
          </div>

          {/* RIGHT HERO: LIVE MARKET CHECKOUT STAGE */}
          <div className="lg:col-span-6">
            <AcousticStage state={playingSample ? "active" : "idle"} levels={liveLevels}>
              <Card>
                <Panel className="flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <Status status={playingSample ? "running" : "ok"} size="sm" live>
                      {playingSample
                        ? "Playing 1200/1800 Hz RS-FEC chirp"
                        : "Market counter flow · Live protocol"}
                    </Status>
                    <Badge variant="ok">+0.001 CHIRP relay fee</Badge>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 border-b border-line-faint pb-3">
                    <div>
                      <div className="type-caption text-text-2">Offline buyer to kiosk</div>
                      <div className="data mt-0.5 flex items-baseline gap-2">
                        <span className="type-title text-text-1">12.50</span>
                        <span className="type-label text-ok-text">CHIRP</span>
                      </div>
                    </div>
                    <Badge>0xAA 0x55 0x6D</Badge>
                  </div>

                  <DataList variant="plain">
                    <DataListItem>
                      <DataListLabel>Buyer (Airplane Mode)</DataListLabel>
                      <DataListValue>
                        Amara · <span className="mono">mux 1001</span> (CAP-0084{" "}
                        <span className="mono">W...</span>)
                      </DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Merchant Relay (4G)</DataListLabel>
                      <DataListValue>
                        Kofi&apos;s Kiosk · <span className="mono">mux 2002</span>
                      </DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Noise protection</DataListLabel>
                      <DataListValue>RS(109, 93) heals up to 8 corrupted bytes</DataListValue>
                    </DataListItem>
                    <DataListItem>
                      <DataListLabel>Offline receipt</DataListLabel>
                      <DataListValue>
                        14-byte ACK chirp (<span className="mono">0xAA 0x55 0x0E</span>)
                      </DataListValue>
                    </DataListItem>
                  </DataList>
                </Panel>

                <CardFooter className="flex-wrap">
                  <CardMeta>1200 / 1800 Hz · 150 bps FSK</CardMeta>
                  <Button variant="secondary" size="sm" onClick={toggleSampleChirp}>
                    <Icon icon={playingSample ? Stop : Play} size={12} />
                    {playingSample ? "Stop chirp" : "Hear sample chirp"}
                  </Button>
                  <Button
                    variant="confirm"
                    size="sm"
                    render={<Link href="/studio" />}
                    nativeButton={false}
                  >
                    Try live settlement
                    <Icon icon={ArrowUpRight} size={12} />
                  </Button>
                </CardFooter>
              </Card>
            </AcousticStage>
          </div>
        </section>

        {/* USER STORY: AMARA & KOFI */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 className="type-heading text-text-1">
              Built for the cash belt, not just fiber Wi-Fi
            </h2>
            <p className="max-w-(--measure) type-body-sm text-text-2">
              In open-air markets across Lagos, Nairobi, and Manila, mobile data drops mid-checkout
              and telco USSD wallets take 2–5% fees with full custody. Every layer of Chirplet is
              designed around one real daily transaction.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Card>
              <Panel className="flex h-full flex-col gap-2.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <Badge>01 · Offline shopper</Badge>
                  <Status status="ok" size="sm">
                    Airplane Mode
                  </Status>
                </div>
                <h3 className="type-heading-sm text-text-1">Amara pays with zero mobile data</h3>
                <p className="type-body-sm text-text-2">
                  Amara opens the cached <span className="mono">/phone</span> PWA with no signal.
                  Her Ed25519 key stays on-device, mapped to a zero-deployment CAP-0084{" "}
                  <span className="mono">W...</span> sub-account. She taps Send, and her speaker
                  emits a 6-second RS-FEC payment chirp or generates one 151-character SMS.
                </p>
              </Panel>
            </Card>

            <Card>
              <Panel className="flex h-full flex-col gap-2.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <Badge>02 · Market merchant</Badge>
                  <Badge variant="ok">+0.001 CHIRP fee</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">
                  Kofi relays, earns, and chirps a receipt
                </h3>
                <p className="type-body-sm text-text-2">
                  Kofi&apos;s counter phone captures the chirp through loud street noise, heals up
                  to 8 corrupted bytes via <span className="mono">RS(109, 93)</span>, settles on
                  Soroban v30, earns the on-chain relayer fee, and chirps a 1-second 14-byte ACK
                  back so Amara sees <strong>Settled on Stellar</strong> while still offline.
                </p>
              </Panel>
            </Card>

            <Card>
              <Panel className="flex h-full flex-col gap-2.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <Badge>03 · Cell tower outage</Badge>
                  <Badge>1 atomic tx</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">
                  Offline outbox settles in one batch
                </h3>
                <p className="type-body-sm text-text-2">
                  When the whole market loses reception during a power cut, Kofi keeps queuing
                  signed offline payments all afternoon. When 4G returns, one tap calls{" "}
                  <span className="mono">execute_batch</span> to settle every payment atomically in
                  a single Stellar transaction.
                </p>
              </Panel>
            </Card>
          </div>
        </section>

        {/* PROOF GRID: BENCHMARK + LIVE TESTNET VERIFICATION */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <Card className="lg:col-span-6">
            <CardHeader>
              <CardTitle>Deterministic modem stress benchmark</CardTitle>
              <CardDescription>
                100 synthetic 44.1 kHz FSK packets across 5 degraded acoustic channel profiles (
                <span className="mono">npm run bench:modem</span>).
              </CardDescription>
            </CardHeader>
            <CardContent flush>
              <ItemGroup variant="plain">
                {BENCHMARK_ROWS.map((row) => (
                  <Item key={row.profile} size="sm">
                    <ItemContent>
                      <ItemTitle>{row.profile}</ItemTitle>
                      <ItemDescription>
                        Raw CRC-16: <span className="data">{row.raw}</span> · Avg healed:{" "}
                        <span className="data">{row.healed}</span>
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Badge variant="ok">RS-FEC {row.rs}</Badge>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </CardContent>
            <CardFooter>
              <CardMeta>Total: Raw 80/100 (80%) vs. RS-FEC 100/100 (100%)</CardMeta>
              <Button
                variant="secondary"
                size="sm"
                render={<Link href="/studio" />}
                nativeButton={false}
              >
                <Icon icon={Sparkle} size={12} />
                Run 4-byte self-heal live
              </Button>
            </CardFooter>
          </Card>

          <Card className="lg:col-span-6">
            <CardHeader>
              <CardTitle>Verified Stellar Testnet artifacts</CardTitle>
              <CardDescription>
                Every contract entrypoint, RS-FEC self-heal settlement, and atomic batch below is
                confirmed live on Stellar Protocol 30 Testnet.
              </CardDescription>
            </CardHeader>
            <CardContent flush>
              <ItemGroup variant="plain">
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>Soroban v30 Vault (CAP-0084 + execute_batch)</ItemTitle>
                    <ItemDescription>
                      <span className="mono">{vaultContractId}</span>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <a
                      href={`https://lab.stellar.org/r/testnet/contract/${vaultContractId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-1 transition hover:border-line-control"
                    >
                      Stellar Lab
                      <Icon icon={External} size={12} />
                    </a>
                  </ItemActions>
                </Item>

                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>RS-FEC 4-byte self-heal settlement (12.50 CHIRP)</ItemTitle>
                    <ItemDescription>
                      Corrupted 4 bytes pre-modulation · Healed 4/8B · Settled live
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <a
                      href={`https://stellar.expert/explorer/testnet/tx/${RS_HEAL_TX_HASH}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-1 transition hover:border-line-control"
                    >
                      <span className="mono">{RS_HEAL_TX_HASH.slice(0, 8)}...</span>
                      <Icon icon={External} size={12} />
                    </a>
                  </ItemActions>
                </Item>

                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>Atomic execute_batch (2 offline payments, 1 tx)</ItemTitle>
                    <ItemDescription>
                      Sequential nonces settled atomically on Stellar Testnet
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <a
                      href={`https://stellar.expert/explorer/testnet/tx/${BATCH_TX_HASH}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-1 transition hover:border-line-control"
                    >
                      <span className="mono">{BATCH_TX_HASH.slice(0, 8)}...</span>
                      <Icon icon={External} size={12} />
                    </a>
                  </ItemActions>
                </Item>

                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>CAP-0084 muxed deposit (250.00 CHIRP to W...)</ItemTitle>
                    <ItemDescription>
                      Standard SEP-41 token deposit routed by 64-bit mux ID
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <a
                      href={`https://stellar.expert/explorer/testnet/tx/${DEPOSIT_TX_HASH}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-1 transition hover:border-line-control"
                    >
                      <span className="mono">{DEPOSIT_TX_HASH.slice(0, 8)}...</span>
                      <Icon icon={External} size={12} />
                    </a>
                  </ItemActions>
                </Item>
              </ItemGroup>
            </CardContent>
            <CardFooter>
              <CardMeta>
                Live: Soroban v30, RS-FEC, FSK, ACK, TwiML SMS · Simulated: carrier SMSC &amp; PSTN
              </CardMeta>
            </CardFooter>
          </Card>
        </section>

        {/* FOUR READY-TO-TEST SURFACES */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 className="type-heading text-text-1">Test every surface live</h2>
            <p className="type-body-sm text-text-2">
              Try the split-screen Studio on one laptop, or open Phone on your mobile device in
              Airplane Mode and Relay on your laptop for a real over-the-air acoustic checkout.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <Panel className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-center justify-between">
                  <Icon icon={Terminal} size={16} />
                  <Badge variant="ok">Best first look</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">Judge Studio</h3>
                <p className="type-body-sm text-text-2">
                  Side-by-side Offline Phone and Relay with silent loopback, 4-byte RS self-heal,
                  ACK round-trip, and atomic batching.
                </p>
              </Panel>
              <CardFooter>
                <CardMeta>/studio</CardMeta>
                <Button
                  variant="secondary"
                  size="sm"
                  render={<Link href="/studio" />}
                  nativeButton={false}
                >
                  Open
                  <Icon icon={ArrowRight} size={12} />
                </Button>
              </CardFooter>
            </Card>

            <Card>
              <Panel className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-center justify-between">
                  <Icon icon={Send} size={16} />
                  <Badge>PWA cached</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">Offline Phone</h3>
                <p className="type-body-sm text-text-2">
                  Airplane-Mode wallet with CAP-0084 W... receive QR, Freighter deposit/withdraw,
                  FSK chirp, SMS, and 12s ACK mic listener.
                </p>
              </Panel>
              <CardFooter>
                <CardMeta>/phone</CardMeta>
                <Button
                  variant="secondary"
                  size="sm"
                  render={<Link href="/phone" />}
                  nativeButton={false}
                >
                  Open
                  <Icon icon={ArrowRight} size={12} />
                </Button>
              </CardFooter>
            </Card>

            <Card>
              <Panel className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-center justify-between">
                  <Icon icon={Microphone} size={16} />
                  <Badge>TwiML ready</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">Merchant Relay</h3>
                <p className="type-body-sm text-text-2">
                  Counter terminal with bandpass mic decoder, auto-chirp 14B ACK, live relayer
                  earnings counter, and Twilio/Africa&apos;s Talking SMS webhook.
                </p>
              </Panel>
              <CardFooter>
                <CardMeta>/relay</CardMeta>
                <Button
                  variant="secondary"
                  size="sm"
                  render={<Link href="/relay" />}
                  nativeButton={false}
                >
                  Open
                  <Icon icon={ArrowRight} size={12} />
                </Button>
              </CardFooter>
            </Card>

            <Card>
              <Panel className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-center justify-between">
                  <Icon icon={FileAudio} size={16} />
                  <Badge>Async note</Badge>
                </div>
                <h3 className="type-heading-sm text-text-1">Claim Audio Note</h3>
                <p className="type-body-sm text-text-2">
                  Drop a shared 6-second .WAV payment chirp or paste an STL1 link sent over
                  WhatsApp or SMS and settle it on Stellar anytime.
                </p>
              </Panel>
              <CardFooter>
                <CardMeta>/claim</CardMeta>
                <Button
                  variant="secondary"
                  size="sm"
                  render={<Link href="/claim" />}
                  nativeButton={false}
                >
                  Open
                  <Icon icon={ArrowRight} size={12} />
                </Button>
              </CardFooter>
            </Card>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
