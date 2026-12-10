import type {MarketSummary} from "./types";

export const DISCOVERY_CACHE_KEY="bf.last-seen-markets.v1";
const TTL=30*60_000, MAX=32;
const ID=/^solana:(?:curve|pool):([1-9A-HJ-NP-Za-km-z]{32,44})$/;
type Row={id:string;label:string};
export type Preview={savedAt:number;rows:Row[]};
function label(v:unknown){return typeof v==="string"?v.trim().slice(0,60):"";}
function rowsFrom(v:unknown):Row[] {
 if(!Array.isArray(v))return [];
 const ids=new Set<string>(), out:Row[]=[];
 for(const r of v.slice(0,MAX))if(typeof r?.id==="string"&&ID.test(r.id)&&!ids.has(r.id)){
   const name=label(r.label);
   if(name){out.push({id:r.id,label:name});ids.add(r.id);}
 }
 return out;
}
export function readDiscoveryPreview(raw:string|null,now:number):Preview|null{
 if(!raw||raw.length>10_000)return null;
 try{
   const data=JSON.parse(raw), savedAt=data?.savedAt;
   if(!Number.isFinite(savedAt)||savedAt>now+5000||now-savedAt>=TTL)return null;
   const rows=rowsFrom(data?.rows);
   return rows.length?{savedAt,rows}:null;
 }catch{return null;}
}
export function createDiscoveryPreview(markets:readonly MarketSummary[],now:number):Preview|null{
 const valid=markets.filter(m=>{
   const id=ID.exec(m.id);
   return id?.[1]===m.address&&m.chain==="solana"&&m.status==="active"&&label(m.symbol??m.name);
 });
 const latest=valid.slice().sort((a,b)=>b.launchedAt-a.launchedAt);
 const balanced=["new","final_stretch","migrated"].flatMap(stage=>latest.filter(m=>m.stage===stage).slice(0,stage==="new"?14:8));
 const rows=rowsFrom(balanced.map(m=>({id:m.id,label:label(m.symbol??m.name)})));
 return rows.length?{savedAt:now,rows}:null;
}
