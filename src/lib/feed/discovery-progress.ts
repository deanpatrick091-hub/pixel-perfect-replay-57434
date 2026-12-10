import type {MarketSummary} from "./types";

/** Discovery progress is display-only. The launch snapshot is not a current reserve reading. */
export function currentDiscoverProgress(m:MarketSummary,now:number):number|null {
  const value=m.curveProgress, at=m.stateUpdatedAt;
  if(m.kind!=="curve"||m.status!=="active"||value==null||!Number.isFinite(value)||value<0||value>1||
    at==null||at<=m.launchedAt||at>now+5_000||now-at>150_000||!m.lastTradeAt||m.lastTradeAt<=m.launchedAt) return null;
  return value;
}
