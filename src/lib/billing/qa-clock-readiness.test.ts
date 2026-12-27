import { test } from 'vitest';
import assert from 'node:assert/strict';
import { waitReadyClock,advanceReadyClock,deleteReadyClock,ClockAdvancementUnderway } from './qa-clock-readiness';
import type {ClockState} from './qa-clock-readiness';
const id="clock_fixture";
const noop=async()=>{};
const state=(status:string,frozenTime:number,idValue=id)=>({id:idValue,status,frozenTime});
function reader(states:ClockState[]){let index=0;return async()=>states[Math.min(index++,states.length-1)]!;}
test("attachment requires two stable ready reads at its target",async()=>{
 const r=reader([state("advancing",100),state("ready",100),state("ready",160),state("ready",160)]);
 assert.equal((await waitReadyClock(r,id,160,noop,5)).frozenTime,160);
});
test("advance waits for attachment and for the actual target after request",async()=>{
 const r=reader([state("advancing",100),state("ready",160),state("ready",160),state("ready",160),state("advancing",160),state("ready",500),state("ready",500)]);
 let writes=0;const done=await advanceReadyClock(r,async t=>{writes++;assert.equal(t,500)},id,500,noop);
 assert.equal(writes,1);assert.equal(done.frozenTime,500);
});
test("only explicit advancing conflict permits one bounded retry",async()=>{
 const r=reader([state("ready",160),state("ready",160),state("advancing",160),state("ready",160),state("ready",160),state("ready",500),state("ready",500)]);
 let writes=0;await advanceReadyClock(r,async()=>{if(++writes===1)throw new ClockAdvancementUnderway()},id,500,noop);assert.equal(writes,2);
});
test("no repeated advance when the in-flight operation reached target",async()=>{
 const r=reader([state("ready",160),state("ready",160),state("advancing",160),state("ready",500),state("ready",500)]);
 let writes=0;await advanceReadyClock(r,async()=>{writes++;throw new ClockAdvancementUnderway()},id,500,noop);assert.equal(writes,1);
});
test("generic rate limit is not retried",async()=>{
 let writes=0;await assert.rejects(advanceReadyClock(reader([state("ready",160)]),async()=>{writes++;throw Error("Sandbox Stripe HTTP 429")},id,500,noop),/429/);assert.equal(writes,1);
});
test("second explicit conflict propagates, no generic repeated retry",async()=>{
 let writes=0;await assert.rejects(advanceReadyClock(reader([state("ready",160)]),async()=>{writes++;throw new ClockAdvancementUnderway()},id,500,noop),ClockAdvancementUnderway);assert.equal(writes,2);
});
test("cleanup waits for ready and retries only exact in-flight conflict once",async()=>{
 const r=reader([state("advancing",100),state("ready",160),state("ready",160),state("advancing",160),state("ready",160),state("ready",160)]);
 let deletes=0;await deleteReadyClock(r,async()=>{if(++deletes===1)throw new ClockAdvancementUnderway()},id,noop);assert.equal(deletes,2);
});
test("wrong clock, internal failure, unready clock and stale target fail closed",async()=>{
 await assert.rejects(waitReadyClock(reader([state("ready",160,"other")]),id,0,noop),/identity/);
 await assert.rejects(waitReadyClock(reader([state("internal_failure",160)]),id,0,noop),/internal failure/);
 await assert.rejects(waitReadyClock(reader([state("advancing",160)]),id,0,noop,3),/deadline/);
 await assert.rejects(waitReadyClock(reader([state("ready",160)]),id,500,noop,3),/deadline/);
});
