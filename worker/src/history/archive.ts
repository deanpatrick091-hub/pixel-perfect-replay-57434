// Read-only archive of recovered, finalized PumpSwap swaps (chart only).
// Rows come from audited offline evidence imported by an admin (never through a public write path).
// Archived swaps NEVER feed quotes, reserves, reference prices, feed state, paper fills or orders: they are
// consumed only by the history service's chart builder, and only for a market whose exact pool is verified.
import { evidenceHash as sha256Canonical } from "./compactRangeEvidence.ts";

export const ARCHIVE_PARSER = "pumpswap-finalized-v1+boost-offline-v1";
export const MAX_ARCHIVE_RANGES = 50;          // per pool
export const MAX_ARCHIVE_SWAPS = 20_000;       // per pool (~6 MB worst case in memory; free-tier safe)
export const MAX_RANGE_SECONDS = 86_400;
const PAGE = 1_000;

export interface ArchiveRangeRow {
  id: string; chain: string; venue: string; pool: string; mint: string; quote_ccy: string;
  start_ts: number; end_ts: number; complete: boolean; swap_count: number; evidence_sha256: string; parser_revision: string;
}
export interface ArchiveSwapRow {
  range_id: string; pool: string; mint: string; signature: string; instruction_pos: string;
  slot: number; tx_index: number; event_index: number; block_time: number; side: string;
  base_qty: number | string; quote_qty: number | string; price: number | string;
}
export interface ArchiveSource { name: string; load(pool: string, mint: string): Promise<{ ranges: ArchiveRangeRow[]; swaps: ArchiveSwapRow[] }> }

export interface ArchivedSwap {
  id: string; signature: string; eventIndex: number; slot: number; txIndex: number; blockTime: number;
  side: "buy" | "sell"; baseQty: number; quoteQty: number; price: number; trader: string; rangeId: string;
}
export interface ArchiveRange { id: string; startTs: number; endTs: number; swaps: number; evidenceSha256: string }
export interface ValidatedArchive { ranges: ArchiveRange[]; swaps: ArchivedSwap[]; rejectedRanges: { id: string; reason: string }[]; rejectedRows: number }

const num = (v: unknown) => (typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN);
const int = (v: unknown) => { const n = num(v); return Number.isSafeInteger(n) && n >= 0 ? n : null; };
const POS = /^\d+\.\d+$/;

/** Fail-closed validation of rows read from storage. Only complete ranges for this exact pool+mint+SOL survive;
 * a range whose stored rows don't match its declared count is dropped whole (a partial import is never charted). */
export function validateArchive(pool: string, mint: string, raw: { ranges: ArchiveRangeRow[]; swaps: ArchiveSwapRow[] }): ValidatedArchive {
  const rejectedRanges: { id: string; reason: string }[] = [];
  const ok = new Map<string, ArchiveRangeRow>();
  for (const r of raw.ranges.slice(0, MAX_ARCHIVE_RANGES)) {
    const s = int(r.start_ts), e = int(r.end_ts);
    const why = r.chain !== "solana" || r.venue !== "pumpswap" ? "not a Solana PumpSwap range"
      : r.pool !== pool || r.mint !== mint ? "pool/mint mismatch"
      : r.quote_ccy !== "SOL" ? "quote is not SOL"
      : r.complete !== true ? "range not verified complete"
      : s == null || e == null || e < s || e - s >= MAX_RANGE_SECONDS ? "bad time bounds"
      : !/^[0-9a-f]{64}$/.test(r.evidence_sha256 ?? "") ? "missing evidence hash" : null;
    if (why) rejectedRanges.push({ id: r.id, reason: why }); else ok.set(r.id, r);
  }
  const byRange = new Map<string, ArchivedSwap[]>();
  const ids = new Set<string>();
  let rejectedRows = 0;
  for (const w of raw.swaps) {
    const r = ok.get(w.range_id);
    const slot = int(w.slot), txIndex = int(w.tx_index), ev = int(w.event_index), bt = int(w.block_time);
    const base = num(w.base_qty), quote = num(w.quote_qty), price = num(w.price);
    const id = `${w.signature}:${w.instruction_pos}`;
    const good = r && w.pool === pool && w.mint === mint && typeof w.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(w.signature)
      && POS.test(w.instruction_pos ?? "")
      && slot != null && txIndex != null && ev != null && bt != null && bt >= int(r.start_ts)! && bt <= int(r.end_ts)!
      && (w.side === "buy" || w.side === "sell") && base > 0 && quote > 0 && Number.isFinite(price) && price > 0
      && Math.abs(price - quote / base) <= 1e-9 * price && !ids.has(id);
    if (!good) { rejectedRows++; continue; }
    ids.add(id);
    const list = byRange.get(w.range_id) ?? []; byRange.set(w.range_id, list);
    list.push({ id, signature: w.signature, eventIndex: ev!, slot: slot!, txIndex: txIndex!, blockTime: bt!, side: w.side as "buy" | "sell", baseQty: base, quoteQty: quote, price, trader: "", rangeId: w.range_id });
  }
  const ranges: ArchiveRange[] = []; const swaps: ArchivedSwap[] = [];
  for (const [id, r] of ok) {
    const list = byRange.get(id) ?? [];
    if (list.length !== r.swap_count) { rejectedRanges.push({ id, reason: `stored ${list.length} swaps, range declares ${r.swap_count}` }); continue; }
    if (swaps.length + list.length > MAX_ARCHIVE_SWAPS) { rejectedRanges.push({ id, reason: "per-pool archive cap reached" }); continue; }
    ranges.push({ id, startTs: int(r.start_ts)!, endTs: int(r.end_ts)!, swaps: list.length, evidenceSha256: r.evidence_sha256 });
    swaps.push(...list);
  }
  ranges.sort((a, b) => a.startTs - b.startTs);
  return { ranges, swaps, rejectedRanges, rejectedRows };
}

const inRanges = (ranges: ArchiveRange[], t: number) => ranges.some((r) => t >= r.startTs && t <= r.endTs);

/** Chart merge: inside an archived (verified complete) range the archive is authoritative; live/RPC swaps there are
 * dropped (already counted by id or by the complete range), so nothing is counted twice. Outside, live swaps only.
 * Archived swaps keep finalized slot + transaction index + event order; no gap between ranges is filled. */
export function mergeForChart<L extends { id: string; blockTime: number }>(live: L[], archive: ValidatedArchive | null): { live: L[]; archived: ArchivedSwap[] } {
  if (!archive || !archive.ranges.length) return { live, archived: [] };
  const ids = new Set(archive.swaps.map((s) => s.id));
  return { live: live.filter((s) => !ids.has(s.id) && !inRanges(archive.ranges, s.blockTime)), archived: archive.swaps };
}

/** Read-only PostgREST source using the publishable key and the table's public SELECT policy. Bounded pages. */
export function restArchiveSource(baseUrl: string, publishableKey: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): ArchiveSource {
  const get = async <T>(path: string, from: number): Promise<T[]> => {
    const r = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/rest/v1/${path}`, {
      headers: { apikey: publishableKey, Authorization: `Bearer ${publishableKey}`, Range: `${from}-${from + PAGE - 1}`, "Range-Unit": "items" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`archive read failed (${r.status})`);
    return (await r.json()) as T[];
  };
  return {
    name: "lovable-cloud:recovered_pumpswap_swaps",
    async load(pool, mint) {
      const q = `pool=eq.${encodeURIComponent(pool)}&mint=eq.${encodeURIComponent(mint)}`;
      const ranges = await get<ArchiveRangeRow>(`recovered_history_ranges?${q}&select=*&order=start_ts.asc`, 0);
      const swaps: ArchiveSwapRow[] = [];
      for (let from = 0; from < MAX_ARCHIVE_SWAPS + PAGE; from += PAGE) {
        const page = await get<ArchiveSwapRow>(`recovered_pumpswap_swaps?${q}&select=*&order=slot.asc,tx_index.asc,event_index.asc,signature.asc`, from);
        swaps.push(...page);
        if (page.length < PAGE) break;
      }
      return { ranges, swaps };
    },
  };
}

/** Rows for one audited manifest (used by the seed generator and offline/local tests). Verifies the manifest's own hash. */
export function rowsFromManifest(m: any, rangeId: string): { range: ArchiveRangeRow; swaps: ArchiveSwapRow[] } {
  if (sha256Canonical(Object.fromEntries(m.verifiedSwaps.map((s: any) => [s.id, s]))) !== m.hashes?.verifiedSwaps) throw new Error("manifest verifiedSwaps hash mismatch");
  const { hashes, ...content } = m;
  if (sha256Canonical(content) !== hashes.content) throw new Error("manifest content hash mismatch");
  if (m.unresolvedSeconds?.length || m.notScannedIntervals?.length || m.verifiedIntervals?.length !== 1) throw new Error("manifest is not one fully verified interval");
  const iv = m.verifiedIntervals[0];
  const swaps: ArchiveSwapRow[] = m.verifiedSwaps.map((s: any) => {
    const [sig, pos] = String(s.id).split(":");
    if (sig !== s.signature) throw new Error(`id/signature mismatch ${s.id}`);
    return { range_id: rangeId, pool: m.pool, mint: m.mint, signature: s.signature, instruction_pos: pos, slot: s.slot, tx_index: s.txIndex,
      event_index: s.eventIndex, block_time: s.blockTime, side: s.side, base_qty: s.baseQty, quote_qty: s.quoteQty, price: s.price };
  });
  return {
    range: { id: rangeId, chain: "solana", venue: "pumpswap", pool: m.pool, mint: m.mint, quote_ccy: "SOL", start_ts: iv.startTs, end_ts: iv.endTs,
      complete: true, swap_count: swaps.length, evidence_sha256: m.hashes.content, parser_revision: ARCHIVE_PARSER },
    swaps,
  };
}
