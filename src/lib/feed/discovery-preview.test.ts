import {expect,it} from "vitest";
import {readDiscoveryPreview,createDiscoveryPreview} from "./discovery-preview";
import {testMarket} from "@/test/market-fixture";
const address="5sFM5A96Uc9xZaULnXX4zCpfWXyxgLtQt2UcdVHS2khq";
const id="solana:curve:"+address;
it("can restore exact identity only, never a price",()=>{
 const t=50000;
 const row={...testMarket(),id,address,chain:"solana" as const,stage:"new" as const,kind:"curve" as const,symbol:"CIES",priceQuote:1};
 expect(createDiscoveryPreview([row,{...row,id:"solana:curve:invalid"}],t)).toEqual({savedAt:t,rows:[{id,label:"CIES"}]});
 const raw=JSON.stringify({savedAt:t,rows:[{id,label:"CIES",price:12},{id:"https://unknown.invalid",label:"Bad"}]});
 expect(readDiscoveryPreview(raw,t+50)).toEqual({savedAt:t,rows:[{id,label:"CIES"}]});
 expect(readDiscoveryPreview(raw,t+30*60_000)).toBeNull();
 expect(readDiscoveryPreview(raw,t-5001)).toBeNull();
});
