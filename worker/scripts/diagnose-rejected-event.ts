// Read-only diagnostic for one rejected PumpSwap event. Mirrors the unchanged checks in
// src/history/pumpSwapEvents.ts step by step to name which one fails; never accepts anything.
// Run from worker/: node --import tsx scripts/diagnose-rejected-event.ts <slot> <txIndex>
import bs58 from "bs58";
import { createRpc } from "../src/history/rpc.ts";
import { verifyPoolAccount, extractPumpSwapSwaps, PUMPSWAP_PROGRAM, WSOL, SWAP_AUTHORITY } from "../src/history/pumpSwapEvents.ts";
const POOL = "3knRoa81oD2XNwms3RkbEVkF8RQp4LTESmMo11kC2jyT", MINT = "8ynqhTVtdsa88LpPTiXejth8NsZRqYuciyCh8MW1pump";
const [slot, txIndex] = process.argv.slice(2).map(Number);
const c = createRpc({ url: "https://api.mainnet-beta.solana.com", maxRps: 0.5, maxConcurrent: 1, maxQueue: 4, transportRetries: 0 });
const acct = await c.rpc<any>("getAccountInfo", [POOL, { encoding: "base64", commitment: "finalized" }], 2);
const pool = verifyPoolAccount(POOL, MINT, acct?.value);
const blk = await c.rpc<any>("getBlock", [slot, { encoding: "json", commitment: "finalized", transactionDetails: "signatures", maxSupportedTransactionVersion: 0, rewards: false }], 2);
const signature = blk.signatures[txIndex];
const tx = await c.rpc<any>("getTransaction", [signature, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 }], 2);
const res = extractPumpSwapSwaps(tx, signature, pool);
const msg = tx.transaction.message;
const keys: string[] = [...msg.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
const EMIT = "e445a52e51cb9a1d";
const events: any[] = [];
for (const g of tx.meta.innerInstructions ?? []) g.instructions.forEach((ix: any, i: number) => {
  if (keys[ix.programIdIndex] !== PUMPSWAP_PROGRAM) return;
  let b: Buffer; try { b = Buffer.from(bs58.decode(ix.data)); } catch { return; }
  if (b.subarray(0, 8).toString("hex") !== EMIT) return;
  const pk = (o: number) => b.length >= o + 32 ? bs58.encode(b.subarray(o, o + 32)) : null;
  let parent: any = ix.stackHeight === 2 ? msg.instructions[g.index] : null;
  if (ix.stackHeight > 2) for (let j = i - 1; j >= 0; j--) { const l = g.instructions[j]; if (l.stackHeight < ix.stackHeight) { if (l.stackHeight === ix.stackHeight - 1) parent = l; break; } }
  const acc = (parent?.accounts ?? []).map((a: number) => keys[a]);
  const checks = {
    length: b.length, lengthOk: b.length >= 402, stackHeight: ix.stackHeight,
    eventDiscriminator: b.subarray(8, 16).toString("hex"), eventPool: pk(128), eventPoolMatches: pk(128) === pool.address,
    parentProgram: parent ? keys[parent.programIdIndex] : null, parentIxTag: parent ? Buffer.from(bs58.decode(parent.data)).subarray(0, 8).toString("hex") : null,
    eventAccounts: (ix.accounts ?? []).map((a: number) => keys[a]), eventAuthorityOk: (ix.accounts ?? []).length === 1 && keys[ix.accounts[0]] === SWAP_AUTHORITY,
    parentAccounts: { a0: acc[0], a3: acc[3], a4: acc[4], a7: acc[7], a8: acc[8], a15: acc[15], a16: acc[16] },
    poolMintsVaultsOk: acc[0] === pool.address && acc[3] === pool.mint && acc[4] === WSOL && acc[7] === pool.baseVault && acc[8] === pool.quoteVault && acc[15] === SWAP_AUTHORITY && acc[16] === PUMPSWAP_PROGRAM,
    baseRaw: b.length >= 32 ? b.readBigUInt64LE(24).toString() : null, quoteRaw: b.length >= 80 ? b.readBigUInt64LE(72).toString() : null,
  };
  events.push({ id: `${g.index}.${i}`, checks });
});
console.log(JSON.stringify({ signature, slot: tx.slot, blockTime: tx.blockTime, txIndex, err: tx.meta.err, pool, parser: { swaps: res.swaps.map((s) => s.id), rejectedEvents: res.rejectedEvents, reason: res.reason }, logs: tx.meta.logMessages, events }, (_k, v) => typeof v === "bigint" ? v.toString() : v, 1));
