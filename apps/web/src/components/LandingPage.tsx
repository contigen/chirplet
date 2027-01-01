"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { OP_INTERNAL_TRANSFER, packPacket, tokensToUnits } from "@chirplet/protocol";
import { AppShell } from "./AppShell";
import { AcousticStage } from "./AcousticStage";
import { Button } from "@/components/glaze/ui/button";
import {
  Card,
  CardFooter,
  CardMeta,
} from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Badge } from "@/components/glaze/ui/badge";
import { Status } from "@/components/glaze/ui/status";
import {
  Icon,
  ArrowRight,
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
  { profile: "Clean loopback", raw: "20/20", rs: "20/20", healed: "0.00 B", highlight: false },
  { profile: "Room noise (15 dB AWGN)", raw: "20/20", rs: "20/20", healed: "0.00 B", highlight: false },
  { profile: "Street market (8 dB AWGN)", raw: "20/20", rs: "20/20", healed: "0.00 B", highlight: false },
  { profile: "Speaker tilt (±18 dB)", raw: "20/20", rs: "20/20", healed: "0.00 B", highlight: false },
  { profile: "±0.5% clock drift + 4 burst errors", raw: "0/20", rs: "20/20", healed: "4.00 B", highlight: true },
] as const;

const SURFACES = [
  {
    href: "/studio",
    path: "/studio",
    title: "Judge Studio",
    badge: "Best first look",
    badgeVariant: "ok" as const,
    icon: Terminal,
    summary:
      "Split-screen Offline Phone and Merchant Relay with silent PCM loopback, 1-click 4-byte RS self-heal, two-way ACK, and atomic batching.",
  },
  {
    href: "/phone",
    path: "/phone",
    title: "Offline Phone PWA",
    badge: "Service Worker cached",
    badgeVariant: "neutral" as const,
    icon: Send,
    summary:
      "Runs after a hard refresh in Airplane Mode. Includes CAP-0084 W... receive QR, optional Freighter deposit/withdraw, FSK chirp, SMS, and 12s ACK listener.",
  },
  {
    href: "/relay",
    path: "/relay",
    title: "Merchant Relay",
    badge: "TwiML ready",
    badgeVariant: "neutral" as const,
    icon: Microphone,
    summary:
      "Counter terminal with live bandpass mic capture, auto-chirp 14-byte ACK, live kiosk earnings counter, and Twilio / Africa's Talking SMS webhook.",
  },
  {
    href: "/claim",
    path: "/claim",
    title: "Claim Audio Note",
    badge: "Async cash note",
    badgeVariant: "neutral" as const,
    icon: FileAudio,
    summary:
      "Drop a shared 6-second .WAV payment chirp or paste an STL1 link received over WhatsApp or SMS and settle it on Stellar anytime.",
  },
];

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
      <div className="flex flex-col">
        {/* 1. SPACIOUS CENTERED EDITORIAL HERO */}
        <section className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 py-12 text-center sm:py-16">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Status status="ok" size="sm">
              Live on Stellar Protocol 30 Testnet
            </Status>
            <Badge>CAP-0084 W... Vault</Badge>
            <Badge>RS(109, 93) FEC</Badge>
          </div>

          <div className="flex flex-col items-center gap-4">
            <h1 className="type-title text-text-1">
              Pay offline by sound or single SMS.
              <br />
              Settle on Stellar.
            </h1>
            <p className="max-w-xl type-body text-text-2">
              Built for emerging-market shoppers and corner kiosks where mobile data drops out and
              today&apos;s only offline rail is custodial mobile money. Sign a 93-byte Ed25519
              payment in Airplane Mode, chirp it through market noise, and receive a 1-second
              acoustic settlement receipt back.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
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
        </section>

        {/* 2. FLOATING GLAZE ACOUSTIC STAGE SHOWCASE */}
        <section className="mx-auto w-full max-w-2xl pb-16">
          <AcousticStage
            state={playingSample ? "active" : "idle"}
            levels={liveLevels}
            className="py-10 sm:py-12"
          >
            <Card className="mx-auto w-full max-w-md">
              <Panel className="flex flex-col gap-4 p-5">
                <div className="flex items-center justify-between gap-2">
                  <Status status={playingSample ? "running" : "ok"} size="sm" live>
                    {playingSample ? "Broadcasting 1200 / 1800 Hz" : "Market checkout · Ready"}
                  </Status>
                  <span className="mono type-caption text-text-2">0xAA 0x55 0x6D</span>
                </div>

                <div className="flex items-baseline justify-between gap-4">
                  <div className="data flex items-baseline gap-2">
                    <span className="type-title text-text-1">12.50</span>
                    <span className="type-label text-ok-text">CHIRP</span>
                  </div>
                  <span className="type-caption text-text-2">
                    Amara (<span className="mono">1001</span>) to Kofi (<span className="mono">2002</span>)
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-faint pt-3 type-caption text-text-2">
                  <span>109B RS-FEC</span>
                  <span>151-char SMS</span>
                  <span>1.0s acoustic ACK</span>
                  <span className="text-ok-text">+0.001 CHIRP relay fee</span>
                </div>
              </Panel>

              <CardFooter>
                <CardMeta>150 bps FSK · Real Web Audio</CardMeta>
                <Button variant="secondary" size="sm" onClick={toggleSampleChirp}>
                  <Icon icon={playingSample ? Stop : Play} size={12} />
                  {playingSample ? "Stop chirp" : "Hear sample chirp"}
                </Button>
              </CardFooter>
            </Card>
          </AcousticStage>

          {/* Clean open metric strip — no boxes */}
          <div className="mt-8 grid grid-cols-2 gap-6 border-t border-line-faint pt-8 text-center sm:grid-cols-4">
            <div className="flex flex-col gap-1">
              <span className="data type-heading text-text-1">109 B</span>
              <span className="type-caption text-text-2">RS-FEC wire packet</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="data type-heading text-ok-text">100%</span>
              <span className="type-caption text-text-2">100-pkt noise recovery</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="data type-heading text-text-1">1.0 s</span>
              <span className="type-caption text-text-2">Two-way acoustic ACK</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="data type-heading text-text-1">151 ch</span>
              <span className="type-caption text-text-2">Fits 1 GSM SMS</span>
            </div>
          </div>
        </section>

        {/* 3. OPEN EDITORIAL USER STORY (ZERO CARD CLUTTER) */}
        <section className="border-t border-line-faint py-16 sm:py-20">
          <div className="flex flex-col gap-12">
            <div className="flex max-w-xl flex-col gap-2">
              <span className="type-label-sm text-ok-text">The daily moment</span>
              <h2 className="type-title text-text-1">
                Built for the cash belt, not just fiber Wi-Fi
              </h2>
              <p className="type-body text-text-2">
                In open-air markets across Lagos, Nairobi, and Manila, mobile data drops
                mid-checkout and telco USSD wallets take 2–5% fees with full custody. Every layer
                of Chirplet exists for one real transaction.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-10 md:grid-cols-3 md:gap-12">
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="mono type-caption text-text-2">01</span>
                  <span className="type-caption text-text-2">Offline shopper · Airplane Mode</span>
                </div>
                <h3 className="type-heading text-text-1">Amara pays with zero mobile data</h3>
                <p className="type-body-sm text-text-2">
                  Amara opens the cached <span className="mono">/phone</span> PWA with no signal.
                  Her Ed25519 key stays on-device, mapped to a zero-deployment CAP-0084{" "}
                  <span className="mono">W...</span> sub-account. She taps Send, and her speaker
                  emits a 6-second RS-FEC payment chirp or generates one 151-character SMS.
                </p>
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="mono type-caption text-text-2">02</span>
                  <span className="type-caption text-ok-text">
                    Market merchant · +0.001 CHIRP fee
                  </span>
                </div>
                <h3 className="type-heading text-text-1">
                  Kofi relays, earns, and chirps a receipt
                </h3>
                <p className="type-body-sm text-text-2">
                  Kofi&apos;s counter phone captures the chirp through loud street noise, heals up
                  to 8 corrupted bytes via <span className="mono">RS(109, 93)</span>, settles on
                  Soroban v30, earns the on-chain relayer fee, and chirps a 1-second 14-byte ACK
                  back so Amara sees Settled on Stellar while still offline.
                </p>
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="mono type-caption text-text-2">03</span>
                  <span className="type-caption text-text-2">Power cut · 1 atomic Soroban tx</span>
                </div>
                <h3 className="type-heading text-text-1">
                  Offline outbox settles in one batch
                </h3>
                <p className="type-body-sm text-text-2">
                  When the whole market loses reception during a power cut, Kofi keeps queuing
                  signed offline payments all afternoon. When 4G returns, one tap calls{" "}
                  <span className="mono">execute_batch</span> to settle every payment atomically in
                  a single Stellar transaction.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 4. ACOUSTIC NOISE IMMUNITY — EDITORIAL SPLIT */}
        <section className="border-t border-line-faint py-16 sm:py-20">
          <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-12">
            <div className="flex flex-col gap-4 lg:col-span-5">
              <span className="type-label-sm text-ok-text">Reed-Solomon RS(109, 93)</span>
              <h2 className="type-title text-text-1">
                Heals up to 8 corrupted bytes through street noise
              </h2>
              <p className="type-body-sm text-text-2">
                Raw CRC-16 detects corruption and drops the payment. Wrapping the 93-byte intent in
                16 parity symbols over GF(2⁸) lets the relay mathematically reconstruct damaged
                bytes before touching Stellar RPC.
              </p>
              <div className="flex items-baseline gap-6 pt-2">
                <div>
                  <div className="data type-title text-ok-text">100 / 100</div>
                  <div className="type-caption text-text-2">RS-FEC(109, 93) passed</div>
                </div>
                <div>
                  <div className="data type-title text-text-2">80 / 100</div>
                  <div className="type-caption text-text-2">Raw CRC-16 passed</div>
                </div>
              </div>
              <div className="pt-2">
                <Button
                  variant="secondary"
                  size="default"
                  render={<Link href="/studio" />}
                  nativeButton={false}
                >
                  <Icon icon={Sparkle} size={14} />
                  Run 4-byte self-heal live in Studio
                </Button>
              </div>
            </div>

            <div className="lg:col-span-7">
              <Card>
                <Panel className="p-2">
                  <div className="grid grid-cols-12 items-center gap-2 border-b border-line-faint px-3 py-2.5 type-caption text-text-2">
                    <span className="col-span-6">Channel profile (20 pkts each)</span>
                    <span className="col-span-2 text-right">Raw</span>
                    <span className="col-span-2 text-right">RS-FEC</span>
                    <span className="col-span-2 text-right">Healed</span>
                  </div>
                  {BENCHMARK_ROWS.map((row) => (
                    <div
                      key={row.profile}
                      className="rule-row grid grid-cols-12 items-center gap-2 px-3 py-3 type-body-sm"
                    >
                      <span className="col-span-6 text-text-1">{row.profile}</span>
                      <span
                        className={
                          row.highlight
                            ? "col-span-2 text-right data text-fail-text"
                            : "col-span-2 text-right data text-text-2"
                        }
                      >
                        {row.raw}
                      </span>
                      <span
                        className={
                          row.highlight
                            ? "col-span-2 text-right data text-ok-text"
                            : "col-span-2 text-right data text-text-1"
                        }
                      >
                        {row.rs}
                      </span>
                      <span className="col-span-2 text-right data type-caption text-text-2">
                        {row.healed}
                      </span>
                    </div>
                  ))}
                </Panel>
                <CardFooter>
                  <CardMeta>Reproducible locally via npm run bench:modem</CardMeta>
                  <Badge variant="ok">Target ≥ 95% passed</Badge>
                </CardFooter>
              </Card>
            </div>
          </div>
        </section>

        {/* 5. VERIFIED STELLAR TESTNET ARTIFACTS — CALM OPEN LIST */}
        <section className="border-t border-line-faint py-16 sm:py-20">
          <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-12">
            <div className="flex flex-col gap-3 lg:col-span-4">
              <span className="type-label-sm text-ok-text">On-chain receipts</span>
              <h2 className="type-title text-text-1">Live on Stellar Testnet</h2>
              <p className="type-body-sm text-text-2">
                Every contract entrypoint, RS-FEC self-heal settlement, and atomic batch below is
                confirmed on Protocol 30 Testnet.
              </p>
              <div className="mt-2 flex flex-col gap-1.5 border-t border-line-faint pt-4 type-caption text-text-2">
                <p>
                  <span className="text-text-1">Live:</span> Soroban v30 vault, CAP-0084 muxed
                  accounting, Ed25519 verification, RS(109, 93) FEC, FSK audio, 14B ACK, and
                  Twilio/Africa&apos;s Talking TwiML webhook.
                </p>
                <p>
                  <span className="text-text-1">Locally simulated:</span> Paid telecom SMSC carrier
                  link and cellular PSTN voice call.
                </p>
              </div>
            </div>

            <div className="flex flex-col lg:col-span-8">
              {[
                {
                  label: "Soroban v30 Vault Contract",
                  detail: "CAP-0084 W... sub-accounts + execute_intent + execute_batch + withdraw",
                  value: vaultContractId,
                  href: `https://lab.stellar.org/r/testnet/contract/${vaultContractId}`,
                  cta: "Stellar Lab",
                },
                {
                  label: "RS-FEC 4-byte self-heal settlement",
                  detail: "12.50 CHIRP · Corrupted 4 bytes pre-modulation · Healed 4/8B on-chain",
                  value: RS_HEAL_TX_HASH,
                  href: `https://stellar.expert/explorer/testnet/tx/${RS_HEAL_TX_HASH}`,
                  cta: "StellarExpert",
                },
                {
                  label: "Atomic execute_batch (2 offline payments)",
                  detail: "6.00 CHIRP total · Sequential nonces settled atomically in 1 Soroban tx",
                  value: BATCH_TX_HASH,
                  href: `https://stellar.expert/explorer/testnet/tx/${BATCH_TX_HASH}`,
                  cta: "StellarExpert",
                },
                {
                  label: "CAP-0084 muxed deposit",
                  detail: "250.00 CHIRP SEP-41 deposit routed to Alice's W... muxed address",
                  value: DEPOSIT_TX_HASH,
                  href: `https://stellar.expert/explorer/testnet/tx/${DEPOSIT_TX_HASH}`,
                  cta: "StellarExpert",
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rule-row flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center"
                >
                  <div className="flex w-full min-w-0 flex-col gap-0.5 sm:w-auto">
                    <span className="type-label text-text-1">{item.label}</span>
                    <span className="type-caption text-text-2">{item.detail}</span>
                    <span className="mono truncate type-caption text-text-2">{item.value}</span>
                  </div>
                  <a
                    href={item.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 self-start items-center gap-1.5 rounded-pill border border-line-faint bg-paper px-3 py-1.5 type-label-sm text-text-1 transition hover:border-line-control sm:self-center"
                  >
                    {item.cta}
                    <Icon icon={External} size={12} />
                  </a>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 6. FOUR READY-TO-TEST SURFACES — SPACIOUS 2x2 GRID */}
        <section className="border-t border-line-faint py-16 sm:py-20">
          <div className="flex flex-col gap-10">
            <div className="flex max-w-xl flex-col gap-2">
              <span className="type-label-sm text-ok-text">Try it yourself</span>
              <h2 className="type-title text-text-1">Four surfaces, one protocol</h2>
              <p className="type-body-sm text-text-2">
                Test the full loop on one laptop in Judge Studio, or put your phone in real
                Airplane Mode on <span className="mono">/phone</span> and chirp into{" "}
                <span className="mono">/relay</span> across the desk.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {SURFACES.map((surface) => (
                <Card key={surface.href}>
                  <Panel className="flex h-full flex-col gap-3 p-5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <Icon icon={surface.icon} size={16} />
                        <h3 className="type-heading-sm text-text-1">{surface.title}</h3>
                      </div>
                      <Badge variant={surface.badgeVariant}>{surface.badge}</Badge>
                    </div>
                    <p className="type-body-sm text-text-2">{surface.summary}</p>
                  </Panel>
                  <CardFooter>
                    <CardMeta>{surface.path}</CardMeta>
                    <Button
                      variant="secondary"
                      size="sm"
                      render={<Link href={surface.href} />}
                      nativeButton={false}
                    >
                      Open {surface.title}
                      <Icon icon={ArrowRight} size={12} />
                    </Button>
                  </CardFooter>
                </Card>
              ))}
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
