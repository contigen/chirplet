"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/glaze/ui/button";
import { Badge } from "@/components/glaze/ui/badge";
import { Status } from "@/components/glaze/ui/status";
import { Icon, Dark, Download, Light, External } from "@/components/glaze/icon";
import { ChirpletLogo } from "./ChirpletLogo";
import { useOfflineServiceWorker, usePwaInstallPrompt } from "./SwRegistrar";

const NAV_TABS = [
  { href: "/", label: "Overview" },
  { href: "/studio", label: "Studio" },
  { href: "/phone", label: "Phone" },
  { href: "/relay", label: "Relay" },
  { href: "/claim", label: "Claim" },
] as const;

interface AppShellProps {
  vaultContractId?: string;
  children: React.ReactNode;
}

export function AppShell({ vaultContractId, children }: AppShellProps) {
  const pathname = usePathname();
  const [dark, setDark] = useState(true);
  useOfflineServiceWorker();
  const { canInstall, promptInstall } = usePwaInstallPrompt();

  useEffect(() => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    setDark(isDark);
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    if (next) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-page text-text-1">
      <header className="sticky top-0 z-(--z-sticky) border-b border-line-faint bg-page">
        <div className="mx-auto flex max-w-280 flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 rounded-tag"
            >
              <ChirpletLogo size={26} />
              <span className="type-heading-sm text-text-1">Chirplet</span>
            </Link>
            <Badge>STL1</Badge>
          </div>

          <nav
            aria-label="Workspace navigation"
            className="inline-flex max-w-full items-center gap-0.5 rounded-pill border border-line-faint bg-paper p-0.5"
          >
            {NAV_TABS.map((tab) => {
              const active =
                tab.href === "/" ? pathname === "/" : pathname?.startsWith(tab.href);
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "inline-flex items-center justify-center rounded-pill bg-field px-2.5 py-1 type-label-sm text-text-1 transition"
                      : "inline-flex items-center justify-center rounded-pill px-2.5 py-1 type-label-sm text-text-2 transition hover:text-text-1"
                  }
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            {canInstall && (
              <Button variant="secondary" size="sm" onClick={() => promptInstall()}>
                <Icon icon={Download} size={12} />
                Install app
              </Button>
            )}
            <Status status="ok" size="sm" className="hidden sm:inline-flex">
              Testnet v30
            </Status>
            {vaultContractId && (
              <a
                href={`https://lab.stellar.org/r/testnet/contract/${vaultContractId}`}
                target="_blank"
                rel="noreferrer"
                className="hidden items-center gap-1 rounded-pill border border-line-faint bg-paper px-2.5 py-1 type-caption text-text-2 transition hover:border-line-control hover:text-text-1 md:inline-flex"
              >
                <span className="mono">
                  {vaultContractId.slice(0, 6)}...{vaultContractId.slice(-4)}
                </span>
                <Icon icon={External} size={12} />
              </a>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
              onClick={toggleTheme}
            >
              <Icon icon={dark ? Light : Dark} size={14} />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-280 flex-1 px-4 py-6 sm:px-6">{children}</main>

      <footer className="mt-auto border-t border-line-faint bg-page">
        <div className="mx-auto flex max-w-280 flex-col gap-1 px-4 py-3 type-caption text-text-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            Live on-chain: Soroban v30 vault, CAP-0084 muxed deposits, Ed25519 verification,
            RS(109,93) FEC, Two-Way ACK, and Twilio/Africa&apos;s Talking TwiML SMS webhook.
          </p>
          <p>Locally simulated: live carrier SMSC and cellular PSTN voice call.</p>
        </div>
      </footer>
    </div>
  );
}
