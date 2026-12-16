import { NextRequest, NextResponse } from "next/server";
import { depositToMuxedAccount } from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      muxId?: string | number;
      amountTokens?: number | string;
    };

    if (body.muxId === undefined || body.amountTokens === undefined) {
      return NextResponse.json(
        { error: "Both `muxId` and `amountTokens` are required." },
        { status: 400 }
      );
    }

    const muxId = BigInt(body.muxId);
    const amountTokens =
      typeof body.amountTokens === "string"
        ? Number.parseFloat(body.amountTokens)
        : body.amountTokens;

    const result = await depositToMuxedAccount(muxId, amountTokens);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Muxed deposit failed" },
      { status: 500 }
    );
  }
}
