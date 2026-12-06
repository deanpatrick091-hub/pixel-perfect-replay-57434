import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { verifyMigrationTransaction, migrationAddresses } from "../src/history/verifyMigration.ts";
import { createMigrationRecovery } from "../src/history/recoverMigration.ts";
import { PUMPSWAP_PROGRAM, WSOL } from "../src/history/pumpSwapEvents.ts";
import { Store, CHART_ONLY_MIGRATION } from "../src/store.ts";
// Projected from five finalized public transactions; unused accounts are redacted and indices remapped.
const rows=JSON.parse(readFileSync(new URL("./fixtures/sol-migrations.json",import.meta.url),"utf8"));
test("recorded finalized transactions independently identify all five exact migration pools",()=>{
 for(const row of rows){
  const r=verifyMigrationTransaction(row.market.mint,row.signature,row.tx);
  assert.ok(r);assert.equal(r.pool,row.market.address);
  assert.equal(verifyMigrationTransaction(row.market.mint,row.signature,{...row.tx,meta:{...row.tx.meta,err:{failed:true}}}),null);
  assert.equal(verifyMigrationTransaction(row.market.mint,"Y".repeat(87),row.tx),null);
  assert.equal(verifyMigrationTransaction(Keypair.generate().publicKey.toBase58(),row.signature,row.tx),null);
  const patched=structuredClone(row.tx);
  patched.transaction.message.instructions=[];
  assert.equal(verifyMigrationTransaction(row.market.mint,row.signature,patched),null);
 }
});
test("an exact verified untracked migration creates a chart-only pool but never an executable quote",async()=>{
 const row=rows.find((x:any)=>x.market.symbol==="$MUSKMAS"), mint=row.market.mint, address=migrationAddresses(mint)!;
 const store=new Store();
 const data=Buffer.alloc(243);
 Buffer.from([241,154,109,4,17,177,109,188]).copy(data,0);
 const amm=new PublicKey(PUMPSWAP_PROGRAM);
 const k=(x:string)=>new PublicKey(x).toBuffer();
 const [,bump]=PublicKey.findProgramAddressSync([Buffer.from("pool"),Buffer.alloc(2),k(address.authority),k(mint),k(WSOL)],amm);
 data[8]=bump;k(address.authority).copy(data,11);k(mint).copy(data,43);k(WSOL).copy(data,75);
 k(Keypair.generate().publicKey.toBase58()).copy(data,139);k(Keypair.generate().publicKey.toBase58()).copy(data,171);
 const value={owner:PUMPSWAP_PROGRAM,executable:false,data:[data.toString("base64"),"base64"]};
 const r=createMigrationRecovery({store,enabled:()=>true,cooling:()=>false,now:()=>row.tx.blockTime*1000,pause:async()=>{},
  rpc:async<T,>(method:string):Promise<T>=>(method==="getTransaction"?row.tx:{value}) as T});
 const notice={chain:"solana",fromVenue:"pumpfun",receivedAt:row.tx.blockTime*1000,signature:row.signature,mint,destinationHint:"untrusted-hint"};
 r.enqueue(notice);r.enqueue(notice);
 await new Promise(setImmediate);
 assert.equal(r.stats.queued,1);assert.equal(r.stats.added,1);
 assert.equal(store.markets.size,1);
 const out=store.byAddress(row.market.address)!;
 assert.equal(out.stateSource,CHART_ONLY_MIGRATION);
 assert.equal(out.tradeFeed,"unavailable");
 assert.deepEqual([out.reserveBase,out.reserveQuote,out.priceQuote,out.quoteModel,out.stateUpdatedAt],[null,null,null,null,null]);
 assert.equal(store.tapes.size,0);
 assert.equal(store.dirty.has(out.id),false,"never write a chart-only market into the paper database");
 store.markDirty(out.id);
 assert.equal(store.dirty.has(out.id),false,"rebroadcasting still cannot enqueue it for ingest");
 const swap = {
   chain:"solana",venue:"pumpswap",marketAddress:null,mint,signature:"visible-trade",eventIndex:0,side:"buy" as const,
   baseQty:1,quoteQty:1,baseDecimals:6,quoteCcy:"SOL",reserveQuoteAfter:1,reserveBaseAfter:1,
   sourceTs:null,receivedAt:row.tx.blockTime*1000,trader:null,
 };
 assert.equal(store.addSwap(swap),null,"display-only discovery must not change the execution/tape lane later");
 assert.equal(out.priceQuote,null);
 assert.equal(out.tradeFeed,"unavailable");
});
