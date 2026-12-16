import { NextRequest, NextResponse } from "next/server";
import { decodeSms } from "@chirplet/protocol";
import { submitIntentPacket } from "@/lib/stellarRelay";

function extractStl1Payload(rawText: string): string {
  const match = rawText.match(/STL1:[A-Za-z0-9_-]{124}/);
  return match ? match[0] : rawText.trim();
}

export async function POST(req: NextRequest) {
  const contentType = req.headers.get("content-type") || "";
  const isFormWebhook = contentType.includes("application/x-www-form-urlencoded");

  try {
    let rawSms = "";

    if (isFormWebhook) {
      const form = await req.formData();
      const field =
        form.get("Body") ?? form.get("text") ?? form.get("message") ?? form.get("sms");
      rawSms = typeof field === "string" ? field : "";
    } else {
      const body = (await req.json()) as {
        sms?: string;
        text?: string;
        message?: string;
        Body?: string;
      };
      rawSms = body.sms || body.text || body.message || body.Body || "";
    }

    if (!rawSms || typeof rawSms !== "string") {
      return NextResponse.json(
        { error: "Missing `sms` string in request body (expected `STL1:...`)." },
        { status: 400 }
      );
    }

    const smsString = extractStl1Payload(rawSms);

    let decoded;
    try {
      decoded = decodeSms(smsString);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Invalid STL1 SMS payload";
      if (isFormWebhook) {
        return new NextResponse(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Message>Chirplet rejected: ${errMsg}</Message></Response>`,
          { status: 400, headers: { "Content-Type": "text/xml" } }
        );
      }
      return NextResponse.json(
        { error: errMsg, stage: "local_crc16_validation" },
        { status: 400 }
      );
    }

    const result = await submitIntentPacket(decoded.raw);

    if (isFormWebhook) {
      return new NextResponse(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Message>Chirplet settled ${result.packet.amountTokens} CHIRP (mux ${result.packet.senderMuxId} -> ${result.packet.recipientMuxId}). ${result.explorerUrl}</Message></Response>`,
        { status: 200, headers: { "Content-Type": "text/xml" } }
      );
    }

    return NextResponse.json({
      ok: true,
      transport: "sms",
      ...result,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Relay submission failed";
    if (isFormWebhook) {
      return new NextResponse(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Message>Chirplet error: ${errMsg}</Message></Response>`,
        { status: 500, headers: { "Content-Type": "text/xml" } }
      );
    }
    return NextResponse.json(
      { error: errMsg, stage: "stellar_relay" },
      { status: 500 }
    );
  }
}
