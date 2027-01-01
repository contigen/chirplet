import { NextRequest, NextResponse } from "next/server";
import {
  prepareExternalMuxedDeposit,
  submitSignedExternalTx,
} from "@/lib/stellarRelay";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: "prepare" | "submit";
      fromPublicKey?: string;
      muxId?: string | number;
      amountTokens?: number | string;
      signedXdr?: string;
    };

    if (body.action === "prepare") {
      if (!body.fromPublicKey || body.muxId === undefined || body.amountTokens === undefined) {
        return NextResponse.json(
          { error: "`fromPublicKey`, `muxId`, and `amountTokens` are required to prepare." },
          { status: 400 }
        );
      }
      const amount =
        typeof body.amountTokens === "string"
          ? Number.parseFloat(body.amountTokens)
          : body.amountTokens;
      const prepared = await prepareExternalMuxedDeposit({
        fromPublicKey: body.fromPublicKey,
        muxId: BigInt(body.muxId),
        amountTokens: amount,
      });
      return NextResponse.json({ ok: true, ...prepared });
    }

    if (body.action === "submit") {
      if (!body.signedXdr) {
        return NextResponse.json({ error: "`signedXdr` is required to submit." }, { status: 400 });
      }
      const dripAmount =
        body.amountTokens !== undefined
          ? typeof body.amountTokens === "string"
            ? Number.parseFloat(body.amountTokens)
            : body.amountTokens
          : undefined;
      const result = await submitSignedExternalTx(
        body.signedXdr,
        body.muxId !== undefined ? BigInt(body.muxId) : undefined,
        body.fromPublicKey
          ? { dripToPublicKey: body.fromPublicKey, dripAmountTokens: dripAmount }
          : {}
      );
      return NextResponse.json({ ok: true, ...result });
    }

    return NextResponse.json(
      { error: "Specify `action`: 'prepare' or 'submit'." },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Freighter deposit failed" },
      { status: 500 }
    );
  }
}
