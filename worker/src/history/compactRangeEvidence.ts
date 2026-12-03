import { createHash } from "node:crypto";
import { CandleBuilder, type Candle } from "../../../src/lib/market/candles.ts";
import { orderSwaps } from "./service.ts";
import { report, type RangeCheckpoint, type RangeReport, type SigStatus } from "./rangeBackfill.ts";

/** Stable JSON for reproducible public-evidence hashes; no provider URL or credentials are stored. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}
export function evidenceHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export interface CompactRangeEvidence {
  format: "finalized-pumpswap-range-evidence-v1";
  pool: string; mint: string; startTs: number; endTs: number;
  complete: boolean; stoppedBy: RangeReport["stoppedBy"]; incompleteReasons: string[];
  coverage: {
    startSlot: number; endSlot: number; nextSlot: number; transactionOffset: number;
    checkedSlots: number; skippedSlots: number; done: boolean; error: string | null;
    startBoundaryBlockTime: number | null; endBoundaryBlockTime: number | null;
  };
  totals: RangeReport["signatures"] & { swaps: number; rejectedEvents: number };
  seconds: Array<{
    t: number; poolTransactions: number; failedTransactions: number; noSwapTransactions: number;
    swapTransactions: number; pendingTransactions: number; unresolvedTransactions: number;
    rejectedTransactions: number; swaps: number; buys: number; sells: number; candle: Candle | null;
  }>;
  swaps: RangeCheckpoint["swaps"][string][];
  /** Optional offline-only amendments; original partial artifacts and checkpoint hashes remain preserved. */
  offlineBoostVerifications?: Array<Record<string, unknown>>;
  hashes: {
    algorithm: "sha256"; canonicalization: "sorted-object-keys-json";
    sourceCheckpoint: string; transactionRecords: string; swapRows: string; content: string;
  };
}

/**
 * Keep every validated swap and compact per-second/coverage proof. Irrelevant successful/failed
 * transaction rows are represented only by counts and a reproducible hash, not large Git blobs.
 * The full resumable checkpoint remains a bounded local work file; this is its durable audit form.
 */
export function compactRangeEvidence(cp: RangeCheckpoint, boundaryTimes?: { start: number; end: number }): CompactRangeEvidence {
  const r = report(cp, false, 0, cp.slotCoverage?.done ? "done" : "block_budget");
  if (!cp.slotCoverage) throw new Error("compact evidence requires finalized slot coverage");
  const swaps = orderSwaps(Object.values(cp.swaps));
  const b = new CandleBuilder();
  for (const s of swaps) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  const candles = new Map(b.candles(1).map((c) => [c.t, c]));
  const records = Object.values(cp.sigs);
  const count = (t: number, status: SigStatus) => records.filter((s) => s.blockTime === t && s.status === status).length;
  const seconds = Array.from({ length: cp.endTs - cp.startTs + 1 }, (_, i) => {
    const t = cp.startTs + i;
    const secondSwaps = swaps.filter((s) => s.blockTime === t);
    const poolTransactions = records.filter((s) => s.blockTime === t).length;
    const failedTransactions = count(t, "failed_tx");
    const noSwapTransactions = count(t, "no_events");
    const swapTransactions = count(t, "swaps");
    const pendingTransactions = count(t, "pending");
    const unresolvedTransactions = count(t, "unresolved");
    const rejectedTransactions = count(t, "rejected");
    const outOfRange = count(t, "out_of_range");
    if (poolTransactions !== failedTransactions + noSwapTransactions + swapTransactions + pendingTransactions + unresolvedTransactions + rejectedTransactions + outOfRange)
      throw new Error(`transaction status mismatch at ${t}`);
    return {
      t, poolTransactions, failedTransactions, noSwapTransactions, swapTransactions,
      pendingTransactions, unresolvedTransactions, rejectedTransactions,
      swaps: secondSwaps.length, buys: secondSwaps.filter((s) => s.side === "buy").length,
      sells: secondSwaps.filter((s) => s.side === "sell").length, candle: candles.get(t) ?? null,
    };
  });
  const base = {
    format: "finalized-pumpswap-range-evidence-v1" as const,
    pool: cp.pool, mint: cp.mint, startTs: cp.startTs, endTs: cp.endTs,
    complete: r.complete, stoppedBy: r.stoppedBy, incompleteReasons: r.incompleteReasons,
    coverage: {
      startSlot: cp.slotCoverage.startSlot, endSlot: cp.slotCoverage.endSlot,
      nextSlot: cp.slotCoverage.nextSlot, transactionOffset: cp.slotCoverage.transactionOffset,
      checkedSlots: cp.slotCoverage.checked, skippedSlots: cp.slotCoverage.skipped,
      done: cp.slotCoverage.done, error: cp.slotCoverage.error,
      startBoundaryBlockTime: boundaryTimes?.start ?? null, endBoundaryBlockTime: boundaryTimes?.end ?? null,
    },
    totals: { ...r.signatures, swaps: swaps.length, rejectedEvents: cp.rejectedEvents }, seconds, swaps,
  };
  const hashes = {
    algorithm: "sha256" as const, canonicalization: "sorted-object-keys-json" as const,
    sourceCheckpoint: evidenceHash(cp), transactionRecords: evidenceHash(cp.sigs), swapRows: evidenceHash(cp.swaps),
    content: evidenceHash(base),
  };
  return { ...base, hashes };
}
