import { config, publicRpcOrigin } from "../config.ts";
import { createIndexedTradeHints } from "./indexedTradeHints.ts";
import { createLiveLogs } from "./liveLogs.ts";
import { createHistoryService } from "./service.ts";
import { bundledShekelArchive } from "./archive.ts";
import { rpc, rpcCoolingDown, rpcCooldownUntil, rpcStats } from "./rpc.ts";

// Wiring: one shared RPC budget, one live-hint socket for viewed curves, one history cache.
type ChangeFn = (marketId: string) => void;
const changeListeners = new Set<ChangeFn>();
let svc: ReturnType<typeof createHistoryService>;

const live = createLiveLogs({
  url: config.solanaWsUrl, maxSubs: config.wsMaxSubs,
  onHint: (h) => svc.hint(h),
  onReconnect: (curves) => svc.catchUp(curves),
});

const indexedSeed = process.env.ENABLE_INDEXED_CHART_SEED === "true" ? createIndexedTradeHints() : null;
svc = createHistoryService({
  rpc, coolingDown: rpcCoolingDown, cooldownUntil: rpcCooldownUntil,
  onChange: (id) => changeListeners.forEach((f) => f(id)),
  onPoolReady: () => { if (config.wsEnabled) live.setWanted(svc.viewedCurves()); },
  live: config.wsEnabled ? live : undefined,
  indexedHints: indexedSeed?.hints,
  archive: process.env.DISABLE_BUNDLED_CHART_HISTORY === "true" ? undefined : bundledShekelArchive(),
});

if (config.wsEnabled) setInterval(() => live.setWanted(svc.viewedCurves()), 3_000).unref();

export const history = svc.history;
export const onHistoryChange = (f: ChangeFn) => { changeListeners.add(f); return () => changeListeners.delete(f); };
export const historyStats = () => ({
  ...svc.stats, entries: svc.stats.entries(), rpc: rpcStats, indexedSeed: indexedSeed?.stats ?? null,
  liveLogs: config.wsEnabled ? { enabled: true, ...live.stats, url: publicRpcOrigin(config.solanaWsUrl) } : { enabled: false },
});
