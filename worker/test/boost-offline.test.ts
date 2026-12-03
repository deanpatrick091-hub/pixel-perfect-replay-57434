import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import bs58 from "bs58";
import { extractOfflineBoostBuyAndBurn } from "../src/history/offlineBoostBuyAndBurn.ts";
import { extractPumpSwapSwaps, verifyPoolAccount, SWAP_AUTHORITY } from "../src/history/pumpSwapEvents.ts";
import { orderSwaps } from "../src/history/service.ts";
import { CandleBuilder } from "../../src/lib/market/candles.ts";
import { evidenceHash } from "../src/history/compactRangeEvidence.ts";

const evidence = new URL("../evidence/", import.meta.url);
const pilot = JSON.parse(await readFile(new URL("shekel-1796249132-1796249141.json", evidence), "utf8"));
const pool = verifyPoolAccount(pilot.pool, pilot.mint, pilot.account);
const signature = "2Vqios1P4LVQV4qXNi4Ru7febjbCgwBEWnavZXsYbg7FAyqHEPXXsH1YMbaQ1wDhoVmBJcibPScosdBwNseSsjfC";
const fixture = JSON.parse(await readFile(new URL(`boost-buy-and-burn/${signature}.json`, evidence), "utf8"));
const clone = () => structuredClone(fixture);
const parent = (tx: any) => tx.transaction.message.instructions[2];
const inner = (tx: any) => tx.meta.innerInstructions[0].instructions;
const boost = (tx: any) => inner(tx).find((ix: any) => Buffer.from(bs58.decode(ix.data)).subarray(8, 16).toString("hex") === "3f451c16305cc2b9");
const buy = (tx: any) => inner(tx).find((ix: any) => Buffer.from(bs58.decode(ix.data)).subarray(8, 16).toString("hex") === "67f4521f2cf57777");
const rejected = (tx: any) => { const r = extractOfflineBoostBuyAndBurn(tx, signature, pool, 541); assert.equal(r.swaps.length, 0); assert.ok(r.rejectedEvents > 0); };

test("official boost layout and three finalized real fixtures verify exact executed amounts offline only", async () => {
  const official = JSON.parse(await readFile(new URL("boost-buy-and-burn/official-layout.json", evidence), "utf8"));
  assert.deepEqual(official.instruction.discriminator, [105, 68, 6, 175, 0, 7, 35, 162]);
  assert.deepEqual(official.instruction.accounts.map((a: any) => a.name), ["pool", "authority", "global_config", "base_mint", "quote_mint", "pool_base_token_account", "pool_quote_token_account", "boost_vault_authority", "boost_vault", "base_token_program", "quote_token_program", "event_authority", "program"]);
  assert.deepEqual(official.event.discriminator, [63, 69, 28, 22, 48, 92, 194, 185]);
  const cases = [
    { short: "2Vqios1P", sig: signature, slot: 476728534, time: 1796248850, base: 715009.859874, quote: 0.654997872, remaining: "1187989952" },
    { short: "45XuJg2S", sig: "45XuJg2SQRNjyVriYj6Vsi4ViRfevfsYDM2LthSsx9pE2LeqQnpJB5ck4QNCgqgCyjiSHWGS4xnzjAPiVchM16dt", slot: 476728588, time: 1796248861, base: 457820.162547, quote: 0.462484488, remaining: "725505464" },
    { short: "2rzr4GXM", sig: "2rzr4GXM5pk7Ecq2MSSATpNCdcinatqU3YN7E5yDipyeZVPu8hPSVHrGZfMQwLNSvVVKRckJjbTYfgizMgNJF3CY", slot: 476728640, time: 1796248872, base: 629148.605532, quote: 0.725505464, remaining: "0" },
  ];
  for (const c of cases) {
    const tx = JSON.parse(await readFile(new URL(`boost-buy-and-burn/${c.sig}.json`, evidence), "utf8"));
    assert.equal(extractPumpSwapSwaps(tx, c.sig, pool).rejectedEvents, 1, "live parser remains unchanged");
    const r = extractOfflineBoostBuyAndBurn(tx, c.sig, pool);
    assert.equal(r.rejectedEvents, 0); assert.equal(r.swaps.length, 1);
    const s = r.swaps[0]!;
    assert.deepEqual([s.id, s.slot, s.blockTime, s.side, s.baseQty, s.quoteQty], [`${c.sig}:2.3`, c.slot, c.time, "buy", c.base, c.quote]);
    assert.equal(s.price, c.quote / c.base); assert.equal(r.boosts[0]!.boostVaultRemaining, c.remaining);
  }
});

test("boost verifier rejects wrong exact pool, mint, vault, PDA and signer identities", () => {
  assert.equal(extractOfflineBoostBuyAndBurn(fixture, signature, { ...pool, address: "7U4ZZWZtZgUiMkwmatNh2mLrGVfh8QgJrCtqjHKcKvj4" }).swaps.length, 0);
  for (const accountIndex of [0, 2, 3, 4, 5, 6, 7, 8, 11, 12]) {
    const tx = clone(); tx.transaction.message.accountKeys[parent(tx).accounts[accountIndex]] = "11111111111111111111111111111111";
    const r = extractOfflineBoostBuyAndBurn(tx, signature, pool, 541); assert.equal(r.swaps.length, 0, `account ${accountIndex}`);
  }
  const signer = clone(); signer.transaction.message.header.numRequiredSignatures = 0; rejected(signer);
  const writable = clone(); writable.transaction.message.header.numReadonlySignedAccounts = 1; rejected(writable);
});

test("boost verifier rejects wrong instruction/event discriminators and missing or malformed CPI metadata", () => {
  const wrongIx = clone(); parent(wrongIx).data = bs58.encode(Buffer.alloc(24)); rejected(wrongIx);
  const wrongEvent = clone(); { const ix = boost(wrongEvent); const b = Buffer.from(bs58.decode(ix.data)); b[8] ^= 1; ix.data = bs58.encode(b); }
  assert.equal(extractOfflineBoostBuyAndBurn(wrongEvent, signature, pool).swaps.length, 0);
  const missingBoost = clone(); missingBoost.meta.innerInstructions[0].instructions = inner(missingBoost).filter((ix: any) => ix !== boost(missingBoost));
  assert.equal(extractOfflineBoostBuyAndBurn(missingBoost, signature, pool).swaps.length, 0);
  const missingBuy = clone(); missingBuy.meta.innerInstructions[0].instructions = inner(missingBuy).filter((ix: any) => ix !== buy(missingBuy)); rejected(missingBuy);
  const missingBurn = clone(); missingBurn.meta.innerInstructions[0].instructions = inner(missingBurn).filter((_: any, i: number) => i !== 1); rejected(missingBurn);
  const missingTransfer = clone(); missingTransfer.meta.innerInstructions[0].instructions = inner(missingTransfer).filter((_: any, i: number) => i !== 0); rejected(missingTransfer);
  const wrongAuthority = clone(); boost(wrongAuthority).accounts = [0]; rejected(wrongAuthority);
  const wrongStack = clone(); boost(wrongStack).stackHeight = 1; rejected(wrongStack);
  const short = clone(); { const ix = boost(short); const b = Buffer.from(bs58.decode(ix.data)); ix.data = bs58.encode(b.subarray(0, 100)); } rejected(short);
  const wrongBuyAuthority = clone(); buy(wrongBuyAuthority).accounts = [0]; rejected(wrongBuyAuthority);
  assert.notEqual(boost(fixture).accounts[0], 0); assert.equal(fixture.transaction.message.accountKeys[boost(fixture).accounts[0]], SWAP_AUTHORITY);
});

test("boost verifier rejects mismatched arguments, paired events, token CPIs, balances and amounts", () => {
  const mutateU64 = (ix: any, offset: number, delta = 1n) => { const b = Buffer.from(bs58.decode(ix.data)); b.writeBigUInt64LE(b.readBigUInt64LE(offset) + delta, offset); ix.data = bs58.encode(b); };
  for (const [which, offset] of [["parent", 8], ["parent", 16], ["boost", 152], ["boost", 160], ["boost", 168], ["boost", 192], ["boost", 200], ["boost", 208], ["buy", 24], ["buy", 72]] as const) {
    const tx = clone(); mutateU64(which === "parent" ? parent(tx) : which === "boost" ? boost(tx) : buy(tx), offset, which === "parent" && offset === 16 ? 10_000_000_000_000n : 1n); rejected(tx);
  }
  const timestamp = clone(); { const ix = boost(timestamp); const b = Buffer.from(bs58.decode(ix.data)); b.writeBigInt64LE(b.readBigInt64LE(16) - 1n, 16); ix.data = bs58.encode(b); } rejected(timestamp);
  for (const [phase, row, field, value] of [
    ["preTokenBalances", 0, "amount", "1"], ["postTokenBalances", 0, "amount", "1"],
    ["preTokenBalances", 1, "amount", "1"], ["postTokenBalances", 1, "amount", "1"], ["preTokenBalances", 2, "amount", "1"],
  ] as const) { const tx = clone(); tx.meta[phase][row].uiTokenAmount[field] = value; rejected(tx); }
  const decimals = clone(); decimals.meta.preTokenBalances[0].uiTokenAmount.decimals = 9; rejected(decimals);
  const mint = clone(); mint.meta.preTokenBalances[0].mint = pool.quoteVault; rejected(mint);
  const burn = clone(); mutateU64(inner(burn)[1], 1); rejected(burn);
  const transfer = clone(); mutateU64(inner(transfer)[0], 1); rejected(transfer);
  const duplicate = clone(); duplicate.meta.innerInstructions[0].instructions.push(boost(duplicate)); rejected(duplicate);
});

test("combined manifest uses slot, transaction index and instruction position rather than signature text", async () => {
  const rows = [
    { id: "zz:1.1", signature: "zz", slot: 10, rank: 0, txIndex: 2, eventIndex: 1 },
    { id: "aa:1.1", signature: "aa", slot: 10, rank: -1, txIndex: 9, eventIndex: 1 },
  ];
  assert.deepEqual(orderSwaps(rows).map((r) => r.id), ["zz:1.1", "aa:1.1"]);
  const manifest = JSON.parse(await readFile(new URL("shekel-1796248842-1796249141.manifest.json", evidence), "utf8"));
  const ordered: any[] = orderSwaps(manifest.verifiedSwaps);
  assert.deepEqual(manifest.verifiedSwaps.map((s: any) => s.id), ordered.map((s) => s.id));
  const b = new CandleBuilder();
  for (const s of ordered) b.add({ id: s.id, ts: s.blockTime * 1000, price: s.price, baseQty: s.baseQty, quoteQty: s.quoteQty, side: s.side });
  assert.deepEqual(manifest.candles1s, b.candles(1));
});

test("final Shekel evidence has exactly 300 verified seconds, 2,583 unique swaps and no residual gap", async () => {
  const manifest = JSON.parse(await readFile(new URL("shekel-1796248842-1796249141.manifest.json", evidence), "utf8"));
  assert.equal(manifest.verifiedCompleteSeconds, 300);
  assert.deepEqual(manifest.verifiedIntervals, [{ startTs: 1796248842, endTs: 1796249141 }]);
  assert.deepEqual(manifest.unresolvedSeconds, []); assert.deepEqual(manifest.notScannedIntervals, []);
  assert.equal(manifest.fiveMinuteComplete, true); assert.equal(manifest.totals.verifiedSwaps, 2583);
  assert.equal(manifest.verifiedSwaps.length, 2583); assert.equal(new Set(manifest.verifiedSwaps.map((s: any) => s.id)).size, 2583);
  assert.equal(manifest.candles1s.length, 300); assert.equal(manifest.supersededPartials.length, 3);
  assert.equal(manifest.sources.reduce((n: number, s: any) => n + s.transactions, 0), 44366);
  const { hashes, ...content } = manifest;
  assert.equal(hashes.content, evidenceHash(content));
  assert.equal(hashes.verifiedSwaps, evidenceHash(Object.fromEntries(manifest.verifiedSwaps.map((s: any) => [s.id, s]))));
  const positions = JSON.parse(await readFile(new URL("boost-buy-and-burn/block-positions.json", evidence), "utf8"));
  for (const [sig, slot, blockTime, transactionIndex] of [
    [signature, 476728534, 1796248850, 541],
    ["45XuJg2SQRNjyVriYj6Vsi4ViRfevfsYDM2LthSsx9pE2LeqQnpJB5ck4QNCgqgCyjiSHWGS4xnzjAPiVchM16dt", 476728588, 1796248861, 391],
    ["2rzr4GXM5pk7Ecq2MSSATpNCdcinatqU3YN7E5yDipyeZVPu8hPSVHrGZfMQwLNSvVVKRckJjbTYfgizMgNJF3CY", 476728640, 1796248872, 191],
  ] as const) assert.ok(positions.positions.some((p: any) => p.signature === sig && p.slot === slot && p.blockTime === blockTime && p.transactionIndex === transactionIndex && p.blockhash));
});
