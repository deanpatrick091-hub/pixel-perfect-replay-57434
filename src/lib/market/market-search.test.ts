import {expect,it} from "vitest";
import {findMarkets} from "./market-search";
const mint="PrTbtF2f8hobyyCmCrdtY1qJEPGiycC37BrRX7qpump";
const one="FDU3HNWLC5eLUCBrUQx8XyJAS7rx8TkKL7MxAxWccEuD";
const two="f"+one.slice(1);
const pool=(address:string,symbol:string,launchedAt:number)=>({id:"solana:pool:"+address,address,mint,name:symbol,symbol,launchedAt});
it("finds an exact case-sensitive pool or all exact mint markets, without picking a same-name pool",()=>{
 const a=pool(one,"CIES",1),b=pool(two,"CIES",2),sameTicker={...pool("5ovNAG1uvWUfd1uSzoJvuXjcrWhGvjbVya21FfsJzFKn","CIES",3),mint:one};
 const rows=[a,b,sameTicker];
 expect(findMarkets(rows,one,10)).toEqual([a]);
 expect(findMarkets(rows,b.id,10)).toEqual([b]);
 expect(findMarkets(rows,mint,10)).toEqual([b,a]);
 expect(findMarkets(rows,mint.toLowerCase(),10)).toEqual([]);
 expect(findMarkets(rows,"cies",10)).toEqual([sameTicker,b,a]);
});
