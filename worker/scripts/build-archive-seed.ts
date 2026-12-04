// Offline: turn one audited manifest into an idempotent, admin-applied seed SQL (no network, no credentials).
// Usage: npx tsx scripts/build-archive-seed.ts <manifest.json> <range-id> <out.sql>
import { readFileSync, writeFileSync } from "node:fs";
import { rowsFromManifest, validateArchive } from "../src/history/archive.ts";

const [file, rangeId, out] = process.argv.slice(2);
if (!file || !rangeId || !out) { console.error("usage: build-archive-seed <manifest> <range-id> <out.sql>"); process.exit(2); }
const m = JSON.parse(readFileSync(file, "utf8"));
const { range, swaps } = rowsFromManifest(m, rangeId);
const v = validateArchive(range.pool, range.mint, { ranges: [range], swaps });
if (v.rejectedRows || v.rejectedRanges.length || v.swaps.length !== swaps.length) throw new Error(`manifest rows fail archive validation: ${JSON.stringify(v.rejectedRanges)} rows=${v.rejectedRows}`);
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const n = (x: number | string) => { const s = String(x); if (!/^[0-9.eE+-]+$/.test(s)) throw new Error("bad number"); return s; };
const lines = [
  `-- PROPOSED SEED, NOT APPLIED. Idempotent: re-running inserts nothing new. Source ${file} (content sha256 ${range.evidence_sha256}).`,
  `-- ${swaps.length} verified swaps, [${range.start_ts},${range.end_ts}] pool ${range.pool} mint ${range.mint}.`,
  `INSERT INTO public.recovered_history_ranges (id, chain, venue, pool, mint, quote_ccy, start_ts, end_ts, complete, swap_count, evidence_sha256, parser_revision) VALUES (${[range.id, range.chain, range.venue, range.pool, range.mint, range.quote_ccy].map(q).join(", ")}, ${range.start_ts}, ${range.end_ts}, true, ${range.swap_count}, ${q(range.evidence_sha256)}, ${q(range.parser_revision)}) ON CONFLICT (id) DO NOTHING;`,
];
for (let i = 0; i < swaps.length; i += 500) {
  lines.push("INSERT INTO public.recovered_pumpswap_swaps (pool, signature, instruction_pos, range_id, mint, slot, tx_index, event_index, block_time, side, base_qty, quote_qty, price) VALUES");
  lines.push(swaps.slice(i, i + 500).map((s) => `(${q(s.pool)}, ${q(s.signature)}, ${q(s.instruction_pos)}, ${q(s.range_id)}, ${q(s.mint)}, ${s.slot}, ${s.tx_index}, ${s.event_index}, ${s.block_time}, ${q(s.side)}, ${n(s.base_qty)}, ${n(s.quote_qty)}, ${n(s.price)})`).join(",\n") + "\nON CONFLICT (pool, signature, instruction_pos) DO NOTHING;");
}
writeFileSync(out, lines.join("\n") + "\n");
console.log(JSON.stringify({ out, swaps: swaps.length, range: [range.start_ts, range.end_ts] }));
