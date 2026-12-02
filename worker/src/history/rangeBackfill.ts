import { CandleBuilder, type Candle } from "../../../src/lib/market/candles.ts";
import { orderSwaps } from "./service.ts";
import { isBackoff, type Priority } from "./rpc.ts";
import { verifyPoolAccount, extractPumpSwapSwaps, type VerifiedPool } from "./pumpSwapEvents.ts";
import type { VerifiedSwap } from "./pumpEvents.ts";

// Independent read-only recovery. Finalized block audit is required for whole-range completeness:
// an address listing, arbitrary cursor or exhausted provider history cannot prove every slot was covered.
export const RANGE_SIG_PAGE = 1_000;
export const RANGE_MAX_TRIES = 6;
export const RANGE_MAX_SLOTS = 2_048;
export type SigStatus = "pending" | "swaps" | "no_events" | "failed_tx" | "unresolved" | "rejected" | "out_of_range";
export interface SigRecord { slot: number; blockTime: number | null; rank: number; txIndex: number | null; status: SigStatus; tries: number; swapIds: string[]; lastError?: string; rejectedEvents?: number }
export interface RangeCheckpoint {
  version: 2; pool: string; mint: string; startTs: number; endTs: number;
  enumeration: { before: string | null; startedBefore: string | null; pages: number; done: boolean; truncated: boolean; scannedRows: number; newerThanRange: number; olderSeen: boolean; upperVerified: boolean; historyEnded: boolean };
  slotCoverage?: { startSlot: number; endSlot: number; nextSlot: number; transactionOffset: number; checked: number; skipped: number; done: boolean; error: string | null };
  nextRank: number; sigCount: number;
  sigs: Record<string, SigRecord>;
  swaps: Record<string, VerifiedSwap & { rank: number; txIndex: number | null }>;
  rejectedEvents: number;
}
export interface RangeOptions {
  pool: string; mint: string; startTs: number; endTs: number;
  /** An arbitrary cursor is useful for partial recovery, never independent upper-boundary proof. */
  beforeSignature?: string;
  dryRun?: boolean;
  maxPages?: number; maxTx?: number; maxSignatures?: number; checkpointEvery?: number;
  /** Optional independent audit of every numerical slot between blocks strictly outside both time boundaries. */
  startSlot?: number; endSlot?: number; maxBlocks?: number;
}
export interface RangeDeps {
  rpc: <T>(method: string, params: unknown[], prio?: Priority) => Promise<T>;
  load: () => Promise<RangeCheckpoint | null>;
  save: (c: RangeCheckpoint) => Promise<void>;
}
export interface RangeReport {
  pool: string; mint: string; startTs: number; endTs: number; dryRun: boolean;
  enumeration: RangeCheckpoint["enumeration"];
  slotCoverage: RangeCheckpoint["slotCoverage"] | null;
  signatures: { enumerated: number; failedTx: number; pending: number; decodedWithSwaps: number; noPoolEvents: number; unresolved: number; rejected: number; outOfRange: number; missingBlockTime: number };
  swaps: number; rejectedEvents: number; fetchedThisRun: number;
  stoppedBy: "done" | "page_budget" | "tx_budget" | "rate_limited" | "dry_run" | "signature_cap" | "block_budget" | "slot_unavailable";
  enumerationComplete: boolean; complete: boolean; incompleteReasons: string[]; candles1s: Candle[];
}
export class RangeCheckpointMismatch extends Error {}
const integer = (n: number, min = 0) => Number.isSafeInteger(n) && n >= min;
function count(name: string, n: number): number {
  if (!integer(n, 1)) throw new Error(`invalid ${name}: expected a positive safe integer`);
  return n;
}
function fresh(o: RangeOptions): RangeCheckpoint {
  return { version: 2, pool: o.pool, mint: o.mint, startTs: o.startTs, endTs: o.endTs,
    enumeration: { before: o.beforeSignature ?? null, startedBefore: o.beforeSignature ?? null, pages: 0, done: false, truncated: false, scannedRows: 0, newerThanRange: 0, olderSeen: false, upperVerified: !o.beforeSignature, historyEnded: false },
    ...(o.startSlot != null && o.endSlot != null ? { slotCoverage: { startSlot: o.startSlot, endSlot: o.endSlot, nextSlot: o.startSlot, transactionOffset: 0, checked: 0, skipped: 0, done: false, error: null } } : {}),
    nextRank: 0, sigCount: 0, sigs: {}, swaps: {}, rejectedEvents: 0 };
}
function record(cp: RangeCheckpoint, signature: string, slot: number, time: number | null, txIndex: number | null, failed: boolean): SigRecord {
  const prior = cp.sigs[signature];
  if (prior) return prior;
  cp.sigCount++;
  return cp.sigs[signature] = { slot, blockTime: time, rank: -(cp.nextRank++), txIndex, status: failed && time != null ? "failed_tx" : "pending", tries: 0, swapIds: [] };
}
function decode(cp: RangeCheckpoint, pool: VerifiedPool, sig: string, s: SigRecord, tx: any) {
  const time = integer(tx?.blockTime) ? tx.blockTime as number : null;
  if (time == null || !integer(tx?.slot) || tx.slot !== s.slot || !tx?.meta || !Array.isArray(tx?.transaction?.message?.accountKeys)) {
    s.status = "unresolved"; s.lastError = "missing block time, slot mismatch or unverifiable transaction metadata"; return;
  }
  s.blockTime = time;
  if (time < cp.startTs || time > cp.endTs) { s.status = "out_of_range"; return; }
  if (tx.meta.err != null) { s.status = "failed_tx"; return; }
  const res = extractPumpSwapSwaps(tx, sig, pool);
  cp.rejectedEvents -= s.rejectedEvents ?? 0;
  s.rejectedEvents = res.rejectedEvents; cp.rejectedEvents += res.rejectedEvents;
  s.status = res.rejectedEvents ? "rejected" : res.reason === "failed_tx" || res.reason === "bad_decimals" ? "unresolved" : res.swaps.length ? "swaps" : "no_events";
  // Retain validated events even in a transaction with another rejected event, with coverage explicitly partial.
  for (const w of res.swaps) {
    if (w.blockTime < cp.startTs || w.blockTime > cp.endTs) continue;
    cp.swaps[w.id] = { ...w, rank: s.rank, txIndex: s.txIndex };
    if (!s.swapIds.includes(w.id)) s.swapIds.push(w.id);
  }
}

export async function runRangeBackfill(o: RangeOptions, deps: RangeDeps): Promise<RangeReport> {
  if (!integer(o.startTs) || !integer(o.endTs) || o.startTs > o.endTs) throw new Error("invalid range");
  const maxPages = count("maxPages", o.maxPages ?? 20), maxTx = count("maxTx", o.maxTx ?? 200);
  const maxSigs = count("maxSignatures", o.maxSignatures ?? 5_000), every = count("checkpointEvery", o.checkpointEvery ?? 10);
  const maxBlocks = count("maxBlocks", o.maxBlocks ?? 8);
  const slotMode = o.startSlot != null || o.endSlot != null;
  if (slotMode && (o.startSlot == null || o.endSlot == null || !integer(o.startSlot) || !integer(o.endSlot) || o.startSlot >= o.endSlot || o.endSlot - o.startSlot + 1 > RANGE_MAX_SLOTS || o.beforeSignature)) throw new Error("invalid slot audit bounds (both slots required, <= 2048 slots, no --before)");
  let cp = await deps.load();
  if (cp && (cp.version !== 2 || cp.pool !== o.pool || cp.mint !== o.mint || cp.startTs !== o.startTs || cp.endTs !== o.endTs || cp.enumeration.startedBefore !== (o.beforeSignature ?? null) || !!cp.slotCoverage !== slotMode || (slotMode && (cp.slotCoverage?.startSlot !== o.startSlot || cp.slotCoverage?.endSlot !== o.endSlot))))
    throw new RangeCheckpointMismatch("checkpoint identity, bounds or version mismatch; preserve legacy v1 evidence and start a separate v2 checkpoint");
  cp ??= fresh(o);
  cp.sigCount = Object.keys(cp.sigs).length; // once per run, never per row
  const acc = await deps.rpc<{ value: unknown }>("getAccountInfo", [o.pool, { encoding: "base64", commitment: "finalized" }], 2);
  const pool = verifyPoolAccount(o.pool, o.mint, acc?.value);
  let stoppedBy: RangeReport["stoppedBy"] = "done", fetched = 0, sinceSave = 0;
  const e = cp.enumeration;
  try {
    if (slotMode && o.startSlot != null && o.endSlot != null) {
      const block = (slot: number) => deps.rpc<any>("getBlock", [slot, { encoding: "json", commitment: "finalized", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false }], 2);
      // Independently establish both bounds every run. Missing/history-limited boundary blocks fail closed.
      const first = await block(o.startSlot), last = await block(o.endSlot);
      if (!integer(first?.blockTime) || !integer(last?.blockTime) || first.blockTime >= o.startTs || last.blockTime <= o.endTs) throw new Error("slot audit boundary blocks do not independently bracket the requested time range");
      const audit = cp.slotCoverage ??= { startSlot: o.startSlot, endSlot: o.endSlot, nextSlot: o.startSlot, transactionOffset: 0, checked: 0, skipped: 0, done: false, error: null };
      audit.error = null; e.truncated = false;
      let blocks = 0;
      while (!audit.done && !o.dryRun) {
        if (blocks >= maxBlocks) { stoppedBy = "block_budget"; break; }
        const slot = audit.nextSlot; let b: any; blocks++;
        try { b = slot === o.startSlot ? first : slot === o.endSlot ? last : await block(slot); }
        catch (err) {
          if (isBackoff(err)) throw err;
          // Even -32007 can mean a ledger jump/history limit, not just a skipped slot.
          // Without independent skipped-slot proof, keep the slot unresolved and resumable.
          audit.error = `slot ${slot} unavailable: ${(err as Error).message}`; stoppedBy = "slot_unavailable"; break;
        }
        if (!integer(b?.blockTime) || !Array.isArray(b?.transactions)) { audit.error = `slot ${slot} missing time or transactions`; stoppedBy = "slot_unavailable"; break; }
        let capped = false;
        if (b.blockTime >= o.startTs && b.blockTime <= o.endTs) {
          for (let i = audit.transactionOffset; i < b.transactions.length; i++) {
            const tx = b.transactions[i], msg = tx?.transaction?.message;
            if (!Array.isArray(msg?.accountKeys) || !msg.accountKeys.every((k: unknown) => typeof k === "string") || !tx?.meta || (msg.addressTableLookups?.length && (!Array.isArray(tx.meta.loadedAddresses?.writable) || !Array.isArray(tx.meta.loadedAddresses?.readonly)))) { audit.error = `slot ${slot} contains unverifiable transaction`; stoppedBy = "slot_unavailable"; capped = true; break; }
            const keys = [...msg.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
            if (keys.includes(o.pool)) {
              const sig = tx.transaction.signatures?.[0]; if (typeof sig !== "string") throw new Error("missing transaction signature");
              if (!cp.sigs[sig] && cp.sigCount >= maxSigs) { e.truncated = true; stoppedBy = "signature_cap"; capped = true; break; }
              const s = record(cp, sig, slot, b.blockTime, i, tx.meta.err != null); s.txIndex = i;
              decode(cp, pool, sig, s, { ...tx, slot, blockTime: b.blockTime });
            }
            audit.transactionOffset = i + 1;
            if (++sinceSave >= every) { await deps.save(cp); sinceSave = 0; }
          }
        }
        if (capped) break; // offset stays before the unconsumed row
        audit.checked++; audit.nextSlot++; audit.transactionOffset = 0;
        audit.done = audit.nextSlot > audit.endSlot;
        await deps.save(cp);
      }
    } else {
      let pages = 0;
      while (!e.done) {
        if (pages >= maxPages) { stoppedBy = "page_budget"; break; }
        const params: Record<string, unknown> = { limit: RANGE_SIG_PAGE, commitment: "finalized" };
        if (e.before) params.before = e.before;
        const rows = await deps.rpc<{ signature: string; slot: number; err: unknown; blockTime: number | null; transactionIndex?: number | null }[]>("getSignaturesForAddress", [o.pool, params], 2);
        pages++; e.pages++;
        if (!Array.isArray(rows)) throw new Error("malformed signature page");
        let capped = false;
        for (const r of rows) {
          if (typeof r.signature !== "string" || !integer(r.slot)) throw new Error("malformed signature row");
          const time = r.blockTime != null && integer(r.blockTime) ? r.blockTime : null;
          if (time != null && time > o.endTs) { e.scannedRows++; e.before = r.signature; e.newerThanRange++; continue; }
          if (time != null && time < o.startTs) { e.scannedRows++; e.before = r.signature; e.olderSeen = true; e.done = true; break; }
          if (!cp.sigs[r.signature] && cp.sigCount >= maxSigs) { e.truncated = true; stoppedBy = "signature_cap"; capped = true; break; }
          e.scannedRows++; e.before = r.signature;
          const txIndex = r.transactionIndex != null && integer(r.transactionIndex) ? r.transactionIndex : null;
          record(cp, r.signature, r.slot, time, txIndex, r.err != null);
        }
        if (capped) { await deps.save(cp); break; } // never advance cursor past capped row
        e.truncated = false;
        if (rows.length < RANGE_SIG_PAGE && !e.done) { e.done = true; e.historyEnded = true; }
        await deps.save(cp);
      }
      if (!o.dryRun) for (const [sig, s] of Object.entries(cp.sigs).sort((a, b) => b[1].slot - a[1].slot)) {
        if (s.status !== "pending") continue;
        if (fetched >= maxTx) { stoppedBy = "tx_budget"; break; }
        fetched++; s.tries++;
        try {
          const tx = await deps.rpc<any>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "finalized" }], 2);
          if (tx == null) { s.lastError = "transaction not returned"; if (s.tries >= RANGE_MAX_TRIES) s.status = "unresolved"; }
          else decode(cp, pool, sig, s, tx);
        } catch (err) {
          if (isBackoff(err)) { s.tries--; throw err; }
          s.lastError = (err as Error).message; if (s.tries >= RANGE_MAX_TRIES) s.status = "unresolved";
        }
        if (++sinceSave >= every) { await deps.save(cp); sinceSave = 0; }
      }
    }
    if (o.dryRun && stoppedBy === "done") stoppedBy = "dry_run";
  } catch (err) {
    if (!isBackoff(err)) { await deps.save(cp); throw err; }
    stoppedBy = "rate_limited";
  }
  await deps.save(cp);
  return report(cp, !!o.dryRun, fetched, stoppedBy);
}

export function report(cp: RangeCheckpoint, dryRun: boolean, fetched: number, stoppedBy: RangeReport["stoppedBy"]): RangeReport {
  const list = Object.values(cp.sigs), c = (st: SigStatus) => list.filter((s) => s.status === st).length;
  const b = new CandleBuilder(), swaps = orderSwaps(Object.values(cp.swaps));
  for (const s of swaps) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  const signatures = { enumerated: list.length, failedTx: c("failed_tx"), pending: c("pending"), decodedWithSwaps: c("swaps"), noPoolEvents: c("no_events"), unresolved: c("unresolved"), rejected: c("rejected"), outOfRange: c("out_of_range"), missingBlockTime: list.filter((s) => s.blockTime == null).length };
  const e = cp.enumeration, incompleteReasons: string[] = [];
  const enumerationComplete = e.done && e.upperVerified && e.olderSeen && !e.truncated;
  if (!cp.slotCoverage?.done) {
    incompleteReasons.push("finalized_slot_coverage_not_verified");
    if (!cp.slotCoverage) {
      if (!e.upperVerified) incompleteReasons.push("upper_boundary_unverified");
      if (!e.olderSeen) incompleteReasons.push(e.historyEnded ? "provider_history_ended_before_range_start" : "lower_boundary_not_reached");
    }
  }
  if (e.truncated) incompleteReasons.push("signature_cap");
  if (cp.slotCoverage?.error) incompleteReasons.push("slot_unavailable");
  if (signatures.pending) incompleteReasons.push("pending_signatures");
  if (signatures.unresolved) incompleteReasons.push("unresolved_signatures");
  if (signatures.missingBlockTime) incompleteReasons.push("missing_transaction_block_time");
  if (signatures.rejected || cp.rejectedEvents) incompleteReasons.push("rejected_events");
  return { pool: cp.pool, mint: cp.mint, startTs: cp.startTs, endTs: cp.endTs, dryRun, enumeration: { ...e }, slotCoverage: cp.slotCoverage ? { ...cp.slotCoverage } : null, signatures, swaps: swaps.length, rejectedEvents: cp.rejectedEvents, fetchedThisRun: fetched, stoppedBy, enumerationComplete, complete: !dryRun && incompleteReasons.length === 0, incompleteReasons, candles1s: b.candles(1) };
}
