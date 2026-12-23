import { NextResponse } from "next/server";
import { getRelayerStats } from "@/lib/stellarRelay";

export async function GET() {
  try {
    const stats = await getRelayerStats();
    return NextResponse.json({ ok: true, ...stats });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load relayer stats" },
      { status: 500 }
    );
  }
}
