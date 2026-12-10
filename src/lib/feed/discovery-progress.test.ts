import {expect,it} from "vitest";
import {testMarket} from "@/test/market-fixture";
import {currentDiscoverProgress} from "./discovery-progress";
it("does not rank a launch-era or stale bonding curve estimate as current",()=>{
 const initial={...testMarket(),kind:"curve" as const,launchedAt:1000,curveProgress:.91,stateUpdatedAt:1000,lastTradeAt:1000};
 expect(currentDiscoverProgress(initial,2000)).toBeNull();
 const updated={...initial,stateUpdatedAt:2000,lastTradeAt:2000};
 expect(currentDiscoverProgress(updated,3000)).toBe(.91);
 expect(currentDiscoverProgress(updated,152001)).toBeNull();
 expect(currentDiscoverProgress({...updated,status:"migrated"},3000)).toBeNull();
});
