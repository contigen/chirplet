import { NextRequest, NextResponse } from "next/server";
import { decodeSms } from "@chirplet/protocol";
import { submitIntentPacket } from "@/lib/stellarRelay";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function twimlResponse(message: string, status = 200): NextResponse {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(
    message
  )}</Message></Response>`;
  return new NextResponse(xml, {
    status,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

function extractStl1Payload(rawText: string): string {
  // Check 109B RS-FEC (146 base64url chars) before 93B raw (124 base64url chars)
  const match = rawText.match(/STL1:[A-Za-z0-9_-]{146}|STL1:[A-Za-z0-9_-]{124}/);
  return match ? match[0] : rawText.trim();
}

export async function POST(req: NextRequest) {
  const contentType = req.headers.get("content-type") || "";
  const isFormWebhook =
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data");

  try {
    let rawSms = "";
    let senderPhone = "";

    if (isFormWebhook) {
      const form = await req.formData();
      // Supports Twilio (`Body`, `From`) and Africa's Talking (`text`, `from`)
      const field =
        form.get("Body") ?? form.get("text") ?? form.get("message") ?? form.get("sms");
      const fromField = form.get("From") ?? form.get("from");
      rawSms = typeof field === "string" ? field : "";
      senderPhone = typeof fromField === "string" ? fromField : "";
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
      if (isFormWebhook) {
        return twimlResponse("Chirplet: missing STL1:... payment code in SMS body.", 400);
      }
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
        return twimlResponse(`Chirplet rejected (0 gas spent): ${errMsg}`, 400);
      }
      return NextResponse.json(
        { error: errMsg, stage: "local_crc16_validation" },
        { status: 400 }
      );
    }

    const result = await submitIntentPacket(decoded.raw);

    if (isFormWebhook) {
      const healedNote =
        decoded.correctedBytes && decoded.correctedBytes > 0
          ? ` RS-FEC healed ${decoded.correctedBytes}/8B.`
          : "";
      return twimlResponse(
        `Chirplet settled ${result.packet.amountTokens} CHIRP (mux ${result.packet.senderMuxId} -> ${result.packet.recipientMuxId}, nonce ${result.packet.nonce}).${healedNote} Tx: ${result.explorerUrl}`,
        200
      );
    }

    return NextResponse.json({
      ok: true,
      transport: "sms",
      webhookProvider: senderPhone ? "telco_sms" : "json_api",
      ...result,
      packet: {
        ...result.packet,
        fecProtected: Boolean(decoded.fecProtected),
        correctedBytes: decoded.correctedBytes ?? 0,
        errorPositions: decoded.errorPositions ?? [],
      },
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Relay submission failed";
    if (isFormWebhook) {
      return twimlResponse(`Chirplet relay error: ${errMsg}`, 500);
    }
    return NextResponse.json(
      { error: errMsg, stage: "stellar_relay" },
      { status: 500 }
    );
  }
}
