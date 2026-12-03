import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import type { ExtractResult, VerifiedSwap } from "./pumpEvents.ts";
import { PUMPSWAP_PROGRAM, SWAP_AUTHORITY, WSOL, type VerifiedPool } from "./pumpSwapEvents.ts";

/**
 * Offline-only verifier for the officially specified PumpSwap boost_buy_and_burn variant.
 * It is intentionally not imported by live ingestion, history service, routes or execution code.
 * Source: https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump_amm.json
 */
const program = new PublicKey(PUMPSWAP_PROGRAM);
const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const EMIT = Buffer.from("e445a52e51cb9a1d", "hex");
const BUY_EVENT = Buffer.from([103, 244, 82, 31, 44, 245, 119, 119]);
const BOOST_EVENT = Buffer.from([63, 69, 28, 22, 48, 92, 194, 185]);
const BOOST_IX = Buffer.from([105, 68, 6, 175, 0, 7, 35, 162]);
const GLOBAL_CONFIG = PublicKey.findProgramAddressSync([Buffer.from("global_config")], program)[0].toBase58();

export interface BoostVerification {
  swap: VerifiedSwap;
  txIndex: number | null;
  quoteAmountInRequested: string;
  quoteAmountInUsed: string;
  baseAmountBurned: string;
  minBaseAmountBurned: string;
  realQuoteReservesAfter: string;
  baseReservesAfter: string;
  boostVaultRemaining: string;
  boostVaultAuthority: string;
  boostVault: string;
}
export interface BoostExtractResult extends ExtractResult { boosts: BoostVerification[] }

type Parent = { ix: any; key: string } | null;
function parentFor(msg: any, group: any, list: any[], i: number, height: number): Parent {
  if (height === 2) return { ix: msg.instructions?.[group.index], key: `top:${group.index}` };
  if (height > 2) for (let j = i - 1; j >= 0; j--) {
    if (list[j].stackHeight < height) {
      return list[j].stackHeight === height - 1 ? { ix: list[j], key: `inner:${j}` } : null;
    }
  }
  return null;
}
function decode(data: unknown): Buffer {
  if (typeof data !== "string") throw new Error("missing instruction data");
  return Buffer.from(bs58.decode(data));
}
const pk = (b: Buffer, o: number) => bs58.encode(b.subarray(o, o + 32));
function balance(tx: any, keys: string[], address: string, phase: "preTokenBalances" | "postTokenBalances") {
  const rows = (tx.meta?.[phase] ?? []).filter((b: any) => keys[b.accountIndex] === address);
  if (rows.length > 1) throw new Error("duplicate token balance");
  const b = rows[0];
  if (!b) return null;
  if (typeof b.uiTokenAmount?.amount !== "string" || !/^\d+$/.test(b.uiTokenAmount.amount)) throw new Error("bad token amount");
  return { mint: b.mint, decimals: b.uiTokenAmount.decimals, amount: BigInt(b.uiTokenAmount.amount) };
}
function requireBalance(b: ReturnType<typeof balance>, mint: string, decimals: number) {
  if (!b || b.mint !== mint || b.decimals !== decimals) throw new Error("token balance identity/decimals");
  return b;
}
function tokenIx(list: any[], keys: string[], programId: string, tag: number, accounts: string[], amount: bigint, decimals?: number) {
  return list.some((ix) => {
    try {
      const b = decode(ix.data);
      return keys[ix.programIdIndex] === programId && ix.stackHeight >= 2 && b.length === (decimals == null ? 9 : 10) && b[0] === tag &&
        (ix.accounts ?? []).map((a: number) => keys[a]).join(",") === accounts.join(",") && b.readBigUInt64LE(1) === amount &&
        (decimals == null || b[9] === decimals);
    } catch { return false; }
  });
}

/** Never falls back to event-only decoding: official parent, paired self-CPIs, token CPIs and signed balances must agree. */
export function extractOfflineBoostBuyAndBurn(tx: any, signature: string, pool: VerifiedPool, txIndex: number | null = null): BoostExtractResult {
  const none = (reason: ExtractResult["reason"], rejectedEvents = 0): BoostExtractResult => ({ swaps: [], rejectedEvents, reason, boosts: [] });
  if (!tx?.meta || tx.meta.err != null || !Number.isInteger(tx.blockTime) || !Number.isInteger(tx.slot)) return none("failed_tx");
  const msg = tx.transaction?.message;
  if (!Array.isArray(msg?.accountKeys) || !Array.isArray(msg?.instructions)) return none("no_events");
  const keys: string[] = [...msg.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
  if (!keys.includes(pool.address)) return none("no_curve");

  const swaps: VerifiedSwap[] = [], boosts: BoostVerification[] = [];
  let rejectedEvents = 0, eventPos = 0, selected = 0;
  for (const group of tx.meta.innerInstructions ?? []) {
    const list = group.instructions ?? [];
    for (let i = 0; i < list.length; i++) {
      const ix = list[i];
      if (keys[ix.programIdIndex] !== PUMPSWAP_PROGRAM) continue;
      const eventIndex = eventPos++;
      let b: Buffer;
      try { b = decode(ix.data); } catch { continue; }
      if (b.subarray(0, 8).compare(EMIT) !== 0 || b.subarray(8, 16).compare(BOOST_EVENT) !== 0) continue;
      // A routed transaction can contain boosts for other pools; those are not selected-pool failures.
      if (b.length >= 120 && pk(b, 88) !== pool.address) continue;
      selected++;
      try {
        if (b.length !== 216 || !Number.isInteger(ix.stackHeight) || ix.stackHeight < 2) throw new Error("boost event layout/stack");
        const parent = parentFor(msg, group, list, i, ix.stackHeight);
        if (!parent?.ix || keys[parent.ix.programIdIndex] !== PUMPSWAP_PROGRAM) throw new Error("boost parent");
        const parentData = decode(parent.ix.data);
        if (parentData.length !== 24 || parentData.subarray(0, 8).compare(BOOST_IX) !== 0) throw new Error("boost instruction/discriminator");
        const accountIndexes = parent.ix.accounts ?? [];
        if (accountIndexes.length !== 13) throw new Error("boost account count");
        const acc = accountIndexes.map((a: number) => keys[a]);
        const boostVaultAuthority = PublicKey.findProgramAddressSync([Buffer.from("boost_vault"), new PublicKey(pool.address).toBuffer()], program)[0].toBase58();
        if (![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(acc[9]) || ![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(acc[10])) throw new Error("token programs");
        const boostVault = PublicKey.findProgramAddressSync([
          new PublicKey(boostVaultAuthority).toBuffer(), new PublicKey(acc[10]).toBuffer(), new PublicKey(WSOL).toBuffer(),
        ], ASSOCIATED_TOKEN_PROGRAM)[0].toBase58();
        if (acc[0] !== pool.address || acc[2] !== GLOBAL_CONFIG || acc[3] !== pool.mint || acc[4] !== WSOL ||
          acc[5] !== pool.baseVault || acc[6] !== pool.quoteVault || acc[7] !== boostVaultAuthority || acc[8] !== boostVault ||
          acc[11] !== SWAP_AUTHORITY || acc[12] !== PUMPSWAP_PROGRAM) throw new Error("pool/mints/vaults/PDAs");
        const authorityIndex = accountIndexes[1], header = msg.header;
        if (!Number.isInteger(authorityIndex) || !header || authorityIndex >= header.numRequiredSignatures ||
          !(authorityIndex < header.numRequiredSignatures - header.numReadonlySignedAccounts || tx.meta.loadedAddresses?.writable?.includes(acc[1]))) throw new Error("authority signer/writable");
        if ((ix.accounts ?? []).length !== 1 || keys[ix.accounts[0]] !== SWAP_AUTHORITY) throw new Error("boost event authority");

        const buyCandidates: { b: Buffer; ix: any; parent: Parent }[] = [];
        for (let j = 0; j < list.length; j++) {
          const candidate = list[j];
          if (keys[candidate.programIdIndex] !== PUMPSWAP_PROGRAM) continue;
          try {
            const data = decode(candidate.data);
            if (data.subarray(0, 8).compare(EMIT) !== 0 || data.subarray(8, 16).compare(BUY_EVENT) !== 0) continue;
            const p = parentFor(msg, group, list, j, candidate.stackHeight);
            if (p?.key === parent.key) buyCandidates.push({ b: data, ix: candidate, parent: p });
          } catch { /* non-buy candidate */ }
        }
        if (buyCandidates.length !== 1) throw new Error("paired buy event count");
        const buy = buyCandidates[0]!;
        if (buy.b.length < 402 || (buy.ix.accounts ?? []).length !== 1 || keys[buy.ix.accounts[0]] !== SWAP_AUTHORITY) throw new Error("buy event metadata");
        const boostTimestamp = b.readBigInt64LE(16), buyTimestamp = buy.b.readBigInt64LE(16);
        if (boostTimestamp !== buyTimestamp || boostTimestamp <= 0n || boostTimestamp > BigInt(tx.blockTime)) throw new Error("event timestamps");
        if (pk(b, 24) !== pool.mint || pk(b, 88) !== pool.address || pk(b, 120) !== acc[1] ||
          pk(buy.b, 128) !== pool.address || pk(buy.b, 160) !== acc[7] || pk(buy.b, 192) !== SYSTEM_PROGRAM ||
          pk(buy.b, 224) !== acc[8] || pk(buy.b, 256) !== SYSTEM_PROGRAM || pk(buy.b, 288) !== SYSTEM_PROGRAM) throw new Error("event accounts");

        const quoteRequested = parentData.readBigUInt64LE(8), minBaseBurned = parentData.readBigUInt64LE(16);
        const quoteUsed = b.readBigUInt64LE(160), baseBurned = b.readBigUInt64LE(168);
        const realQuoteAfter = b.readBigUInt64LE(192), baseAfter = b.readBigUInt64LE(200), boostRemaining = b.readBigUInt64LE(208);
        if (b.readBigUInt64LE(152) !== quoteRequested || buy.b.readBigUInt64LE(24) !== baseBurned || buy.b.readBigUInt64LE(72) !== quoteUsed ||
          quoteUsed <= 0n || quoteUsed > quoteRequested || baseBurned < minBaseBurned || baseBurned <= 0n) throw new Error("executed amounts");

        const preBase = requireBalance(balance(tx, keys, pool.baseVault, "preTokenBalances"), pool.mint, 6);
        const postBase = requireBalance(balance(tx, keys, pool.baseVault, "postTokenBalances"), pool.mint, 6);
        const preQuote = requireBalance(balance(tx, keys, pool.quoteVault, "preTokenBalances"), WSOL, 9);
        const postQuote = requireBalance(balance(tx, keys, pool.quoteVault, "postTokenBalances"), WSOL, 9);
        const preBoost = requireBalance(balance(tx, keys, boostVault, "preTokenBalances"), WSOL, 9);
        const postBoostRow = balance(tx, keys, boostVault, "postTokenBalances");
        if (postBoostRow) requireBalance(postBoostRow, WSOL, 9);
        const postBoost = postBoostRow?.amount ?? 0n;
        if (!postBoostRow && boostRemaining !== 0n) throw new Error("missing open boost vault balance");
        if (preBase.amount - postBase.amount !== baseBurned || postQuote.amount - preQuote.amount !== quoteUsed ||
          preBoost.amount - postBoost !== quoteUsed || postBase.amount !== baseAfter || postQuote.amount !== realQuoteAfter ||
          postBoost !== boostRemaining || buy.b.readBigUInt64LE(56) !== preBase.amount || buy.b.readBigUInt64LE(64) !== preQuote.amount) throw new Error("signed token/reserve movement");

        if (!tokenIx(list, keys, acc[9], 8, [pool.baseVault, pool.mint, pool.address], baseBurned) ||
          !tokenIx(list, keys, acc[10], 12, [boostVault, WSOL, pool.quoteVault, boostVaultAuthority], quoteUsed, 9)) throw new Error("token CPIs");
        const baseQty = Number(baseBurned) / 1e6, quoteQty = Number(quoteUsed) / 1e9, price = quoteQty / baseQty;
        if (!Number.isFinite(price) || price <= 0) throw new Error("price");
        const swap: VerifiedSwap = { id: `${signature}:${group.index}.${i}`, signature, eventIndex, slot: tx.slot, blockTime: tx.blockTime, side: "buy", baseQty, quoteQty, price, trader: acc[1] };
        swaps.push(swap);
        boosts.push({ swap, txIndex, quoteAmountInRequested: quoteRequested.toString(), quoteAmountInUsed: quoteUsed.toString(), baseAmountBurned: baseBurned.toString(),
          minBaseAmountBurned: minBaseBurned.toString(), realQuoteReservesAfter: realQuoteAfter.toString(), baseReservesAfter: baseAfter.toString(),
          boostVaultRemaining: boostRemaining.toString(), boostVaultAuthority, boostVault });
      } catch { rejectedEvents++; }
    }
  }
  // Pre/post balances are transaction-wide; multiple selected boosts need aggregate proof and are not guessed here.
  if (selected > 1) return none("no_events", Math.max(rejectedEvents, selected));
  return { swaps, rejectedEvents, reason: swaps.length ? "ok" : "no_events", boosts };
}
