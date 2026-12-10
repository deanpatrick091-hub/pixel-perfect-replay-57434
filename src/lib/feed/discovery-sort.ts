/** Calculate each rank once per refresh. Keep existing score, launch-time, and stable input tie-breaks. */
export function sortedDiscoverMarkets<T extends { launchedAt: number }>(
  markets: readonly T[], score: (market: T) => number, limit: number,
): T[] {
  return markets.map(m => ({ m, score: score(m) }))
    .sort((a, b) => b.score - a.score || b.m.launchedAt - a.m.launchedAt)
    .slice(0, limit).map(({ m }) => m);
}
