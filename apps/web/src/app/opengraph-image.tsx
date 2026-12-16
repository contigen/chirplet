/* eslint-disable */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";

export const runtime = "nodejs";
export const alt = "Chirplet — Offline acoustic and SMS payments on Stellar";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const WAVE_BARS = [
  14, 22, 34, 26, 48, 72, 98, 62, 118, 86, 144, 108, 162, 128, 92, 138, 110, 82, 124, 152,
  112, 74, 96, 58, 42, 66, 38, 28, 18, 12,
];

export default async function OpenGraphImage() {
  const localFonts = path.join(process.cwd(), "src/app/fonts");
  const fontsDir = existsSync(localFonts)
    ? localFonts
    : path.join(process.cwd(), "apps/web/src/app/fonts");
  const [hostRegular, hostMedium, hostSemiBold, geistMono] = await Promise.all([
    readFile(path.join(fontsDir, "HostGrotesk-Regular.ttf")),
    readFile(path.join(fontsDir, "HostGrotesk-Medium.ttf")),
    readFile(path.join(fontsDir, "HostGrotesk-SemiBold.ttf")),
    readFile(path.join(fontsDir, "GeistMono-Medium.ttf")),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#0B0B0C",
          color: "#F2F2F2",
          padding: "56px 64px",
          fontFamily: '"Host Grotesk"',
          position: "relative",
        }}
      >
        {/* Top brand bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            <div
              style={{
                width: "46px",
                height: "46px",
                borderRadius: "12px",
                backgroundColor: "#161618",
                border: "1px solid rgba(255,255,255,0.14)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "4px",
              }}
            >
              <div style={{ width: "3px", height: "8px", borderRadius: "2px", background: "rgba(255,255,255,0.5)" }} />
              <div style={{ width: "3px", height: "16px", borderRadius: "2px", background: "rgba(255,255,255,0.8)" }} />
              <div style={{ width: "4px", height: "26px", borderRadius: "2px", background: "#34C77B" }} />
              <div style={{ width: "3px", height: "15px", borderRadius: "2px", background: "rgba(255,255,255,0.8)" }} />
              <div style={{ width: "3px", height: "9px", borderRadius: "2px", background: "rgba(255,255,255,0.5)" }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <span style={{ fontSize: "30px", fontWeight: 600, letterSpacing: "-0.025em" }}>
                Chirplet
              </span>
              <span
                style={{
                  fontSize: "14px",
                  padding: "4px 10px",
                  borderRadius: "6px",
                  backgroundColor: "rgba(255,255,255,0.08)",
                  color: "rgba(255,255,255,0.75)",
                  fontFamily: '"Geist Mono"',
                  fontWeight: 500,
                }}
              >
                STL1
              </span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "8px 16px",
              borderRadius: "999px",
              backgroundColor: "rgba(52,199,123,0.14)",
              border: "1px solid rgba(52,199,123,0.32)",
              color: "#5BE09B",
              fontSize: "16px",
              fontWeight: 500,
            }}
          >
            Stellar Protocol 30 · CAP-0084
          </div>
        </div>

        {/* Center Acoustic Stage + Floating Glaze Payment Card */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            height: "320px",
          }}
        >
          {/* Architectural vertical acoustic bars */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              width: "100%",
              padding: "0 12px",
              position: "absolute",
            }}
          >
            {WAVE_BARS.map((h, i) => (
              <div
                key={i}
                style={{
                  width: "6px",
                  height: `${h}px`,
                  borderRadius: "3px",
                  backgroundColor:
                    i >= 10 && i <= 19 ? "rgba(52,199,123,0.38)" : "rgba(255,255,255,0.10)",
                }}
              />
            ))}
          </div>

          {/* Center Glaze Shell Card */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "580px",
              padding: "6px",
              borderRadius: "20px",
              backgroundColor: "#1A1A1D",
              border: "1px solid rgba(255,255,255,0.12)",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "18px",
                padding: "28px 30px",
                borderRadius: "15px",
                backgroundColor: "#111113",
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "16px", color: "#5BE09B", fontWeight: 500 }}>
                  Audio cash note · CRC-16 verified
                </span>
                <span
                  style={{
                    fontSize: "13px",
                    color: "rgba(255,255,255,0.52)",
                    fontFamily: '"Geist Mono"',
                    fontWeight: 500,
                  }}
                >
                  93 bytes · 150 bps
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <span
                  style={{
                    fontSize: "46px",
                    fontWeight: 600,
                    letterSpacing: "-0.03em",
                    color: "#FFFFFF",
                  }}
                >
                  12.50 CHIRP
                </span>
                <span style={{ fontSize: "20px", fontWeight: 400, color: "rgba(255,255,255,0.62)" }}>
                  Sound-to-crypto payments over FSK audio or one 129-char SMS.
                </span>
              </div>
              <div style={{ display: "flex", gap: "12px", marginTop: "4px" }}>
                <div
                  style={{
                    flex: 1,
                    height: "44px",
                    borderRadius: "999px",
                    backgroundColor: "#1B1B1E",
                    border: "1px solid rgba(255,255,255,0.12)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "16px",
                    fontWeight: 500,
                    color: "rgba(255,255,255,0.85)",
                  }}
                >
                  Play 1200/1800 Hz
                </div>
                <div
                  style={{
                    flex: 1,
                    height: "44px",
                    borderRadius: "999px",
                    background: "linear-gradient(180deg, #39B66D 0%, #1F8A4D 100%)",
                    border: "1px solid rgba(255,255,255,0.28)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "16px",
                    fontWeight: 600,
                    color: "#FFFFFF",
                  }}
                >
                  Claim on Stellar
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom footer specs */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: "17px",
            fontWeight: 400,
            color: "rgba(255,255,255,0.55)",
          }}
        >
          <span>Offline Ed25519 signing · Acoustic FSK · Single GSM SMS</span>
          <span style={{ fontWeight: 500, color: "rgba(255,255,255,0.82)" }}>
            Zero internet required to pay
          </span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Host Grotesk", data: hostRegular, weight: 400, style: "normal" },
        { name: "Host Grotesk", data: hostMedium, weight: 500, style: "normal" },
        { name: "Host Grotesk", data: hostSemiBold, weight: 600, style: "normal" },
        { name: "Geist Mono", data: geistMono, weight: 500, style: "normal" },
      ],
    }
  );
}
