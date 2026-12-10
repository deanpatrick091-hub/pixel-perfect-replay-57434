import { useEffect, useRef, useState, type ReactNode } from "react";
import { retainDiscoverOrder } from "@/lib/feed/discovery-sort";
import type { MarketSummary, Reference } from "@/lib/feed/types";
import type { PulseActivity } from "@/lib/feed/pulse";
import { MarketRow } from "./MarketRow";

/** Freeze slots, not prices. Release as soon as the interaction stops. */
export function DiscoveryRows({ranked,known,reference,activity,now,empty}:{
  ranked:MarketSummary[]; known:ReadonlyMap<string,MarketSummary>; reference:Reference|null;
  activity:ReadonlyMap<string,PulseActivity|undefined>; now:number; empty:ReactNode;
}){
 const [locked,setLocked]=useState<MarketSummary[]>([]);
 const conditions=useRef(new Set<string>());
 const timeout=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const shown=retainDiscoverOrder(ranked,locked,known,150);
 const hold=(what:string)=>{
   conditions.current.add(what);
   if(!locked.length&&shown.length)setLocked(shown);
 };
 const release=(what:string)=>{
   conditions.current.delete(what);
   if(!conditions.current.size)setLocked([]);
 };
 const momentum=()=>{
   hold("movement");
   clearTimeout(timeout.current);
   timeout.current=setTimeout(()=>release("movement"),450);
 };
 useEffect(()=>()=>clearTimeout(timeout.current),[]);
 return <div className="scroll-thin min-h-0 flex-1 overflow-y-auto [overflow-anchor:auto]"
   onPointerEnter={e=>{if(e.pointerType==="mouse")hold("pointer");}}
   onPointerLeave={e=>{if(e.pointerType==="mouse")release("pointer");}}
   onPointerDown={e=>{if(e.pointerType!=="mouse")hold("touch");}}
   onPointerUp={()=>{if(conditions.current.has("touch")){momentum();release("touch");}}}
   onPointerCancel={()=>{if(conditions.current.has("touch")){momentum();release("touch");}}}
   onScroll={momentum}
   onFocusCapture={()=>hold("focus")}
   onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))release("focus");}}>
   {shown.length?shown.map(m=><MarketRow key={m.id} m={m} reference={reference} now={now} activity={activity.get(m.id)} />):empty}
 </div>;
}
