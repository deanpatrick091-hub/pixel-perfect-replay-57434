import { CandleBuilder, type Candle } from "../../../src/lib/market/candles.ts";
import { log } from "../log.ts";
import { RpcBusy, RpcForbidden, RpcLimited, isBackoff, type Priority } from "./rpc.ts";
import { bondingCurvePda, extractSwaps, PUMP_PROGRAM, type VerifiedSwap } from "./pumpEvents.ts";
import { PublicKey } from "@solana/web3.js";
import { PoolInvalid, verifyPoolAccount, extractPumpSwapSwaps, PUMPSWAP_PROGRAM, type VerifiedPool } from "./pumpSwapEvents.ts";
import { marketId, type Market } from "../store.ts";
import { decodeFinalizedSeedBlock } from "./indexedSeed.ts";
import type { TradeHint } from "./indexedTradeHints.ts";
import { extractPumpSwapLogSwaps } from "./logEvents.ts";
import { mergeForChart, validateArchive, type ArchiveSource, type ValidatedArchive } from "./archive.ts";

// Read-only chart history for viewed Pump.fun curves, from public Solana RPC.
// Kept entirely separate from the Store: it never touches executable state, quotes or paper orders.
//
// Work order per market: live hints (logsSubscribe) > newest signatures > older backfill.
// Identity vs order: a swap's identity is `signature:instructionPosition`. Its chart order is
// slot -> position within the slot -> event position. Within a slot we use the RPC's `transactionIndex` when every
// retained swap in that slot has a valid one; otherwise the RPC's listing order (deterministic, not guaranteed
// to be true execution order). Live hints get provisional ranks; a later signature listing adds transactionIndex.
export const TTL_MS = 15_000;          // re-list newest signatures at most this often
const CONTINUE_MS = 1_500;             // continue in-progress work this soon
const FAIL_RETRY_MS = 5_000;           // retry after a non-rate-limit failure
const SIG_PAGE = 100;
const FIRST_WINDOW = 100;              // first view seeds from the newest N signatures, then backfills older ones
export const BACKFILL_MAX_SIGS = 2_000; // older history: at most this many signatures listed in total...
// Quiet pools: 100 signatures can already span hours, so a 1h floor stopped backfill after the first page.
export const BACKFILL_MAX_AGE_SEC = 48 * 3_600; // ...and no older than this before the newest swap at first view
const BACKFILL_AHEAD = 100;            // don't list more older signatures than this ahead of decoding
const SIG_PAGES_PER_REFRESH = 3;
const TX_PER_REFRESH = 30;
// Older backfill gets a small slice per round so the gap-safe newest-signature scan (TTL) and live hints
// are never queued behind a long backfill run on the shared free-RPC budget.
export const BACKFILL_TX_PER_REFRESH = 6;
export const MAX_TRIES = 8;            // null / transport error: retried with backoff (~3 min) before being reported
const RETRY_BASE_MS = 1_000, RETRY_MAX_MS = 60_000;
export const MAX_PENDING = 600;
export const MAX_SCAN_ROWS = 600;
export const MAX_SWAPS = 5_000;
export const MAX_DONE_SIGS = 3_000;
const MAX_ENTRIES = 40;
export const VIEW_MS = 35_000;         // a market counts as viewed this long after its last history poll
const MAX_AGAIN = 4;
// One bounded full-block read can verify many known signatures on busy pools; keep it rare on free RPC.
export const DENSE_SLOT_MIN = 6;
const DENSE_SLOT_COOLDOWN_MS = 12_000;
const DENSE_SLOT_MAX_MATCHES = 64;
const ARCHIVE_RETRY_MS = 60_000;

/** An address mention is not a program invocation. Skip only complete runtime traces
 * known not to invoke the target venue, including via CPI. Unknown traces still use RPC.
 */
function completeTraceWithout(logs: string[] | undefined, program: string): boolean {
  if (!logs?.length) return false;
  const stack: string[] = [];
  let roots = 0;
  for (const line of logs) {
    if (typeof line !== "string" || line.startsWith("Log truncated")) return false;
    const invoke = /^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/.exec(line);
    if (invoke) {
      if (invoke[1] === program || Number(invoke[2]) !== stack.length + 1) return false;
      if (!stack.length) roots++;
      stack.push(invoke[1]!);
      continue;
    }
    const end = /^Program ([1-9A-HJ-NP-Za-km-z]+) (?:success|failed: .*)$/.exec(line);
    if (end) {
      if (stack.pop() !== end[1]) return false;
      continue;
    }
    // Only documented non-frame log formats may coexist with a negative proof.
    if (!stack.length || !/^(?:Program (?:log: |data: |return: |[1-9A-HJ-NP-Za-km-z]+ consumed )|Log truncated)/.test(line)) return false;
  }
  return roots > 0 && stack.length === 0;
}

export type HistoryState = "ok" | "partial" | "empty" | "loading" | "rate_limited" | "unavailable" | "unsupported" | "unknown_market";
export type Coverage = "in_progress" | "complete" | "incomplete";
export type BackfillState = "waiting" | "in_progress" | "done_start" | "done_limit" | "done_age";

interface SigMeta {
  signature: string; slot: number; rank: number; txIndex: number | null; prio: Priority;
  tries: number; nextTryAt: number; lastErr: "transport" | "null" | null; done: boolean; busy: boolean; hintAt: number | null; exhausted?: boolean;
}
interface RankedSwap extends VerifiedSwap { rank: number; txIndex: number | null; provisional?: boolean }
interface SigRow { signature: string; slot: number; err: unknown; blockTime: number | null; transactionIndex?: number | null }

interface Entry {
  marketId: string; curve: string; mint: string; kind: Market["kind"]; pool: VerifiedPool | null; poolError: string | null;
  denseSlotsTried: Set<number>;
  seedAt: number; seedLoading: boolean; seedSlots: Map<number, RankedSwap[]>;
  sigs: Map<string, SigMeta>; open: Set<SigMeta>; swaps: Map<string, RankedSwap>;
  newestSig: string | null;
  scan: { until: string | null; before: string | null; rows: SigRow[]; reconnectRevision: number } | null;
  reconnectRevision:number; scannedReconnectRevision:number;
  back: { state: BackfillState; before: string | null; listed: number; floorTs: number | null; oldestTs: number | null };
  highRank: number; lowRank: number; scanned: number; nonSwapTx: number; failedTx: number; rejectedEvents: number;
  missingTx: number; transportFailedTx: number; droppedTx: number; scanGaps: number; trimmedSwaps: number; trimmedBeforeTs: number | null;
  lastRpcAt: number | null; lastDataAt: number | null; scanDoneAt: number | null; completedAt: number | null; attemptedAt: number;
  failure: { kind: "rate_limited" | "unavailable"; message: string; at: number } | null;
  lastTxError: { message: string; at: number } | null;
  live: { hints: number; swaps: number; lastHintAt: number | null; hintToChartMs: number | null; chainToChartMs: number | null; samples: number[];
    logSwaps: number; logConfirmed: number; logMismatch: number; logFallback: number; logExpired: number; chainSamples: number[] };
  verified: number;
  archive: { state: "loading" | "ok" | "unavailable"; data: ValidatedArchive | null; error: string | null; at: number } | null;
  inflight: Promise<void> | null; again: boolean; lastUsed: number; version: number; built: { version: number; builder: CandleBuilder } | null;
}

export interface LiveView { state: (curve: string) => string; stats: { reconnects: number; failedExcluded: number; lastError: string | null } }
export interface HistoryDeps {
  rpc: <T>(method: string, params: unknown[], prio?: Priority) => Promise<T>;
  coolingDown: () => boolean; cooldownUntil?: () => number; now?: () => number;
  /** Schedules follow-up work for viewed markets (tests pass a no-op). */
  later?: (fn: () => void, ms: number) => void;
  onChange?: (marketId: string) => void;
  onPoolReady?: () => void;
  live?: LiveView;
  /** Optional read-only archive of recovered finalized swaps (chart only; off unless configured). */
  archive?: ArchiveSource;
  indexedHints?: (m: Market) => Promise<TradeHint[] | null>;
}

/** Why a market can't be charted: venue, quote currency and chain/identity are distinct from (pending/failed) on-chain pool verification. */
export type SupportCode = "unknown_market" | "unsupported_chain" | "unsupported_venue" | "unsupported_quote" | "identity_mismatch";
export type SupportStatus = SupportCode | "supported" | "pool_verification_pending" | "pool_verification_failed" | "pool_verified";
export type Support = { ok: true; curveStatus: Market["status"] } | { ok: false; state: "unsupported" | "unknown_market"; code: SupportCode; reason: string };

export function checkSupport(m: Market | undefined, id: string): Support {
  const no = (code: SupportCode, reason: string): Support => ({ ok: false, state: code === "unknown_market" ? "unknown_market" : "unsupported", code, reason });
  if (!m || m.id !== id) return no("unknown_market", "The connected market worker isn't tracking this market (it may have restarted), so its history can't be checked.");
  if (m.chain !== "solana") return no("unsupported_chain", "On-chain history is only implemented for Solana markets.");
  if (m.kind === "amm") {
    if (m.venue !== "pumpswap") return no("unsupported_venue", `Unsupported venue: AMM chart history is implemented only for PumpSwap pools (this market is on ${m.venue}).`);
    if (m.quoteCcy !== "SOL") return no("unsupported_quote", `Unsupported quote: only SOL-quoted PumpSwap pools are decoded (this pool is quoted in ${m.quoteCcy}).`);
    try { new PublicKey(m.address); new PublicKey(m.mint); } catch { return no("identity_mismatch", "Invalid PumpSwap pool or mint address."); }
    if (id !== marketId("solana", "amm", m.address)) return no("identity_mismatch", "Market id does not match its pool address.");
    return { ok: true, curveStatus: m.status };
  }
  if (m.venue !== "pumpfun") return no("unsupported_venue", `Unsupported venue: chart history for ${m.venue} curves isn't implemented.`);
  if (m.quoteCcy !== "SOL") return no("unsupported_quote", `Unsupported quote: only SOL-quoted curves are decoded (this one is quoted in ${m.quoteCcy}).`);
  if (id !== marketId("solana", "curve", m.address)) return no("identity_mismatch", "Market id does not match its curve address.");
  let pda: string | null = null;
  try { pda = bondingCurvePda(m.mint); } catch { /* invalid mint */ }
  if (pda !== m.address) return no("identity_mismatch", "Curve address does not match the Pump program's derived address for this mint.");
  return { ok: true, curveStatus: m.status };
}

const validIdx = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** Deterministic chart order for retained swaps (see header). */
export function orderSwaps<T extends { slot: number; rank: number; txIndex: number | null; eventIndex: number }>(list: T[]): T[] {
  const slotHasAllIdx = new Map<number, boolean>();
  for (const s of list) slotHasAllIdx.set(s.slot, (slotHasAllIdx.get(s.slot) ?? true) && s.txIndex != null);
  return [...list].sort((a, b) => {
    if (a.slot !== b.slot) return a.slot - b.slot;
    const useIdx = slotHasAllIdx.get(a.slot);
    const d = useIdx && a.txIndex != null && b.txIndex != null ? a.txIndex - b.txIndex : a.rank - b.rank;
    return d || a.rank - b.rank || a.eventIndex - b.eventIndex;
  });
}

// Live hints often arrive before the RPC node serves the transaction: retry those quickly (1s, 2s, 3s… capped at 5s).
const retryDelay = (tries: number, prio: Priority) =>
  prio === 0 ? Math.min(RETRY_BASE_MS * tries, 5_000) : Math.min(RETRY_BASE_MS * 2 ** (tries - 1), RETRY_MAX_MS);

export function createHistoryService(deps: HistoryDeps) {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((fn, ms) => { (setTimeout(fn, ms) as any).unref?.(); });
  const cache = new Map<string, Entry>();
  // Distinguishes this process's own revisions (authoritative) from a restarted worker's rebuilt snapshot.
  const instance = `${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const byCurve = new Map<string, Entry>();
  let denseSlotLastAt = -Infinity;
  let seedBusy = false, seedStart = -Infinity;
  const stats = { refreshes: 0, failures: 0, swapsDecoded: 0, denseSlotReads: 0, denseSlotVerified: 0, indexedSeeds: 0, indexedSeedSwaps: 0, liveHints: 0, nonVenueHints: 0, liveSwaps: 0, entries: () => cache.size };

  function entry(m: Market): Entry {
    let e = cache.get(m.id);
    // Never reuse a verified pool snapshot if market metadata changes its mint or kind.
    if (e && (e.mint !== m.mint || e.curve !== m.address || e.kind !== m.kind)) {
      cache.delete(m.id); byCurve.delete(e.curve); e.lastUsed = -Infinity;
      e = undefined;
    }
    if (!e) {
      e = { marketId: m.id, curve: m.address, mint: m.mint, kind: m.kind, pool: null, poolError: null, archive: null, seedAt: -Infinity, seedLoading: false, seedSlots: new Map(), denseSlotsTried: new Set(), sigs: new Map(), open: new Set(), swaps: new Map(), newestSig: null, scan: null, reconnectRevision:0, scannedReconnectRevision:0,
        back: { state: "waiting", before: null, listed: 0, floorTs: null, oldestTs: null },
        highRank: 0, lowRank: 0, scanned: 0, nonSwapTx: 0, failedTx: 0, rejectedEvents: 0, missingTx: 0, transportFailedTx: 0, droppedTx: 0, scanGaps: 0,
        trimmedSwaps: 0, trimmedBeforeTs: null, lastRpcAt: null, lastDataAt: null, scanDoneAt: null, completedAt: null, attemptedAt: 0,
        failure: null, lastTxError: null, live: { hints: 0, swaps: 0, lastHintAt: null, hintToChartMs: null, chainToChartMs: null, samples: [], logSwaps: 0, logConfirmed: 0, logMismatch: 0, logFallback: 0, logExpired: 0, chainSamples: [] }, verified: 0,
        inflight: null, again: false, lastUsed: now(), version: 0, built: null };
      cache.set(m.id, e); byCurve.set(m.address, e);
      if (cache.size > MAX_ENTRIES) {
        const old = [...cache.values()].filter((x) => !x.inflight && x !== e).sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (old) { cache.delete(old.marketId); byCurve.delete(old.curve); }
      }
    }
    return e;
  }

  const addSig = (e: Entry, r: { signature: string; slot: number; transactionIndex?: unknown }, rank: number, prio: Priority, hintAt: number | null = null) => {
    const s: SigMeta = { signature: r.signature, slot: r.slot, rank, txIndex: validIdx(r.transactionIndex), prio, tries: 0, nextTryAt: 0, lastErr: null, done: false, busy: false, hintAt };
    e.sigs.set(s.signature, s); e.open.add(s);
    return s;
  };
  const finish = (e: Entry, s: SigMeta) => { s.done = true; e.open.delete(s); };

  function learnIndex(e: Entry, r: SigRow) {
    // A live-hinted signature learns its RPC transactionIndex once the listing returns it.
    const known = e.sigs.get(r.signature);
    const idx = validIdx(r.transactionIndex);
    if (!known || known.txIndex != null || idx == null) return;
    known.txIndex = idx;
    for (const w of e.swaps.values()) if (w.signature === r.signature) { w.txIndex = idx; e.version++; }
  }

  function closeScan(e: Entry, rows: SigRow[]) {
    const seen = new Set<string>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (seen.has(r.signature)) continue;
      seen.add(r.signature);
      if (e.sigs.has(r.signature)) { learnIndex(e, r); continue; }
      const rank = ++e.highRank;
      if (r.err != null) { e.failedTx++; continue; }
      addSig(e, r, rank, 1);
    }
    const first = !e.scanDoneAt;
    e.scannedReconnectRevision=e.scan?.reconnectRevision??e.scannedReconnectRevision;
    if (rows.length) e.newestSig = rows[0].signature;
    e.scan = null;
    e.scanDoneAt = now();
    if (first && e.back.state === "waiting") {
      // Seeded from the newest window; older history is fetched progressively within fixed bounds.
      const newestTs = rows.find((r) => r.blockTime)?.blockTime ?? Math.floor(now() / 1000);
      const oldest = rows[rows.length - 1];
      e.back.listed = seen.size;
      e.back.oldestTs = oldest?.blockTime ?? null;
      e.back.floorTs = newestTs - BACKFILL_MAX_AGE_SEC;
      if (rows.length < FIRST_WINDOW) e.back.state = "done_start";
      else if (e.back.listed >= BACKFILL_MAX_SIGS) e.back.state = "done_limit";
      else if (oldest?.blockTime != null && oldest.blockTime < e.back.floorTs) e.back.state = "done_age";
      else { e.back.state = "in_progress"; e.back.before = oldest.signature; }
    }
    while (e.open.size > MAX_PENDING) evictPending(e);
    const done = [...e.sigs.values()].filter((s) => s.done);
    if (done.length > MAX_DONE_SIGS) for (const s of done.sort((a, b) => a.rank - b.rank).slice(0, done.length - MAX_DONE_SIGS)) e.sigs.delete(s.signature);
  }

  async function scanSignatures(e: Entry) {
    if (!e.scan) e.scan = { until: e.newestSig, before: null, rows: [], reconnectRevision:e.reconnectRevision };
    const scan = e.scan;
    for (let page = 0; page < SIG_PAGES_PER_REFRESH; page++) {
      if (page > 0 && liveReady(e)) return; // a live hint arrived: decode it now; the scan cursor is kept
      const params: Record<string, unknown> = { limit: SIG_PAGE, commitment: "confirmed" };
      if (scan.until) params.until = scan.until;
      if (scan.before) params.before = scan.before;
      const rows = await deps.rpc<SigRow[]>("getSignaturesForAddress", [e.curve, params], 1);
      e.lastRpcAt = now();
      scan.rows.push(...rows);
      if (rows.length) scan.before = rows[rows.length - 1].signature;
      const exhausted = rows.length < SIG_PAGE;
      const windowFull = !scan.until && scan.rows.length >= FIRST_WINDOW;
      if (exhausted || windowFull) return closeScan(e, scan.rows);
      if (scan.rows.length >= MAX_SCAN_ROWS) {
        e.scanGaps++;
        log("warn", "history scan gap", { market: e.marketId, rows: scan.rows.length });
        return closeScan(e, scan.rows.slice(0, MAX_SCAN_ROWS));
      }
    }
  }

  const backfillDue = (e: Entry) => e.back.state === "in_progress" && !e.scan &&
    [...e.open].filter((s) => s.prio < 2).length < 10 && [...e.open].filter((s) => s.prio === 2).length < BACKFILL_AHEAD;

  async function backfillPage(e: Entry) {
    const b = e.back;
    const rows = await deps.rpc<SigRow[]>("getSignaturesForAddress", [e.curve, { limit: SIG_PAGE, commitment: "confirmed", before: b.before }], 2);
    e.lastRpcAt = now();
    for (const r of rows) { // newest first: each older row gets a lower rank
      if (b.floorTs != null && r.blockTime != null && r.blockTime < b.floorTs) { b.state = "done_age"; break; }
      if (b.listed >= BACKFILL_MAX_SIGS) { b.state = "done_limit"; break; }
      b.before = r.signature;
      if (e.sigs.has(r.signature)) { learnIndex(e, r); continue; }
      b.listed++;
      if (r.blockTime != null) b.oldestTs = r.blockTime;
      const rank = --e.lowRank;
      if (r.err != null) { e.failedTx++; continue; }
      addSig(e, r, rank, 2);
    }
    if (b.state === "in_progress" && rows.length < SIG_PAGE) b.state = "done_start";
    if (b.state === "in_progress" && b.listed >= BACKFILL_MAX_SIGS) b.state = "done_limit";
  }

  function trimSwaps(e: Entry) {
    if (e.swaps.size <= MAX_SWAPS) return;
    const ordered = orderSwaps([...e.swaps.values()]);
    for (const s of ordered.slice(0, e.swaps.size - MAX_SWAPS)) { e.swaps.delete(s.id); e.trimmedSwaps++; }
    const first = ordered[ordered.length - MAX_SWAPS];
    e.trimmedBeforeTs = first ? first.blockTime : e.trimmedBeforeTs;
    e.version++;
  }

  function nextSig(e: Entry, maxPrio: Priority): SigMeta | null {
    const t = now();
    let best: SigMeta | null = null;
    for (const s of e.open) {
      if (s.busy || s.nextTryAt > t || s.prio > maxPrio) continue;
      if (!best || s.prio < best.prio || (s.prio === best.prio && s.rank > best.rank)) best = s;
    }
    return best;
  }

  function dropProvisional(e: Entry, signature: string, why: "expired") {
    let n = 0;
    for (const w of [...e.swaps.values()]) if (w.provisional && w.signature === signature) { e.swaps.delete(w.id); n++; }
    if (!n) return;
    if (why === "expired") e.live.logExpired += n;
    e.version++;
    log("warn", "provisional swap removed: transaction could not be verified", { market: e.marketId, sig: signature });
    deps.onChange?.(e.marketId);
  }

  // Keep the same memory/RPC budget: recent notifications displace the oldest
  // lowest-priority idle work, rather than being discarded before log validation.
  // Removing its provisional bars is mandatory: no orphaned unreconciled data.
  function evictPending(e: Entry): boolean {
    const s = [...e.open].filter((x) => !x.busy)
      .sort((a, b) => b.prio - a.prio || a.rank - b.rank)[0];
    if (!s) return false;
    finish(e, s); e.droppedTx++;
    dropProvisional(e, s.signature, "expired");
    return true;
  }

  const liveReady = (e: Entry) => { const t = now(); for (const s of e.open) if (s.prio === 0 && !s.busy && s.nextTryAt <= t) return true; return false; };

  function retryLater(e: Entry, s: SigMeta, kind: "transport" | "null") {
    s.lastErr = kind;
    s.tries++;
    if (s.tries >= MAX_TRIES) {
      finish(e, s); s.exhausted = true;
      if (kind === "null") e.missingTx++; else e.transportFailedTx++;
      // Never keep log-decoded swaps whose transaction could not be verified: remove them from the chart.
      dropProvisional(e, s.signature, "expired");
    }
    else s.nextTryAt = now() + retryDelay(s.tries, s.prio);
  }

  async function decodeTransactions(e: Entry, maxPrio: Priority, budget: number, firstCandleOnly = false) {
    for (let i = 0; i < budget; i++) {
      // A slow transaction window must yield when the gap-safe newest scan is due.
      // Live work remains priority 0, but historical rounds cannot monopolize it.
      if (i > 0 && maxPrio > 0 && scanDue(e)) return;
      const s = nextSig(e, maxPrio);
      if (!s) return;
      s.busy = true;
      let tx: any;
      try {
        tx = await deps.rpc<any>("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }], s.prio);
      } catch (err) {
        s.busy = false;
        if (isBackoff(err)) throw err;
        if (err instanceof RpcBusy) return; // shared queue full: try again next round, no try counted
        e.lastTxError = { message: String((err as Error)?.message ?? err), at: now() };
        retryLater(e, s, "transport");
        continue;
      }
      s.busy = false;
      e.lastRpcAt = now();
      // Not yet available on this node (common right after a live hint), or no block time yet: retry, never mark processed.
      if (tx == null || typeof tx.blockTime !== "number") { retryLater(e, s, "null"); continue; }
      acceptTransaction(e, s, tx);
      if (firstCandleOnly && e.verified > 0) return;
    }
  }

  // Both paths run the identical venue/pool/event validator and reconciliation logic.
  function acceptTransaction(e: Entry, s: SigMeta, tx: any) {
    finish(e, s);
    e.scanned++;
    const r = e.pool ? extractPumpSwapSwaps(tx, s.signature, e.pool) : extractSwaps(tx, s.signature, e.curve, e.mint);
    e.rejectedEvents += r.rejectedEvents;
    if (r.reason === "failed_tx") e.failedTx++;
    else if (!r.swaps.length) e.nonSwapTx++;
    // Verified events replace any provisional log-decoded swaps of this transaction.
    const prov = [...e.swaps.values()].filter((w) => w.provisional && w.signature === s.signature);
    if (prov.length) {
      for (const w of prov) e.swaps.delete(w.id);
      const same = prov.length === r.swaps.length && prov.every((w, k) => w.side === r.swaps[k].side && w.baseQty === r.swaps[k].baseQty && w.quoteQty === r.swaps[k].quoteQty);
      if (same) e.live.logConfirmed++; else { e.live.logMismatch++; log("warn", "log-decoded swap differed from verified transaction", { market: e.marketId, sig: s.signature }); }
      e.version++;
      if (!r.swaps.length) deps.onChange?.(e.marketId);
    }
    let added = 0;
    for (const w of r.swaps) {
      if (e.swaps.has(w.id)) continue;
      e.swaps.set(w.id, { ...w, rank: s.rank, txIndex: s.txIndex });
      added++; e.verified++;
    }
    if (added) {
      e.version++; e.lastDataAt = now(); stats.swapsDecoded += added;
      if (s.hintAt != null && !prov.length) {
        e.live.swaps += added; stats.liveSwaps += added;
        e.live.hintToChartMs = now() - s.hintAt;
        e.live.chainToChartMs = now() - r.swaps[0].blockTime * 1000;
        e.live.samples.push(e.live.hintToChartMs);
        if (e.live.samples.length > 50) e.live.samples.shift();
      }
      trimSwaps(e);
      deps.onChange?.(e.marketId);
    }
  }

  async function decodeDenseSlot(e: Entry, lane: "live" | "catchup") {
    // On a busy launch, incoming hints can prevent the historical batch path ever running.
    // Batch a confirmed slot only when enough *live* hints share it, using the same global RPC cap.
    if (now() - denseSlotLastAt < DENSE_SLOT_COOLDOWN_MS || (lane === "catchup" && liveReady(e))) return;
    const eligible = new Map<number, SigMeta[]>();
    const at = now();
    for (const s of e.open) {
      if (s.busy || (lane === "live" ? s.prio !== 0 : s.prio === 0) || s.nextTryAt > at || !Number.isSafeInteger(s.slot) || s.slot <= 0 || e.denseSlotsTried.has(s.slot)) continue;
      const list = eligible.get(s.slot) ?? [];
      if (list.length < DENSE_SLOT_MAX_MATCHES) list.push(s);
      eligible.set(s.slot, list);
    }
    const pair = [...eligible.entries()]
      .filter(([, known]) => known.length >= DENSE_SLOT_MIN)
      .sort(([a], [b]) => b - a)[0];
    if (!pair) return;
    const [slot, known] = pair;
    denseSlotLastAt = at; // global guard, claimed before the await across concurrent viewers
    e.denseSlotsTried.add(slot);
    if (e.denseSlotsTried.size > 100) e.denseSlotsTried.delete(e.denseSlotsTried.values().next().value!);
    for (const s of known) s.busy = true;
    stats.denseSlotReads++;
    try {
      const block = await deps.rpc<any>("getBlock", [slot, { encoding: "json", commitment: "confirmed", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false }], lane === "live" ? 0 : e.verified===0 && known.some(s=>s.prio===1) ? 1 : 2);
      e.lastRpcAt = now();
      if (!Number.isSafeInteger(block?.blockTime) || !Array.isArray(block?.transactions)) return;
      const candidates = new Map(known.map((s) => [s.signature, s]));
      for (const [txIndex, tx] of block.transactions.entries()) {
        const signature = tx?.transaction?.signatures?.[0];
        const s = candidates.get(signature);
        if (!tx?.meta || !Array.isArray(tx.transaction?.message?.accountKeys)) continue;
        if (!s) {
          // The cold market may have already seeded its first verified swap. Reconcile that known
          // transaction's position as well, so a dense slot doesn't revert to listing-rank order.
          const existing = e.sigs.get(signature);
          if (existing?.slot === slot) {
            learnIndex(e, { signature, slot, transactionIndex: txIndex, err: tx.meta.err, blockTime: block.blockTime });
          }
          continue;
        }
        candidates.delete(signature);
        // Don't resolve obviously incomplete rows; leave them for normal per-signature verification.
        if (tx.meta.err == null && (!Array.isArray(tx.meta.innerInstructions) ||
          (tx.transaction.message.addressTableLookups?.length && (!Array.isArray(tx.meta.loadedAddresses?.writable) || !Array.isArray(tx.meta.loadedAddresses?.readonly))))) continue;
        s.txIndex = txIndex;
        acceptTransaction(e, s, { ...tx, slot, blockTime: block.blockTime });
        stats.denseSlotVerified++;
      }
    } catch (err) {
      if (isBackoff(err)) throw err;  // don't route around or mask a provider cooldown
      // An unavailable/skipped block falls back to the original individual transaction work.
    } finally {
      for (const s of known) s.busy = false;
    }
  }

  const historyFullyScanned = (e: Entry) => e.back.state === "done_start" && gapCount(e) === 0 && e.rejectedEvents === 0 && !e.archive?.data?.ranges.length && !e.seedSlots.size;
  const gapCount = (e: Entry) => e.missingTx + e.transportFailedTx + e.droppedTx + e.scanGaps + e.trimmedSwaps;
  const reconnectPending = (e: Entry) => e.reconnectRevision!==e.scannedReconnectRevision;
  const scanDue = (e: Entry) => !!e.scan || reconnectPending(e) || !e.scanDoneAt || now() - e.scanDoneAt >= TTL_MS;
  const viewed = (e: Entry) => now() - e.lastUsed < VIEW_MS;

  async function refreshOnce(e: Entry) {
    stats.refreshes++;
    e.attemptedAt = now();
    try {
      if (e.kind === "amm" && !e.pool) {
        const result = await deps.rpc<{ value: unknown }>("getAccountInfo", [e.curve, { encoding: "base64", commitment: "confirmed" }], 1);
        e.lastRpcAt = now();
        // A temporarily missing account is retryable, not proof of an unsupported venue.
        if (!result?.value) throw new Error("PumpSwap pool account not returned by RPC; retrying verification");
        e.pool = verifyPoolAccount(e.curve, e.mint, result.value);
        // Reconcile the existing bounded websocket as soon as this pool is proven.
        if(viewed(e)) deps.onPoolReady?.();
      }
      // A quiet market still starts with individual live hints. A burst of eligible live work
      // gets a shared-budget batch before more per-signature RPC reads drain the queue.
      await decodeDenseSlot(e, "live");
      await decodeTransactions(e, 0, 10);                 // live hints first
      if (scanDue(e)) await scanSignatures(e);            // newest signatures (gap-safe catch-up)
      // A first visible exact Swap candle must not sit behind an older-priority full-block request.
      // A capped first slice is only for cold PumpSwap markets, uses the same transaction validator,
      // and promptly gives way to the normal recent/backfill scheduler.
      if (e.kind === "amm" && e.verified === 0) await decodeTransactions(e, 1, 2, true);
      await decodeDenseSlot(e, "catchup");
      await decodeTransactions(e, 1, TX_PER_REFRESH);     // live > recent (newest first: first visible candles)
      await decodeTransactions(e, 2, BACKFILL_TX_PER_REFRESH); // then a bounded slice of older backfill
      if (backfillDue(e)) await backfillPage(e);          // progressively list older signatures
      e.failure = null;
      if (!e.scan && !reconnectPending(e) && e.open.size === 0 && historyFullyScanned(e)) e.completedAt = now();
    } catch (err) {
      stats.failures++;
      if (err instanceof PoolInvalid) e.poolError = err.message;
      e.failure = err instanceof RpcLimited
        ? { kind: "rate_limited", message: `Solana RPC rate limited (HTTP ${err.status}); backing off`, at: now() }
        : err instanceof RpcForbidden
          ? { kind: "unavailable", message: "Solana RPC refused access (HTTP 403); backing off", at: now() }
          : { kind: "unavailable", message: `Solana RPC request failed: ${(err as Error)?.message ?? err}`, at: now() };
      log("warn", "history refresh failed", { market: e.marketId, err: String(err) });
    }
  }

  function moreWork(e: Entry) {
    return !!e.scan || reconnectPending(e) || backfillDue(e) || [...e.open].some((s) => !s.busy);
  }
  /** Soonest time a waiting retry becomes due (so follow-up work is scheduled for it, not only for ready work). */
  function nextDue(e: Entry) {
    let t = Infinity;
    for (const s of e.open) if (!s.busy && s.nextTryAt < t) t = s.nextTryAt;
    return t;
  }

  function kick(e: Entry) {
    if (e.poolError) return;
    if (e.inflight) { e.again = true; return; }
    if (deps.coolingDown()) return;
    e.inflight = (async () => {
      let n = 0;
      do { e.again = false; await refreshOnce(e); } while (e.again && !e.failure && !deps.coolingDown() && ++n < MAX_AGAIN);
    })().finally(() => {
      e.inflight = null;
      // Keep working while someone is viewing; polling also drives this, so a missed timer is harmless.
      if (viewed(e) && !e.failure && moreWork(e)) {
        const due = nextDue(e);
        const wait = e.scan || reconnectPending(e) || backfillDue(e) ? CONTINUE_MS : Math.max(250, Math.min(CONTINUE_MS * 4, (Number.isFinite(due) ? due : now()) - now()));
        later(() => { if (!e.inflight && viewed(e)) kick(e); }, wait);
      }
    });
  }

  function wantsWork(e: Entry) {
    if (e.inflight) return false;
    const since = now() - e.attemptedAt;
    if (e.failure) return since >= FAIL_RETRY_MS; // kick() also waits out any global cooldown
    if (moreWork(e)) return since >= CONTINUE_MS;
    return scanDue(e);
  }

  /** A confirmed, non-failed transaction mentioned a viewed curve: fetch and validate it before anything else. */
  function hint(h: { curve: string; signature: string; slot: number; receivedAt: number; logs?: string[] }) {
    const e = byCurve.get(h.curve);
    if (!e || !viewed(e) || e.poolError || (e.kind === "amm" && !e.pool)) return;
    if (completeTraceWithout(h.logs, e.kind === "curve" ? PUMP_PROGRAM : PUMPSWAP_PROGRAM)) { stats.nonVenueHints++; return; }
    stats.liveHints++; e.live.hints++; e.live.lastHintAt = h.receivedAt;
    const known = e.sigs.get(h.signature);
    if ((!known || known.exhausted) && e.open.size >= MAX_PENDING && !evictPending(e)) return;
    if (known?.exhausted && known.done) {
      // A new notification for a transaction we gave up on: verify it again (undo its gap count).
      if (known.lastErr === "null") e.missingTx--; else e.transportFailedTx--;
      Object.assign(known, { done: false, exhausted: false, tries: 0, nextTryAt: 0, prio: 0, hintAt: h.receivedAt });
      e.open.add(known);
    } else if (known) { if (!known.done) { known.prio = 0; known.nextTryAt = 0; known.hintAt ??= h.receivedAt; } }
    else addSig(e, { signature: h.signature, slot: h.slot }, ++e.highRank, 0, h.receivedAt);
    chartFromLogs(e, h);
    kick(e);
  }

  /** Provisional swaps decoded from the notification's own logs (see logEvents.ts); still confirmed by getTransaction.
   * Only after this pool has at least one transaction-verified swap (which also proved the 6/9 vault decimals). */
  function chartFromLogs(e: Entry, h: { signature: string; slot: number; receivedAt: number; logs?: string[] }) {
    if (e.kind !== "amm" || !e.pool || !h.logs || e.verified === 0) return;
    const s = e.sigs.get(h.signature);
    if (!s || s.done || [...e.swaps.values()].some((w) => w.signature === h.signature)) return;
    const got = extractPumpSwapLogSwaps(h.logs, null, h.signature, h.slot, e.pool);
    if (got == null) { e.live.logFallback++; return; }
    if (!got.length) return;
    for (const w of got) e.swaps.set(w.id, { ...w, rank: s.rank, txIndex: null, provisional: true });
    e.version++; e.lastDataAt = now();
    e.live.logSwaps += got.length; e.live.swaps += got.length; stats.liveSwaps += got.length;
    e.live.hintToChartMs = now() - h.receivedAt;
    e.live.chainToChartMs = now() - got[0].blockTime * 1000;
    e.live.samples.push(e.live.hintToChartMs); if (e.live.samples.length > 50) e.live.samples.shift();
    e.live.chainSamples.push(e.live.chainToChartMs); if (e.live.chainSamples.length > 50) e.live.chainSamples.shift();
    trimSwaps(e);
    deps.onChange?.(e.marketId);
  }

  /** Live stream reconnected: events during the outage are caught up by an immediate signature scan. */
  function catchUp(curves: string[]) {
    for (const c of curves) { const e = byCurve.get(c); if (e && viewed(e) && !e.poolError) { e.reconnectRevision++; kick(e); } }
  }

  function viewedCurves() {
    return [...cache.values()].filter((e) => viewed(e) && !e.poolError && (e.kind === "curve" || !!e.pool)).sort((a, b) => b.lastUsed - a.lastUsed).map((e) => e.curve);
  }

  function chartSwaps(e: Entry) {
    if (!e.seedSlots.size) return [...e.swaps.values()];
    return [...e.swaps.values()].filter(w => !e.seedSlots.has(w.slot)).concat([...e.seedSlots.values()].flat());
  }
  function maybeSeed(e: Entry, m: Market) {
    const source=deps.indexedHints, t=now();
    if (!source || seedBusy || deps.coolingDown() || e.poolError || e.verified>0 || e.seedSlots.size ||
      t-e.seedAt<180_000 || t-seedStart<12_000 || (e.kind==="amm" && !e.pool)) return;
    // Native discovery still leads. Only take this path once a chart has been waiting for actual history.
    if (!e.lastRpcAt || e.back.state==="waiting") return;
    seedBusy=e.seedLoading=true; seedStart=e.seedAt=t;
    void (async()=>{
      try {
        const refs=await source(m);
        if(!refs?.length || cache.get(e.marketId)!==e || !viewed(e) || deps.coolingDown() || e.verified>0)return;
        const slots=new Map<number,Set<string>>();
        for(const r of refs.slice(0,12)){
          const sigs=slots.get(r.slot)??new Set<string>();
          sigs.add(r.signature); slots.set(r.slot,sigs);
        }
        for(const [slot,signatures] of [...slots].sort(([a],[b])=>b-a).slice(0,2)){
          if(cache.get(e.marketId)!==e || !viewed(e) || deps.coolingDown() || liveReady(e) || e.verified>0) break;
          const block=await deps.rpc<unknown>("getBlock",[slot,{commitment:"finalized",encoding:"json",transactionDetails:"full",
            maxSupportedTransactionVersion:1,rewards:false}],1);
          if(cache.get(e.marketId)!==e||!viewed(e))break;
          const proven=decodeFinalizedSeedBlock({kind:e.kind,address:e.curve,mint:e.mint,pool:e.pool},slot,block,signatures);
          if(!proven.length)continue;
          const rows=proven.map((w,i)=>({...w,rank:i}));
          e.seedSlots.set(slot,rows);e.version++;e.lastRpcAt=e.lastDataAt=now();
          stats.indexedSeeds++;stats.indexedSeedSwaps+=rows.length;
          deps.onChange?.(e.marketId);
        }
      }catch { /* Free scheduler enforces shared cooldown. The native chart remains unchanged on failure. */ }
      finally{seedBusy=e.seedLoading=false;}
    })();
  }

  function builderFor(e: Entry) {
    if (e.built?.version === e.version) return e.built.builder;
    const b = new CandleBuilder(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    const { live, archived } = mergeForChart(chartSwaps(e), e.pool && e.archive?.data ? e.archive.data : null);
    // Archived ranks sit below every live rank; within a slot finalized transactionIndex decides (slots never straddle).
    const merged: RankedSwap[] = [...archived.map((a, i) => ({ ...a, rank: -1e12 + i })), ...live];
    orderSwaps(merged).forEach((s, i) =>
      b.add({ id: String(i).padStart(10, "0"), ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side }));
    e.built = { version: e.version, builder: b };
    return b;
  }

  function loadArchive(e: Entry) {
    const pool = e.pool!; const src = deps.archive!;
    e.archive = { state: "loading", data: null, error: null, at: now() };
    src.load(pool.address, e.mint).then((raw) => {
      if (e.pool !== pool) return;
      e.archive = { state: "ok", data: validateArchive(pool.address, e.mint, raw), error: null, at: now() };
    }).catch(() => {
      if (e.pool !== pool) return;
      e.archive = { state: "unavailable", data: null, error: "Verified archive unavailable", at: now() };
    }).finally(() => { e.version++; deps.onChange?.(e.marketId); });
  }

  /** Coherent snapshot of cached history; kicks off a deduplicated background refresh when due. */
  function history(m: Market | undefined, id: string, intervalSec: number, opts: { retry?: boolean } = {}) {
    const sup = checkSupport(m, id);
    if (!sup.ok) return { state: sup.state as HistoryState, support: { status: sup.code as SupportStatus, detail: sup.reason }, error: sup.reason, candles: [] as Candle[], swaps: 0, lastSuccessAt: null, lastDataAt: null, completedAt: null, version: 0 };
    if (!m) throw new Error("Supported history requires a market");
    const e = entry(m);
    e.lastUsed = now();
    if (opts.retry && e.failure && !e.inflight) e.attemptedAt = 0;
    const want = wantsWork(e);
    const cooling = deps.coolingDown();
    if (want && !cooling) kick(e);
    const blockedByCooldown = want && cooling;
    if (deps.archive && e.kind === "amm" && e.pool && (!e.archive || (e.archive.state === "unavailable" && now() - e.archive.at > ARCHIVE_RETRY_MS))) loadArchive(e);
    maybeSeed(e,m);
    const chartRows = chartSwaps(e);
    const candles = builderFor(e).candles(intervalSec);
    const used = candles.reduce((n, c) => n + c.buys + c.sells, 0);
    let oldest: number | null = null, newest: number | null = null;
    const arch = e.pool && e.archive?.data ? e.archive.data : null;
    for (const s of [...chartRows, ...(arch?.swaps ?? [])]) { if (oldest == null || s.blockTime < oldest) oldest = s.blockTime; if (newest == null || s.blockTime > newest) newest = s.blockTime; }
    const pend = e.open.size + (e.scan ? e.scan.rows.length : 0);
    const coverage: Coverage = e.seedLoading || !e.scanDoneAt || e.scan || reconnectPending(e) || pend || e.back.state === "in_progress" ? "in_progress" : historyFullyScanned(e) ? "complete" : "incomplete";
    const retryAt = cooling && (blockedByCooldown || e.failure?.kind === "rate_limited") ? (deps.cooldownUntil?.() ?? null) : null;
    let state: HistoryState;
    let error: string | null = e.failure?.message ?? null;
    // A past rate limit whose cooldown has ended isn't the current state: report coverage, keep the time.
    const staleLimit = e.failure?.kind === "rate_limited" && !cooling;
    if (staleLimit) error = null;
    if (e.poolError) { state = "unsupported"; error = e.poolError; }
    else if (e.failure && !staleLimit) state = e.failure.kind;
    else if (blockedByCooldown && coverage !== "complete") { state = "rate_limited"; error = "Solana RPC is cooling down after a rate limit; will retry"; }
    else if (!e.lastRpcAt) state = "loading";
    else if (coverage === "complete") state = used ? "ok" : "empty";
    else if (coverage === "incomplete" && !used && e.transportFailedTx > 0 && e.scanned === 0) { state = "unavailable"; error = e.lastTxError ? `Solana RPC transaction requests failed (${e.lastTxError.message})` : "Solana RPC transaction requests failed"; }
    else state = "partial";
    // Exact pool verification is never relaxed: pending (not yet checked / RPC retry) and failed (account isn't this PumpSwap pool) are reported apart from unsupported venue/quote.
    const support: { status: SupportStatus; detail: string | null } = e.kind !== "amm" ? { status: "supported", detail: null }
      : e.poolError ? { status: "pool_verification_failed", detail: e.poolError }
      : e.pool ? { status: "pool_verified", detail: null }
      : { status: "pool_verification_pending", detail: e.failure ? `Pool verification pending: ${e.failure.message}` : "Pool verification pending: checking the on-chain pool account, mints and vaults" };
    if (e.poolError) error = support.detail;
    const liveState = deps.live?.state(e.curve) ?? "off";
    return {
      marketKind: e.kind, support, poolVerified: e.kind === "amm" ? !!e.pool : undefined,
      source: e.kind === "amm" ? "solana-rpc:pumpswap-buy-sell-event" : "solana-rpc:pump-trade-event",
      state, coverage, refreshing: !!e.inflight, candles, swaps: used, version: e.version, instance,
      archive: !deps.archive || e.kind !== "amm" ? { state: "off" as const } : {
        state: e.archive?.state ?? "waiting_pool", source: deps.archive.name, error: e.archive?.error ?? null,
        // Separately bounded verified ranges; nothing is claimed between them or between them and live coverage.
        ranges: arch?.ranges ?? [], swaps: arch?.swaps.length ?? 0,
        rejectedRanges: arch?.rejectedRanges ?? [], rejectedRows: arch?.rejectedRows ?? 0,
      },
      indexedSeedSwaps: [...e.seedSlots.values()].reduce((n,v)=>n+v.length,0),
      provisionalSwaps: chartRows.filter((w) => w.provisional).length,
      lastRateLimitAt: e.failure?.kind === "rate_limited" ? e.failure.at : null, lastSuccessAt: e.lastRpcAt, lastDataAt: e.lastDataAt, completedAt: coverage === "complete" ? e.completedAt : null, error, failureAt: e.failure?.at ?? null, retryAt,
      scannedTransactions: e.scanned, pendingTransactions: pend,
      missingTransactions: e.missingTx, transportFailedTransactions: e.transportFailedTx, droppedTransactions: e.droppedTx,
      scanGaps: e.scanGaps, trimmedSwaps: e.trimmedSwaps, trimmedBeforeTs: e.trimmedBeforeTs,
      nonSwapTransactions: e.nonSwapTx, failedTransactions: e.failedTx, rejectedEvents: e.rejectedEvents,
      oldestTs: oldest, newestTs: newest,
      curveStatus: sup.curveStatus, windowSignatures: FIRST_WINDOW, ttlSec: TTL_MS / 1000,
      backfill: { state: e.back.state, listedSignatures: e.back.listed, oldestListedTs: e.back.oldestTs, maxSignatures: BACKFILL_MAX_SIGS, maxAgeSec: BACKFILL_MAX_AGE_SEC },
      live: {
        state: liveState, hints: e.live.hints, swaps: e.live.swaps, lastHintAt: e.live.lastHintAt,
        hintToChartMs: e.live.hintToChartMs, chainToChartMs: e.live.chainToChartMs,
        hintToChartMedianMs: e.live.samples.length ? [...e.live.samples].sort((a, b) => a - b)[Math.floor(e.live.samples.length / 2)] : null,
        chainToChartMedianMs: e.live.chainSamples.length ? [...e.live.chainSamples].sort((a, b) => a - b)[Math.floor(e.live.chainSamples.length / 2)] : null,
        logSwaps: e.live.logSwaps, logConfirmed: e.live.logConfirmed, logMismatch: e.live.logMismatch, logFallback: e.live.logFallback, logExpired: e.live.logExpired,
        reconnects: deps.live?.stats.reconnects ?? 0, failedExcluded: deps.live?.stats.failedExcluded ?? 0, error: liveState === "streaming" ? null : deps.live?.stats.lastError ?? null,
      },
    };
  }

  return { history, hint, catchUp, viewedCurves, stats, _inflight: (id: string) => cache.get(id)?.inflight ?? null };
}
