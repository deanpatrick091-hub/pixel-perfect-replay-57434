// Convert a bounded full work checkpoint into compact durable public evidence.
// --checkpoint work.json --out evidence.json [--start-time TS --end-time TS]
import { readFile, writeFile } from "node:fs/promises";
import { compactRangeEvidence } from "../src/history/compactRangeEvidence.ts";
import type { RangeCheckpoint } from "../src/history/rangeBackfill.ts";
const a = process.argv.slice(2);
const arg = (k: string) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; };
const file = arg("checkpoint"), out = arg("out");
if (!file || !out) throw new Error("--checkpoint and --out required");
const cp = JSON.parse(await readFile(file, "utf8")) as RangeCheckpoint;
const start = Number(arg("start-time")), end = Number(arg("end-time"));
const boundaryTimes = Number.isSafeInteger(start) && Number.isSafeInteger(end) ? { start, end } : undefined;
const evidence = compactRangeEvidence(cp, boundaryTimes);
await writeFile(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ out, complete: evidence.complete, swaps: evidence.totals.swaps, seconds: evidence.seconds.length, bytes: Buffer.byteLength(JSON.stringify(evidence)), hashes: evidence.hashes }, null, 2));
