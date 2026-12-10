const CORE = "[1-9A-HJ-NP-Za-km-z]{32,44}";
const ADDRESS = new RegExp(`^${CORE}$`);
const EXACT_MARKET = new RegExp(`^solana:(curve|pool):(${CORE})$`);
type Item = {id:string;address:string;mint:string;name:string|null;symbol:string|null;launchedAt:number};

/** Case-sensitive Solana identity; text is only a fuzzy fallback for short labels. */
export function findMarkets<T extends Item>(markets:Iterable<T>,raw:string,limit:number):T[]{
 const q=raw.trim().slice(0,90), lower=q.toLowerCase();
 const exact=/^[A-Za-z0-9]{32,44}$/.test(q)||q.startsWith("solana:");
 const ages=new Map<string,{m:T,score:number}>();
 for(const m of markets){
   const id=EXACT_MARKET.exec(m?.id);
   if(!id||id[2]!==m.address||typeof m.mint!=="string"||!ADDRESS.test(m.mint)
     ||(m.symbol!=null&&typeof m.symbol!=="string")||(m.name!=null&&typeof m.name!=="string")) continue;
   const symbol=(m.symbol??"").toLowerCase(), name=(m.name??"").toLowerCase();
   const score=!q?0: m.id===q||m.address===q?5:m.mint===q?4:exact?-1:
     (symbol===lower||name===lower)?3:(symbol.startsWith(lower)||name.startsWith(lower))?2:(symbol.includes(lower)||name.includes(lower))?1:-1;
   if(score>=0&&!ages.has(m.id)) ages.set(m.id,{m,score});
 }
 const rows=[...ages.values()].sort((a,b)=>b.score-a.score||b.m.launchedAt-a.m.launchedAt);
 return (rows[0]?.score===5?rows.filter(x=>x.score===5):rows).slice(0,limit).map(x=>x.m);
}
