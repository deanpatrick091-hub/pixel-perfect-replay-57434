// Offline: integrate every Shekel evidence artifact for the original window [1796248842,1796249141]
// into one audited manifest. No network. Partial-range swaps are listed separately and never counted
// as complete coverage; unresolved seconds are named exactly.
import { readdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { evidenceHash, type CompactRangeEvidence } from "../src/history/compactRangeEvidence.ts";

const W0 = 1796248842, W1 = 1796249141;
const dir = new URL("../evidence/", import.meta.url).pathname;
type Row = { id: string; signature: string; eventIndex: number; slot: number; blockTime: number; side: "buy" | "sell"; baseQty: number; quoteQty: number; price: number; trader: string };
const pick = (s: any): Row => ({ id: s.id, signature: s.signature, eventIndex: s.eventIndex, slot: s.slot, blockTime: s.blockTime, side: s.side, baseQty: s.baseQty, quoteQty: s.quoteQty, price: s.price, trader: s.trader });
const sources: { file: string; startTs: number; endTs: number; complete: boolean; format: string; swaps: Row[]; transactions: number | null; unresolvedSeconds: number[]; contentSha256?: string }[] = [];
for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json")).sort()) {
  const v = JSON.parse(await readFile(`${dir}${name}`, "utf8"));
  if (v.format !== "finalized-pumpswap-range-evidence-v1") continue;
  const e = v as CompactRangeEvidence; const { hashes, ...content } = e;
  assert.equal(hashes.content, evidenceHash(content), `${name}: content hash`);
  assert.equal(hashes.swapRows, evidenceHash(Object.fromEntries(e.swaps.map((s) => [s.id, s]))), `${name}: swap hash`);
  const unresolvedSeconds = e.seconds.filter((s) => s.pendingTransactions + s.unresolvedTransactions + s.rejectedTransactions > 0).map((s) => s.t);
  if (!e.complete) assert.ok(e.coverage.done && e.coverage.checkedSlots === e.coverage.endSlot - e.coverage.startSlot + 1 && e.coverage.skippedSlots === 0 && e.totals.missingBlockTime === 0 && unresolvedSeconds.length > 0, `${name}: partial range must have full slot coverage and named unresolved seconds to be split`);
  sources.push({ file: name, startTs: e.startTs, endTs: e.endTs, complete: e.complete, format: e.format, swaps: e.swaps.map(pick), transactions: e.totals.enumerated, unresolvedSeconds, contentSha256: hashes.content });
}
// Two earlier-format, already-audited complete proofs.
const legacyCp = JSON.parse(await readFile(`${dir}shekel-1796249122-1796249131.checkpoint.json`, "utf8"));
const legacyRep = JSON.parse(await readFile(`${dir}shekel-1796249122-1796249131.report.json`, "utf8"));
assert.equal(legacyRep.complete, true);
sources.push({ file: "shekel-1796249122-1796249131.checkpoint.json", startTs: 1796249122, endTs: 1796249131, complete: true, format: "range-checkpoint (legacy)", swaps: Object.values(legacyCp.swaps).map(pick), transactions: legacyRep.signatures.enumerated, unresolvedSeconds: [] });
const legacy2 = JSON.parse(await readFile(`${dir}shekel-1796249132-1796249141.json`, "utf8"));
assert.equal(legacy2.complete, true); assert.equal(legacy2.rejected, 0);
sources.push({ file: "shekel-1796249132-1796249141.json", startTs: 1796249132, endTs: 1796249141, complete: true, format: "pilot evidence (legacy)", swaps: legacy2.swaps.map(pick), transactions: null, unresolvedSeconds: [] });
sources.sort((a, b) => a.startTs - b.startTs);
for (const s of sources) assert.ok(s.startTs >= W0 && s.endTs <= W1, `${s.file}: outside original window`);
for (let i = 1; i < sources.length; i++) assert.ok(sources[i]!.startTs > sources[i - 1]!.endTs, `overlap ${sources[i]!.file}`);

// Per-second classification.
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
verified.sort((a, b) => a.slot - b.slot || a.id.localeCompare(b.id));
const b = new CandleBuilder();
for (const s of verified) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
const candles = b.candles(1);
const intervals = (pred: (t: number) => boolean) => { const out: { startTs: number; endTs: number }[] = []; for (let t = W0; t <= W1; t++) if (pred(t)) { const l = out.at(-1); if (l && l.endTs === t - 1) l.endTs = t; else out.push({ startTs: t, endTs: t }); } return out; };
const manifest = {
  format: "shekel-combined-window-manifest-v1",
  pool: "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT", mint: "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump",
  originalWindow: { startTs: W0, endTs: W1, seconds: W1 - W0 + 1 },
  verifiedCompleteSeconds: verifiedSecond.size, verifiedIntervals: intervals((t) => verifiedSecond.has(t)),
  unresolvedSeconds: [...unresolved].sort(), notScannedIntervals: intervals((t) => !verifiedSecond.has(t) && !unresolved.has(t)),
  fiveMinuteComplete: verifiedSecond.size === W1 - W0 + 1,
  unresolvedReason: unresolved.size ? "Each unresolved second contains one finalized transaction emitting a PumpSwap BuyEvent naming this exact pool under parent instruction BoostBuyAndBurn (tag 694406af000723a2), not a recognised buy/sell instruction, with a different account layout at the vault positions. They are real pool trades, so they cannot be classified non-swap, and the unchanged parser cannot verify them: 2rzr4GXM5pk7Ecq2MSSATpNCdcinatqU3YN7E5yDipyeZVPu8hPSVHrGZfMQwLNSvVVKRckJjbTYfgizMgNJF3CY (slot 476728640, t 1796248872, idx 191); 45XuJg2SQRNjyVriYj6Vsi4ViRfevfsYDM2LthSsx9pE2LeqQnpJB5ck4QNCgqgCyjiSHWGS4xnzjAPiVchM16dt (slot 476728588, t 1796248861, idx 391); 2Vqios1P4LVQV4qXNi4Ru7febjbCgwBEWnavZXsYbg7FAyqHEPXXsH1YMbaQ1wDhoVmBJcibPScosdBwNseSsjfC (slot 476728534, t 1796248850, idx 541). See shekel-rejected-*.diagnostic.json." : null,
  sources: sources.map((s) => ({ file: `worker/evidence/${s.file}`, startTs: s.startTs, endTs: s.endTs, complete: s.complete, format: s.format, swaps: s.swaps.length, transactions: s.transactions, unresolvedSeconds: s.unresolvedSeconds, contentSha256: s.contentSha256 ?? null })),
  totals: { verifiedSwaps: verified.length, partialRangeVerifiedSwapsInUnresolvedSeconds: partialLabelled.length, oneSecondCandles: candles.length },
  verifiedSwaps: verified, candles1s: candles,
  partialRangeSwapsInUnresolvedSeconds: { note: "Individually validated swaps from seconds that also contain an unverifiable pool event; the second's totals and candle are therefore not complete.", swaps: partialLabelled },
};
const hashes = { algorithm: "sha256", canonicalization: "sorted-object-keys-json", verifiedSwaps: evidenceHash(Object.fromEntries(verified.map((s) => [s.id, s]))), content: evidenceHash(manifest) };
await writeFile(`${dir}shekel-1796248842-1796249141.manifest.json`, JSON.stringify({ ...manifest, hashes }));
console.log(JSON.stringify({ ...Object.fromEntries(Object.entries(manifest).filter(([k]) => !["verifiedSwaps", "candles1s", "partialRangeSwapsInUnresolvedSeconds", "sources", "unresolvedReason"].includes(k))), ranges: sources.length, hashes }, null, 1));
