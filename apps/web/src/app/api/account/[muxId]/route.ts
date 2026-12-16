import { NextRequest, NextResponse } from "next/server";
import { getSubAccountState } from "@/lib/stellarRelay";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ muxId: string }> }
) {
  try {
    const { muxId: muxIdStr } = await context.params;
    if (!/^\d+$/.test(muxIdStr)) {
      return NextResponse.json({ error: "muxId must be a positive integer." }, { status: 400 });
    }
    const muxId = BigInt(muxIdStr);
    if (muxId <= 0n) {
      return NextResponse.json({ error: "muxId must be > 0." }, { status: 400 });
    }

    const state = await getSubAccountState(muxId);
    return NextResponse.json(state);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to query sub-account" },
      { status: 500 }
    );
  }
}
