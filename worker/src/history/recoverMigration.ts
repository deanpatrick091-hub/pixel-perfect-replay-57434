import { CHART_ONLY_MIGRATION, marketId, type Market, type Store } from "../store.ts";
import { confirmSolMigration, migrationAddresses } from "./verifyMigration.ts";
import type { NormalisedMigration } from "../adapters/types.ts";

const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const MAX_JOBS=4, MAX_DONE=256, MAX_AGE=5*60_000;
export function createMigrationRecovery(o:{
  store:Store; rpc:Parameters<typeof confirmSolMigration>[3]; cooling:()=>boolean; enabled:()=>boolean;
  now?:()=>number; pause?:(ms:number)=>Promise<void>;
}) {
  const now=o.now??Date.now;
  const pause=o.pause??((ms:number)=>new Promise(resolve=>setTimeout(resolve,ms)));
  const seen=new Map<string,number>();
  const jobs:NormalisedMigration[]=[];
  let active=false;
  const stats={queued:0,added:0,unverified:0,dropped:0};
  async function drain(){
    if(active)return;
    active=true;
    try{
      while(jobs.length){
        const m=jobs.shift()!;
        if(!o.enabled()||o.cooling()||now()-m.receivedAt>MAX_AGE){stats.dropped++;continue;}
        const address=migrationAddresses(m.mint);
        if(!address||!m.signature)continue;
        const id=marketId("solana","amm",address.pool);
        if(o.store.markets.has(id))continue;
        try{
          // The notification may precede finality. Retry an unresolved read once, only off cooldown.
          let result=await confirmSolMigration(m.mint,m.signature,m.receivedAt,o.rpc);
          if(!result&&o.enabled()&&!o.cooling()){
            await pause(18_000);
            if(o.enabled()&&!o.cooling()&&now()-m.receivedAt<=MAX_AGE)
              result=await confirmSolMigration(m.mint,m.signature,m.receivedAt,o.rpc);
          }
          if(!result){stats.unverified++;continue;}
          if(!o.enabled()||o.store.markets.has(id))continue;
          const derivedCurve=marketId("solana","curve",result.proof.curve);
          const current=o.store.markets.get(derivedCurve);
          const pool:Market={
            id,chain:"solana",kind:"amm",address:result.proof.pool,mint:m.mint,venue:"pumpswap",quoteCcy:"SOL",
            name:current?.name??null,symbol:current?.symbol??null,imageUri:current?.imageUri??null,
            launchedAt:result.proof.blockTime*1000,status:"active",stage:"migrated",curveProgress:null,
            reserveQuote:null,reserveBase:null,priceQuote:null,totalSupply:null,circulatingSupply:null,liquidityUsd:null,liquidityAt:null,
            tradeFeed:"unavailable",quoteModel:null,stateSource:CHART_ONLY_MIGRATION,stateUpdatedAt:null,
            migratedTo:null,migratedFrom:derivedCurve,lastTradeAt:null,launchSignature:result.proof.signature,
          };
          o.store.addAmm(pool);stats.added++;
        }catch{ stats.unverified++; }
      }
    }finally{active=false;}
  }
  function enqueue(m:NormalisedMigration){
    if(!o.enabled()||m.chain!=="solana"||m.fromVenue!=="pumpfun"||!m.signature||!SIG.test(m.signature)||
      !Number.isFinite(m.receivedAt)||Math.abs(now()-m.receivedAt)>MAX_AGE||!migrationAddresses(m.mint))return;
    const key=m.mint+":"+m.signature;
    if((seen.get(key)??0)>now())return;
    if(jobs.length>=MAX_JOBS||o.cooling()){stats.dropped++;return;}
    seen.set(key,now()+MAX_AGE);
    if(seen.size>MAX_DONE)seen.delete(seen.keys().next().value!);
    jobs.push(m);stats.queued++;
    void drain();
  }
  return { enqueue, stats, drain };
}
