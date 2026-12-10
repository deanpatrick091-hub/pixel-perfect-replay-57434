/** Calculate each rank once per refresh. Keep existing score, launch-time, and stable input tie-breaks. */
export function sortedDiscoverMarkets<T extends { launchedAt: number }>(
  markets: readonly T[], score: (market: T) => number, limit: number,
): T[] {
  return markets.map(m => ({ m, score: score(m) }))
    .sort((a, b) => b.score - a.score || b.m.launchedAt - a.m.launchedAt)
    .slice(0, limit).map(({ m }) => m);
}

/** Keep the row under a pointer or focus in the same slot during interaction. */
export function retainDiscoverOrder<T extends {id:string}>(ranked: readonly T[], locked: readonly T[], known: ReadonlyMap<string,T>, limit:number): T[] {
  if(!locked.length) return ranked.slice(0,limit);
  const retained = locked.map(m=>known.get(m.id)??m);
  const found=new Set(retained.map(m=>m.id));
  return [...retained,...ranked.filter(m=>!found.has(m.id))].slice(0,limit);
}
