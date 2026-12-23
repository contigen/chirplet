import { NextRequest, NextResponse } from "next/server";
import { base64UrlToBytes, decodeSms, hexToBytes, SMS_PREFIX } from "@chirplet/protocol";
import { submitBatchPackets } from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { packets?: string[] };
    if (!Array.isArray(body.packets) || body.packets.length === 0) {
      return NextResponse.json(
        { error: "Provide a non-empty `packets` array of STL1:... strings or hex/base64 payloads." },
        { status: 400 }
      );
    }

    const rawList: Uint8Array[] = [];
    try {
      for (const entry of body.packets) {
        const trimmed = entry.trim();
        if (trimmed.startsWith(SMS_PREFIX)) {
          const decoded = decodeSms(trimmed);
          rawList.push(decoded.raw);
        } else if (/^(0x)?[0-9a-fA-F]+$/.test(trimmed)) {
          rawList.push(hexToBytes(trimmed));
        } else {
          const normalized = trimmed.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
          rawList.push(base64UrlToBytes(normalized));
        }
      }
    } catch (err) {
      return NextResponse.json(
        {
          error: err instanceof Error ? err.message : "Invalid packet in batch",
          stage: "local_crc16_validation",
        },
        { status: 400 }
      );
    }

    const result = await submitBatchPackets(rawList);
    return NextResponse.json({
      ok: true,
      transport: "atomic_batch",
      ...result,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Batch settlement failed",
        stage: "stellar_relay",
      },
      { status: 500 }
    );
  }
}
