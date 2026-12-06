import {test} from "node:test";
import assert from "node:assert/strict";
import {createIndexedTradeHints,decodeTradeHints} from "../src/history/indexedTradeHints.ts";
import {WSOL} from "../src/history/pumpSwapEvents.ts";
import {market} from "./helpers.ts";
const t=1_796_515_900_000;
const m=market();
const row=(sig:string,slot:number,patch={})=>({type:"trade",attributes:{tx_hash:sig,block_number:slot,block_timestamp:new Date(t-2000).toISOString(),
  kind:"buy",from_token_address:WSOL,to_token_address:m.mint,price_to_in_usd:999,...patch}});
const sig=(c:string)=>c.repeat(87);
test("only bounded exact-market hints are admitted; indexed price never leaves this layer",()=>{
  const x=decodeTradeHints({data:[row(sig("a"),1),row(sig("b"),2),row(sig("b"),3),row(sig("c"),4,{to_token_address:"wrong"}),
    row("bad",5),row(sig("d"),6,{block_timestamp:"2020-01-01"}),row(sig("e"),7)]},m,t);
  assert.deepEqual(x,[{signature:sig("e"),slot:7},{signature:sig("a"),slot:1}]);
  assert.equal(decodeTradeHints({data:[]},{...m,id:"wrong"},t),null);
  assert.equal(decodeTradeHints({data:Array(301).fill(row(sig("a"),1))},m,t),null);
});
test("shares inflight checks and observes free-provider cooldown",async()=>{
  let now=t, count=0;
  const q=createIndexedTradeHints({now:()=>now,get:(async() => {
    count++;
    return new Response("{}",{status:429,headers:{"retry-after":"180"}});
  }) as typeof fetch});
  await Promise.all([q.hints(m),q.hints(m)]);
  now+=120_000;assert.equal(await q.hints(m),null);assert.equal(count,1);
  now+=70_000;assert.equal(await q.hints(m),null);assert.equal(count,2);
});
