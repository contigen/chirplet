"use client";

import React from "react";
import {
  RS_MAX_ERRORS,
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
import { Badge } from "@/components/glaze/ui/badge";
import { Alert, AlertTitle, AlertDescription } from "@/components/glaze/ui/alert";

export interface PacketHealReport {
  corruptedPositions: number[];
  healedPositions: number[];
  correctedBytes: number;
  fecProtected: boolean;
  txExplorerUrl?: string;
}

interface PacketInspectorProps {
  packetBytes: Uint8Array | null;
  digestHex?: string | null;
  sourceLabel?: string;
  healReport?: PacketHealReport | null;
}

export function PacketInspector({
  packetBytes,
  digestHex,
  sourceLabel,
  healReport,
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

  const effectiveCorrected = healReport?.correctedBytes ?? decoded?.correctedBytes ?? 0;
  const isFec = Boolean(healReport?.fecProtected || decoded?.fecProtected);

  const summary = decoded
    ? decoded.crcValid
      ? `${isFec ? "109B RS-FEC" : "93 bytes"}${
          effectiveCorrected > 0 ? ` · Healed ${effectiveCorrected}/${RS_MAX_ERRORS}B` : ""
        } · CRC 0x${decoded.crc16.toString(16).padStart(4, "0")} passed${
          sourceLabel ? ` · ${sourceLabel}` : ""
        }`
      : `CRC failed (0x${decoded.crc16.toString(16).padStart(4, "0")})`
    : "No packet signed yet";

  const formattedHex = decoded
    ? [
        `header    [00..27]  ${bytesToHex(decoded.raw.subarray(0, 27))}`,
        `signature [27..91]  ${bytesToHex(decoded.raw.subarray(27, 91))}`,
        `crc16     [91..93]  ${bytesToHex(decoded.raw.subarray(91, 93))}`,
        ...(packetBytes && packetBytes.length === 109
          ? [`rs_parity [93..109] ${bytesToHex(packetBytes.subarray(93, 109))}`]
          : []),
      ].join("\n")
    : "";

  return (
    <Collapsible defaultOpen={Boolean(healReport)}>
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
            binary frame, RS(109,93) parity, and canonical SHA-256 digest.
          </p>
        )}

        {parseError && (
          <Alert status="fail">
            <AlertTitle>Packet parse error</AlertTitle>
            <AlertDescription>{parseError}</AlertDescription>
          </Alert>
        )}

        {healReport && healReport.corruptedPositions.length > 0 && (
          <div className="mb-3 flex flex-col gap-2 rounded-overlay border border-line-faint bg-field p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="type-label-sm text-text-1">
                Reed-Solomon RS(109, 93) self-heal trace
              </span>
              <Badge variant="ok">
                Healed {healReport.correctedBytes}/{RS_MAX_ERRORS} byte budget
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="type-caption text-text-2">Corrupted offsets:</span>
              {healReport.corruptedPositions.map((pos) => (
                <Badge key={`c-${pos}`} variant="fail" size="sm">
                  byte[{pos}]
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="type-caption text-text-2">Healed offsets:</span>
              {healReport.healedPositions.map((pos) => (
                <Badge key={`h-${pos}`} variant="ok" size="sm">
                  byte[{pos}]
                </Badge>
              ))}
            </div>
          </div>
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
                <DataListLabel>Forward error correction</DataListLabel>
                <DataListValue>
                  {isFec ? (
                    <Status status="ok" size="sm">
                      {effectiveCorrected > 0
                        ? `RS(109, 93) · Healed ${effectiveCorrected}/${RS_MAX_ERRORS} bytes`
                        : `RS(109, 93) · 0/${RS_MAX_ERRORS} errors (16B parity)`}
                    </Status>
                  ) : (
                    <span className="type-caption text-text-2">Raw 93B (CRC-16 only)</span>
                  )}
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
              filename={packetBytes && packetBytes.length === 109 ? "intent-109b-rs.hex" : "intent-93b.hex"}
            />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
