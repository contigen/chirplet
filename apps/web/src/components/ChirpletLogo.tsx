"use client";

import React from "react";
import { cn } from "@/lib/glaze/utils";

interface ChirpletLogoProps {
  className?: string;
  size?: number;
}

/**
 * Geometric Chirplet mark: five acoustic chirp bars rising to a central crest,
 * representing the 1200 Hz / 1800 Hz FSK packet wave. Uses Glaze ink & ok tokens.
 */
export function ChirpletLogo({ className, size = 24 }: ChirpletLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="7"
        className="fill-ink stroke-line"
        strokeWidth="1"
      />
      <rect x="6" y="12" width="2.2" height="4" rx="1.1" className="fill-text-inverse opacity-55" />
      <rect x="9.6" y="9" width="2.2" height="10" rx="1.1" className="fill-text-inverse opacity-80" />
      <rect x="13.2" y="6" width="2.4" height="16" rx="1.2" className="fill-ok" />
      <rect x="17" y="9.5" width="2.2" height="9" rx="1.1" className="fill-text-inverse opacity-80" />
      <rect x="20.6" y="11.5" width="2.2" height="5" rx="1.1" className="fill-text-inverse opacity-55" />
    </svg>
  );
}
