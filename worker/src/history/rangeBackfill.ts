import { CandleBuilder, type Candle } from "../../../src/lib/market/candles.ts";
import { orderSwaps } from "./service.ts";
import { isBackoff, type Priority } from "./rpc.ts";
import { verifyPoolAccount, extractPumpSwapSwaps, type VerifiedPool } from "./pumpSwapEvents.ts";
import type { VerifiedSwap } from "./pumpEvents.ts";

// Resumable, bounded, read-only backfill of one verified PumpSwap pool over an explicit [startTs, endTs] range.
// Uses only standard Solana JSON-RPC (getAccountInfo, getSignaturesForAddress, getTransaction) at backfill
// priority, the unchanged exact pool/mint/vault/transaction validation, and signature:instruction identity.
// It never touches quotes, executable state or paper orders, and never reports completeness beyond what it
// actually enumerated and decoded within its explicit bounds.

export const RANGE_SIG_PAGE = 1_000;
export const RANGE_MAX_TRIES = 6;
export type SigStatus = "pending" | "swaps" | "no_events" | "failed_tx" | "unresolved";
export interface SigRecord { slot: number; blockTime: number | null; rank: number; txIndex: number | null; status: SigStatus; tries: number; swapIds: string[]; lastError?: string }
export interface RangeCheckpoint {
  version: 1; pool: string; mint: string; startTs: number; endTs: number;
  enumeration: { before: string | null; pages: number; done: boolean; truncated: boolean; scannedRows: number; newerThanRange: number; olderSeen: boolean };
  nextRank: number;
  sigs: Record<string, SigRecord>;
  swaps: Record<string, VerifiedSwap & { rank: number; txIndex: number | null }>;
  rejectedEvents: number;
}
export interface RangeOptions {
  pool: string; mint: string; startTs: number; endTs: number;
  /** Optional cursor to begin enumeration below (newest-first) instead of the chain tip. */
  beforeSignature?: string;
  dryRun?: boolean;
  /** Per-run budget: listing pages and transaction fetches. A run that hits a budget stops resumably. */
  maxPages?: number; maxTx?: number;
  /** Hard bound on in-range signatures retained; beyond it enumeration stops and is reported truncated. */
  maxSignatures?: number;
  checkpointEvery?: number;
}
export interface RangeDeps {
  rpc: <T>(method: string, params: unknown[], prio?: Priority) => Promise<T>;
  load: () => Promise<RangeCheckpoint | null>;
  save: (c: RangeCheckpoint) => Promise<void>;
}
export interface RangeReport {
  pool: string; mint: string; startTs: number; endTs: number; dryRun: boolean;
  enumeration: RangeCheckpoint["enumeration"];
  signatures: { enumerated: number; failedTx: number; pending: number; decodedWithSwaps: number; noPoolEvents: number; unresolved: number };
  swaps: number; rejectedEvents: number; fetchedThisRun: number; stoppedBy: "done" | "page_budget" | "tx_budget" | "rate_limited" | "dry_run";
  complete: boolean; candles1s: Candle[];
}

export class RangeCheckpointMismatch extends Error {}

function fresh(o: RangeOptions): RangeCheckpoint {
  return { version: 1, pool: o.pool, mint: o.mint, startTs: o.startTs, endTs: o.endTs,
    enumeration: { before: o.beforeSignature ?? null, pages: 0, done: false, truncated: false, scannedRows: 0, newerThanRange: 0, olderSeen: false },
    nextRank: 0, sigs: {}, swaps: {}, rejectedEvents: 0 };
}

export async function runRangeBackfill(o: RangeOptions, deps: RangeDeps): Promise<RangeReport> {
  if (!(Number.isInteger(o.startTs) && Number.isInteger(o.endTs) && o.startTs <= o.endTs)) throw new Error("invalid range");
  const maxPages = o.maxPages ?? 20, maxTx = o.maxTx ?? 200, maxSigs = o.maxSignatures ?? 5_000, every = o.checkpointEvery ?? 10;
  let cp = await deps.load();
  if (cp && (cp.version !== 1 || cp.pool !== o.pool || cp.mint !== o.mint || cp.startTs !== o.startTs || cp.endTs !== o.endTs))
    throw new RangeCheckpointMismatch("checkpoint belongs to a different pool, mint or range; refusing to mix");
  cp ??= fresh(o);

  // Fail closed: re-verify the exact pool account each run (owner, discriminator, PDA, base mint, WSOL quote, vaults).
  const acc = await deps.rpc<{ value: unknown }>("getAccountInfo", [o.pool, { encoding: "base64", commitment: "confirmed" }], 2);
  const pool: VerifiedPool = verifyPoolAccount(o.pool, o.mint, acc?.value);

  let stoppedBy: RangeReport["stoppedBy"] = "done", fetched = 0, sinceSave = 0;
  const e = cp.enumeration;
  try {
    let pages = 0;
    while (!e.done) {
      if (pages >= maxPages) { stoppedBy = "page_budget"; break; }
      const params: Record<string, unknown> = { limit: RANGE_SIG_PAGE, commitment: "confirmed" };
      if (e.before) params.before = e.before;
      const rows = await deps.rpc<{ signature: string; slot: number; err: unknown; blockTime: number | null; transactionIndex?: number | null }[]>("getSignaturesForAddress", [o.pool, params], 2);
      pages++; e.pages++;
      if (!Array.isArray(rows)) throw new Error("malformed signature page");
      for (const r of rows) {
        e.scannedRows++; e.before = r.signature;
        if (r.blockTime != null && r.blockTime > o.endTs) { e.newerThanRange++; continue; }
        if (r.blockTime != null && r.blockTime < o.startTs) { e.olderSeen = true; e.done = true; break; }
        if (cp.sigs[r.signature]) continue; // dedupe across overlapping pages / resumed runs
        if (Object.keys(cp.sigs).length >= maxSigs) { e.truncated = true; e.done = true; break; }
        const txIndex = typeof r.transactionIndex === "number" && Number.isInteger(r.transactionIndex) && r.transactionIndex >= 0 ? r.transactionIndex : null;
        // Listing is newest-first; a decreasing rank keeps deterministic chronological order within a slot.
        cp.sigs[r.signature] = { slot: r.slot, blockTime: r.blockTime, rank: -(cp.nextRank++), txIndex, status: r.err != null ? "failed_tx" : "pending", tries: 0, swapIds: [] };
      }
      if (rows.length < RANGE_SIG_PAGE && !e.done) e.done = true; // reached the address's first signature
      await deps.save(cp);
    }
    if (o.dryRun) { stoppedBy = stoppedBy === "done" ? "dry_run" : stoppedBy; }
    else for (const [sig, s] of Object.entries(cp.sigs).sort((a, b) => b[1].slot - a[1].slot)) {
      if (s.status !== "pending") continue;
      if (fetched >= maxTx) { stoppedBy = "tx_budget"; break; }
      fetched++; s.tries++;
      let tx: any;
      try { tx = await deps.rpc<any>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }], 2); }
      catch (err) {
        if (isBackoff(err)) { s.tries--; throw err; }
        s.lastError = (err as Error).message;
        if (s.tries >= RANGE_MAX_TRIES) s.status = "unresolved";
        continue;
      }
      if (tx == null) { s.lastError = "transaction not returned"; if (s.tries >= RANGE_MAX_TRIES) s.status = "unresolved"; continue; }
      const res = extractPumpSwapSwaps(tx, sig, pool);
      cp.rejectedEvents += res.rejectedEvents;
      if (res.reason === "failed_tx") s.status = tx?.meta?.err != null ? "failed_tx" : "unresolved";
      else if (res.swaps.length) {
        s.status = "swaps"; s.blockTime = tx.blockTime;
        for (const w of res.swaps) {
          // Range is defined by block time; anything outside it is never added.
          if (w.blockTime < o.startTs || w.blockTime > o.endTs) continue;
          cp.swaps[w.id] = { ...w, rank: s.rank, txIndex: s.txIndex };
          s.swapIds.push(w.id);
        }
      } else s.status = "no_events";
      if (++sinceSave >= every) { await deps.save(cp); sinceSave = 0; }
    }
  } catch (err) {
    if (!isBackoff(err)) { await deps.save(cp); throw err; }
    stoppedBy = "rate_limited";
  }
  await deps.save(cp);
  return report(cp, !!o.dryRun, fetched, stoppedBy);
}

export function report(cp: RangeCheckpoint, dryRun: boolean, fetched: number, stoppedBy: RangeReport["stoppedBy"]): RangeReport {
  const list = Object.values(cp.sigs);
  const c = (st: SigStatus) => list.filter((s) => s.status === st).length;
  const b = new CandleBuilder();
  const swaps = orderSwaps(Object.values(cp.swaps));
  for (const s of swaps) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  const signatures = { enumerated: list.length, failedTx: c("failed_tx"), pending: c("pending"), decodedWithSwaps: c("swaps"), noPoolEvents: c("no_events"), unresolved: c("unresolved") };
  // Complete only when enumeration reached past the range start (or the address's first signature) without truncation,
  // and every enumerated signature was resolved.
  const complete = cp.enumeration.done && !cp.enumeration.truncated && signatures.pending === 0 && signatures.unresolved === 0;
  return { pool: cp.pool, mint: cp.mint, startTs: cp.startTs, endTs: cp.endTs, dryRun, enumeration: { ...cp.enumeration }, signatures,
    swaps: swaps.length, rejectedEvents: cp.rejectedEvents, fetchedThisRun: fetched, stoppedBy, complete, candles1s: b.candles(1) };
}
