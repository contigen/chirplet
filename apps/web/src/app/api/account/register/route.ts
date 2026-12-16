import { NextRequest, NextResponse } from "next/server";
import { hexToBytes } from "@chirplet/protocol";
import { registerSubAccountOnChain } from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      muxId?: string | number;
      pubkeyHex?: string;
      starterDepositTokens?: number;
    };

    if (body.muxId === undefined || !body.pubkeyHex) {
      return NextResponse.json(
        { error: "Both `muxId` and `pubkeyHex` (32-byte Ed25519 hex) are required." },
        { status: 400 }
      );
    }

    const muxId = BigInt(body.muxId);
    if (muxId <= 0n) {
      return NextResponse.json({ error: "muxId must be > 0." }, { status: 400 });
    }

    const pubkeyBytes = hexToBytes(body.pubkeyHex);
    if (pubkeyBytes.length !== 32) {
      return NextResponse.json(
        { error: `pubkeyHex must decode to 32 bytes, got ${pubkeyBytes.length}.` },
        { status: 400 }
      );
    }

    const starterDeposit =
      typeof body.starterDepositTokens === "number" ? body.starterDepositTokens : 25;

    const result = await registerSubAccountOnChain(muxId, pubkeyBytes, starterDeposit);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to register sub-account" },
      { status: 500 }
    );
  }
}
