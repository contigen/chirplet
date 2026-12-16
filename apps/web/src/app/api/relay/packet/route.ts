import { NextRequest, NextResponse } from "next/server";
import { base64UrlToBytes, hexToBytes, unpackPacket } from "@chirplet/protocol";
import { submitIntentPacket } from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      packetHex?: string;
      packetBase64?: string;
      transport?: string;
    };

    let raw: Uint8Array;
    try {
      if (body.packetHex) {
        raw = hexToBytes(body.packetHex);
      } else if (body.packetBase64) {
        const normalized = body.packetBase64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        raw = base64UrlToBytes(normalized);
      } else {
        return NextResponse.json(
          { error: "Provide either `packetHex` or `packetBase64`." },
          { status: 400 }
        );
      }
      // Local CRC-16 gate before touching Stellar RPC
      unpackPacket(raw);
    } catch (err) {
      return NextResponse.json(
        {
          error: err instanceof Error ? err.message : "Invalid 93-byte packet or CRC-16",
          stage: "local_crc16_validation",
        },
        { status: 400 }
      );
    }

    const result = await submitIntentPacket(raw);
    return NextResponse.json({
      ok: true,
      transport: body.transport || "fsk_acoustic",
      ...result,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Relay submission failed",
        stage: "stellar_relay",
      },
      { status: 500 }
    );
  }
}
