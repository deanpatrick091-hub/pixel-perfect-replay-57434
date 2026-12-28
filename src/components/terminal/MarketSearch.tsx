import { workerFetch } from "@/lib/feed/worker-access";
import {useEffect,useMemo,useState} from "react";
import {Link} from "@tanstack/react-router";
import {findMarkets} from "@/lib/market/market-search";
import type {MarketSummary} from "@/lib/feed/types";
import {shortAddr} from "@/lib/format";

export function MarketSearch({rows,worker}:{rows:MarketSummary[];worker:string|null}){
 const [input,setInput]=useState("");
 const [remote,setRemote]=useState<{term:string;results:MarketSummary[];status:"ready"|"unavailable"}|null>(null);
 const q=input.trim().slice(0,90);
 useEffect(()=>{
   if(!worker||q.length<2)return;
   const control=new AbortController();
   let timeout:ReturnType<typeof setTimeout>|undefined;
   const task=setTimeout(async()=>{
     timeout=setTimeout(()=>control.abort("timeout"),4000);
     try{
       const r=await workerFetch(`${worker}/api/search?q=${encodeURIComponent(q)}`,{signal:control.signal,cache:"no-store",credentials:"omit"});
       if(!r.ok)throw Error();
       const j=await r.json();
       if(!control.signal.aborted)setRemote({term:q,results:Array.isArray(j?.markets)?j.markets.slice(0,200):[],status:"ready"});
     }catch{if(!control.signal.aborted||control.signal.reason==="timeout")setRemote({term:q,results:[],status:"unavailable"});}
     finally{clearTimeout(timeout);}
   },275);
   return()=>{control.abort("obsolete");clearTimeout(task);clearTimeout(timeout);};
 },[q,worker]);
 const found=useMemo(()=>q.length>=2?findMarkets([...rows,...(remote?.term===q?remote.results:[])],q,8):[],[rows,q,remote]);
 return <div className="relative ml-auto min-w-36 max-w-full text-xs" onKeyDown={e=>{if(e.key==="Escape")setInput("");}}>
   <input aria-label="Search markets" placeholder="Name, ticker or address" maxLength={90} type="search" value={input}
     onChange={e=>{setRemote(null);setInput(e.target.value);}}
     className="w-full rounded border border-border bg-surface px-2 py-1.5 text-foreground"/>
   {q.length>=2&&<div className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 min-w-44 overflow-auto rounded border border-border bg-surface-2 shadow-xl" aria-label="Market search results">
     {found.length?found.map(m=><Link key={m.id} to="/m/$marketId" params={{marketId:m.id}} preload="intent"
       className="block border-b border-border p-2 hover:bg-accent focus-visible:bg-accent" onClick={()=>setInput("")}>
       <b className="block truncate">{m.symbol??m.name??shortAddr(m.address)}</b>
       <span>{m.venue} · {m.quoteCcy} · {shortAddr(m.address)}</span>
     </Link>):<p className="p-2 text-muted-foreground" role="status">
       {worker&&remote?.term!==q?"Searching…":!worker||remote?.status==="unavailable"?"No loaded match. Live search unavailable.":"No verified market matches."}
     </p>}
   </div>}
 </div>;
}
