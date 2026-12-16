import { NextRequest, NextResponse } from "next/server";
import { hexToBytes } from "@chirplet/protocol";
import { withdrawFromSubAccount } from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      muxId?: string | number;
      destination?: string;
      amountStroops?: string;
      nonce?: number;
      expiryLedger?: number;
      signatureHex?: string;
    };

    if (
      body.muxId === undefined ||
      !body.destination ||
      !body.amountStroops ||
      typeof body.nonce !== "number" ||
      typeof body.expiryLedger !== "number" ||
      !body.signatureHex
    ) {
      return NextResponse.json(
        { error: "Missing required withdrawal parameters." },
        { status: 400 }
      );
    }

    const result = await withdrawFromSubAccount({
      muxId: BigInt(body.muxId),
      destination: body.destination.trim(),
      amountStroops: BigInt(body.amountStroops),
      nonce: body.nonce,
      expiryLedger: body.expiryLedger,
      signatureBytes: hexToBytes(body.signatureHex),
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Withdrawal failed" },
      { status: 500 }
    );
  }
}
