"use client";

import React from "react";
import { cn } from "@/lib/glaze/utils";

interface AcousticStageProps {
  /** Whether audio is actively transmitting, listening, or settled */
  state?: "idle" | "active" | "settled" | "error";
  /** Optional normalized 0..1 energy values (up to 36 bars) */
  levels?: number[];
  className?: string;
  children: React.ReactNode;
}

const DEFAULT_ENVELOPE = [
  0.12, 0.16, 0.22, 0.28, 0.2, 0.36, 0.52, 0.72, 0.48, 0.86, 0.64, 0.96, 0.74, 0.56, 0.88,
  0.68, 0.54, 0.78, 0.92, 0.66, 0.48, 0.7, 0.52, 0.36, 0.44, 0.3, 0.24, 0.18, 0.14, 0.12,
];

/**
 * Architectural acoustic wave backdrop framing a centered Glaze card or moment,
 * inspired by Glaze's voice-capture stage. Uses only Glaze ink/status tokens.
 */
export function AcousticStage({
  state = "idle",
  levels,
  className,
  children,
}: AcousticStageProps) {
  const bars = levels && levels.length > 0 ? levels : DEFAULT_ENVELOPE;
  const barCount = bars.length;
  const width = 600;
  const height = 160;
  const step = width / barCount;
  const barWidth = 4;

  const toneClass =
    state === "settled"
      ? "text-ok"
      : state === "active"
      ? "text-ok"
      : state === "error"
      ? "text-fail"
      : "text-ink-15";

  return (
    <div
      className={cn(
        "relative flex w-full items-center justify-center overflow-hidden rounded-shell border border-line-faint bg-page px-4 py-8 sm:px-8 sm:py-10",
        className
      )}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-1/2 h-40 w-full px-4 -translate-y-1/2 transition-colors duration-(--dur-state)",
          toneClass
        )}
      >
        {bars.map((amp, idx) => {
          const clamped = Math.max(0.08, Math.min(1, amp));
          const h = Math.round(clamped * (height - 16));
          const y = Math.round((height - h) / 2);
          const x = Math.round(idx * step + (step - barWidth) / 2);
          return (
            <rect
              key={idx}
              x={x}
              y={y}
              width={barWidth}
              height={h}
              rx={2}
              fill="currentColor"
              opacity={state === "idle" ? 0.55 : 0.42}
            />
          );
        })}
      </svg>

      <div className="relative z-(--z-raised) w-full max-w-md">{children}</div>
    </div>
  );
}
