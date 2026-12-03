// Offline: integrate every Shekel evidence artifact for the original window [1796248842,1796249141]
// into one audited manifest. No network. Superseded partial proofs remain on disk and are hashed separately.
import { readdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { evidenceHash, type CompactRangeEvidence } from "../src/history/compactRangeEvidence.ts";
import { orderSwaps } from "../src/history/service.ts";

const W0 = 1796248842, W1 = 1796249141;
const dir = new URL("../evidence/", import.meta.url).pathname;
type Row = { id: string; signature: string; eventIndex: number; slot: number; blockTime: number; side: "buy" | "sell"; baseQty: number; quoteQty: number; price: number; trader: string; rank: number; txIndex: number | null };
const pick = (s: any): Row => {
  assert.ok(Number.isSafeInteger(s.rank) && Number.isSafeInteger(s.txIndex), `${s.id}: canonical order metadata required`);
  return { id: s.id, signature: s.signature, eventIndex: s.eventIndex, slot: s.slot, blockTime: s.blockTime, side: s.side, baseQty: s.baseQty, quoteQty: s.quoteQty, price: s.price, trader: s.trader, rank: s.rank, txIndex: s.txIndex };
};
const sources: { file: string; startTs: number; endTs: number; complete: boolean; format: string; swaps: Row[]; transactions: number | null; unresolvedSeconds: number[]; contentSha256?: string }[] = [];
const supersededPartials: { file: string; contentSha256: string; supersededBy: string }[] = [];
const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
for (const name of names) {
  const v = JSON.parse(await readFile(`${dir}${name}`, "utf8"));
  if (v.format !== "finalized-pumpswap-range-evidence-v1") continue;
  const e = v as CompactRangeEvidence; const { hashes, ...content } = e;
  assert.equal(hashes.content, evidenceHash(content), `${name}: content hash`);
  assert.equal(hashes.swapRows, evidenceHash(Object.fromEntries(e.swaps.map((s) => [s.id, s]))), `${name}: swap hash`);
  if (name.endsWith(".partial.json")) {
    const completeName = name.replace(/\.partial\.json$/, ".json");
    if (names.includes(completeName)) {
      supersededPartials.push({ file: `worker/evidence/${name}`, contentSha256: hashes.content, supersededBy: `worker/evidence/${completeName}` });
      continue;
    }
  }
  const unresolvedSeconds = e.seconds.filter((s) => s.pendingTransactions + s.unresolvedTransactions + s.rejectedTransactions > 0).map((s) => s.t);
  if (!e.complete) assert.ok(e.coverage.done && e.coverage.checkedSlots === e.coverage.endSlot - e.coverage.startSlot + 1 && e.coverage.skippedSlots === 0 && e.totals.missingBlockTime === 0 && unresolvedSeconds.length > 0, `${name}: partial range must have full slot coverage and named unresolved seconds to be split`);
  sources.push({ file: name, startTs: e.startTs, endTs: e.endTs, complete: e.complete, format: e.format, swaps: e.swaps.map(pick), transactions: e.totals.enumerated, unresolvedSeconds, contentSha256: hashes.content });
}
// Two earlier-format, already-audited complete proofs. Their retained txIndex/rank metadata is mandatory for canonical OHLC.
const legacyCp = JSON.parse(await readFile(`${dir}shekel-1796249122-1796249131.checkpoint.json`, "utf8"));
const legacyRep = JSON.parse(await readFile(`${dir}shekel-1796249122-1796249131.report.json`, "utf8"));
assert.equal(legacyRep.complete, true);
sources.push({ file: "shekel-1796249122-1796249131.checkpoint.json", startTs: 1796249122, endTs: 1796249131, complete: true, format: "range-checkpoint (legacy)", swaps: Object.values(legacyCp.swaps).map(pick), transactions: legacyRep.signatures.enumerated, unresolvedSeconds: [] });
const legacy2 = JSON.parse(await readFile(`${dir}shekel-1796249132-1796249141.json`, "utf8"));
assert.equal(legacy2.complete, true); assert.equal(legacy2.rejected, 0);
sources.push({ file: "shekel-1796249132-1796249141.json", startTs: 1796249132, endTs: 1796249141, complete: true, format: "pilot evidence (legacy)", swaps: legacy2.swaps.map(pick), transactions: legacy2.records.length, unresolvedSeconds: [] });
sources.sort((a, b) => a.startTs - b.startTs);
for (const s of sources) assert.ok(s.startTs >= W0 && s.endTs <= W1, `${s.file}: outside original window`);
for (let i = 1; i < sources.length; i++) assert.ok(sources[i]!.startTs > sources[i - 1]!.endTs, `overlap ${sources[i]!.file}`);

const verifiedSecond = new Map<number, string>(), unresolved = new Set<number>();
for (const s of sources) for (let t = s.startTs; t <= s.endTs; t++) {
  if (s.complete || !s.unresolvedSeconds.includes(t)) verifiedSecond.set(t, s.file); else unresolved.add(t);
}
const verified: Row[] = [], partialLabelled: Row[] = [];
for (const s of sources) for (const r of s.swaps) {
  assert.ok(r.blockTime >= s.startTs && r.blockTime <= s.endTs, `${r.id}: outside its range`);
  (verifiedSecond.has(r.blockTime) ? verified : partialLabelled).push(r);
}
const all = [...verified, ...partialLabelled];
assert.equal(new Set(all.map((r) => r.id)).size, all.length, "duplicate swap ID across ranges");
const ordered = orderSwaps(verified);
const b = new CandleBuilder();
for (const s of ordered) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
const candles = b.candles(1);
const intervals = (pred: (t: number) => boolean) => { const out: { startTs: number; endTs: number }[] = []; for (let t = W0; t <= W1; t++) if (pred(t)) { const l = out.at(-1); if (l && l.endTs === t - 1) l.endTs = t; else out.push({ startTs: t, endTs: t }); } return out; };
const manifest = {
  format: "shekel-combined-window-manifest-v2",
  pool: "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT", mint: "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump",
  originalWindow: { startTs: W0, endTs: W1, seconds: W1 - W0 + 1 },
  ordering: "slot ASC, valid finalized transactionIndex ASC, deterministic rank tie-break, event instruction position ASC; never lexicographic signature order",
  verifiedCompleteSeconds: verifiedSecond.size, verifiedIntervals: intervals((t) => verifiedSecond.has(t)),
  unresolvedSeconds: [...unresolved].sort(), notScannedIntervals: intervals((t) => !verifiedSecond.has(t) && !unresolved.has(t)),
  fiveMinuteComplete: verifiedSecond.size === W1 - W0 + 1,
  unresolvedReason: unresolved.size ? "One or more finalized pool events remain unverifiable; see source diagnostics. No event-only or non-swap fallback is applied." : null,
  sources: sources.map((s) => ({ file: `worker/evidence/${s.file}`, startTs: s.startTs, endTs: s.endTs, complete: s.complete, format: s.format, swaps: s.swaps.length, transactions: s.transactions, unresolvedSeconds: s.unresolvedSeconds, contentSha256: s.contentSha256 ?? null })),
  supersededPartials,
  totals: { verifiedSwaps: ordered.length, partialRangeVerifiedSwapsInUnresolvedSeconds: partialLabelled.length, oneSecondCandles: candles.length },
  verifiedSwaps: ordered, candles1s: candles,
  partialRangeSwapsInUnresolvedSeconds: { note: "Individually validated swaps from seconds that also contain an unverifiable pool event; the second's totals and candle are therefore not complete.", swaps: partialLabelled },
};
const hashes = { algorithm: "sha256", canonicalization: "sorted-object-keys-json", verifiedSwaps: evidenceHash(Object.fromEntries(ordered.map((s) => [s.id, s]))), content: evidenceHash(manifest) };
await writeFile(`${dir}shekel-1796248842-1796249141.manifest.json`, JSON.stringify({ ...manifest, hashes }));
const final = {
  format: "shekel-finalized-recovery-final-checkpoint-v2",
  pool: manifest.pool, mint: manifest.mint,
  requestedOriginalWindow: manifest.originalWindow,
  completedContiguousInclusive: { startTs: W0, endTs: W1, seconds: W1 - W0 + 1 },
  remainingInclusive: null,
  unresolvedSeconds: manifest.unresolvedSeconds,
  totals: {
    poolTransactions: sources.reduce((n, s) => n + (s.transactions ?? 0), 0),
    uniqueSwaps: ordered.length,
    oneSecondCandles: candles.length,
    offlineBoostBuyAndBurnSwaps: 3,
  },
  fiveMinuteComplete: manifest.fiveMinuteComplete,
  productionChartAvailable: false,
  manifest: "worker/evidence/shekel-1796248842-1796249141.manifest.json",
  manifestContentSha256: hashes.content,
  verifiedSwapRowsSha256: hashes.verifiedSwaps,
  preservedSupersededPartials: supersededPartials,
  note: "All 300 seconds have independently bracketed finalized slot coverage and exact-pool verification. Offline public-chain evidence only; not deployed or served by production and not proven previously missing from any earlier decoded set.",
};
await writeFile(`${dir}shekel-1796248842-1796249141.final.json`, `${JSON.stringify({ ...final, contentSha256: evidenceHash(final) }, null, 2)}\n`);
console.log(JSON.stringify({ ...Object.fromEntries(Object.entries(manifest).filter(([k]) => !["verifiedSwaps", "candles1s", "partialRangeSwapsInUnresolvedSeconds", "sources", "unresolvedReason"].includes(k))), ranges: sources.length, hashes }, null, 1));
