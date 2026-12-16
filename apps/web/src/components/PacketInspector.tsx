"use client";

import React from "react";
import {
  bytesToHex,
  inspectPacket,
  unitsToTokens,
  type DecodedPacket,
} from "@chirplet/protocol";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/glaze/ui/collapsible";
import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@/components/glaze/ui/data-list";
import { CodeBlock } from "@/components/glaze/ui/code-block";
import { Status } from "@/components/glaze/ui/status";
import { Alert, AlertTitle, AlertDescription } from "@/components/glaze/ui/alert";

interface PacketInspectorProps {
  packetBytes: Uint8Array | null;
  digestHex?: string | null;
  sourceLabel?: string;
}

export function PacketInspector({
  packetBytes,
  digestHex,
  sourceLabel,
}: PacketInspectorProps) {
  let decoded: DecodedPacket | null = null;
  let parseError: string | null = null;

  if (packetBytes) {
    try {
      decoded = inspectPacket(packetBytes);
    } catch (e) {
      parseError = e instanceof Error ? e.message : String(e);
    }
  }

  const summary = decoded
    ? decoded.crcValid
      ? `93 bytes · CRC 0x${decoded.crc16.toString(16).padStart(4, "0")} passed${
          sourceLabel ? ` · ${sourceLabel}` : ""
        }`
      : `CRC failed (0x${decoded.crc16.toString(16).padStart(4, "0")})`
    : "No packet signed yet";

  const formattedHex = decoded
    ? [
        `header    [00..27]  ${bytesToHex(decoded.raw.subarray(0, 27))}`,
        `signature [27..91]  ${bytesToHex(decoded.raw.subarray(27, 91))}`,
        `crc16     [91..93]  ${bytesToHex(decoded.raw.subarray(91, 93))}`,
      ].join("\n")
    : "";

  return (
    <Collapsible>
      <CollapsibleTrigger
        size="default"
        summary={summary}
        summaryStatus={decoded && !decoded.crcValid ? "fail" : undefined}
      >
        Protocol inspector
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        {!packetBytes && (
          <p className="px-3 py-2 type-body-sm text-text-2">
            Sign a payment, play an acoustic chirp, or drop a WAV file to inspect the 93-byte
            binary frame and canonical SHA-256 digest.
          </p>
        )}

        {parseError && (
          <Alert status="fail">
            <AlertTitle>Packet parse error</AlertTitle>
            <AlertDescription>{parseError}</AlertDescription>
          </Alert>
        )}

        {decoded && (
          <div className="flex flex-col gap-3">
            <DataList variant="panel">
              <DataListItem>
                <DataListLabel>Integrity check</DataListLabel>
                <DataListValue>
                  <Status status={decoded.crcValid ? "ok" : "fail"} size="sm">
                    {decoded.crcValid
                      ? `CRC-16 passed (0x${decoded.crc16.toString(16).padStart(4, "0")})`
                      : `CRC-16 mismatch (0x${decoded.crc16.toString(16).padStart(4, "0")})`}
                  </Status>
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Operation</DataListLabel>
                <DataListValue mono>
                  0x{decoded.header.versionOp.toString(16).padStart(2, "0")} internal transfer
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Route</DataListLabel>
                <DataListValue>
                  mux {decoded.header.senderMuxId.toString()} to mux{" "}
                  {decoded.header.recipientMuxId.toString()}
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Amount</DataListLabel>
                <DataListValue>
                  {unitsToTokens(decoded.header.amountUnits)} CHIRP ({decoded.header.amountUnits}{" "}
                  units)
                </DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Nonce and expiry</DataListLabel>
                <DataListValue>
                  Nonce {decoded.header.nonce} · Ledger {decoded.header.expiryLedger}
                </DataListValue>
              </DataListItem>
              {digestHex && (
                <DataListItem>
                  <DataListLabel>Canonical digest</DataListLabel>
                  <DataListValue mono>{digestHex}</DataListValue>
                </DataListItem>
              )}
            </DataList>

            <CodeBlock
              code={formattedHex}
              filename="intent-93b.hex"
            />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
