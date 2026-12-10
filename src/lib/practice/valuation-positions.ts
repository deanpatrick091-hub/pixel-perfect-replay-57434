import { useEffect, useMemo, useState } from "react";
import type { MarketSummary } from "@/lib/feed/types";
import type { PracticePosition } from "./ledger";
import { readAccounts, reserveTarget, verifyReserveMigration } from "./reserve-marks";

const MAX_BATCH = 4;
const RETRY_MS = 30_000;
const TIMEOUT_MS = 4_000;
const noProof = new Map<string, string>();
export const noMarketHints: ReadonlyMap<string, MarketSummary> = new Map();
type Hint = { origin: Pick<PracticePosition, "marketId" | "mint" | "symbol">; destination: string };
const identity = (p: Hint["origin"]) => `${p.marketId}|${p.mint}`;

function hintsFor(positions: PracticePosition[], markets: ReadonlyMap<string, MarketSummary>) {
  if (!markets.size || !positions.length) return [];
  const curves = new Map(positions.filter(p => reserveTarget(p)?.kind === "curve").map(p => [p.marketId,p]));
  const hints = new Map<string, Hint>();
  function add(p: PracticePosition, destination: string) {
    if (reserveTarget({...p, marketId: destination})?.kind !== "pool") return;
    const {marketId, mint, symbol} = p;
    hints.set(`${identity(p)}|${destination}`, {origin:{marketId,mint,symbol}, destination});
  }
  for (const [id,p] of curves) {
    const m = markets.get(id);
    if (m?.mint === p.mint && m.migratedTo) add(p,m.migratedTo);
  }
  for (const m of markets.values()) {
    const p = m.migratedFrom ? curves.get(m.migratedFrom) : undefined;
    if (p?.mint === m.mint) add(p,m.id);
  }
  return [...hints.values()].sort((a,b) => a.destination.localeCompare(b.destination));
}

/** Only re-route the in-memory valuation/link view; do not write the account or substitute an execution quote. */
export function useValuationPositions(positions: PracticePosition[], markets = noMarketHints) {
  const key = JSON.stringify(hintsFor(positions,markets));
  const hints = useMemo(() => JSON.parse(key) as Hint[],[key]);
  const [proofs,setProofs] = useState(noProof);
  useEffect(() => {
    if (!hints.length) return;
    let stopped = false, cursor = 0, last = -Infinity;
    let controller: AbortController | null = null;
    const visible = () => document.visibilityState !== "hidden";
    const unresolved = hints.filter(h => !proofs.has(identity(h.origin)));
    const refresh = async () => {
      if (stopped || controller || !unresolved.length || !visible() || Date.now()-last < RETRY_MS) return;
      const batch = Array.from({length:Math.min(MAX_BATCH,unresolved.length)}, () => unresolved[cursor++ % unresolved.length]!);
      const addresses = [...new Set(batch.flatMap(h => [reserveTarget(h.origin)!.address,reserveTarget({...h.origin,marketId:h.destination})!.address]))];
      last = Date.now();
      const ctrl = new AbortController(); controller = ctrl;
      const timeout = setTimeout(() => ctrl.abort(),TIMEOUT_MS);
      try {
        const snapshot = await readAccounts(addresses,ctrl.signal,"finalized");
        if (!snapshot || stopped || ctrl.signal.aborted || !visible()) return;
        const accounts = new Map(addresses.map((a,i) => [a,snapshot.values[i]]));
        const checked = await Promise.all(batch.map(async h => await verifyReserveMigration(h.origin,h.destination,
          accounts.get(reserveTarget(h.origin)!.address),accounts.get(reserveTarget({...h.origin,marketId:h.destination})!.address)) ? h : null));
        if (stopped || ctrl.signal.aborted || !visible() || !checked.some(Boolean)) return;
        setProofs(previous => {
          const next = new Map(previous);
          for (const h of checked) if (h && !next.has(identity(h.origin))) next.set(identity(h.origin),h.destination);
          return next;
        });
      } catch { /* Network or malformed proof: fail closed to the original holding. */ }
      finally {clearTimeout(timeout);controller = null;}
    };
    const visibility = () => { if (visible()) void refresh(); else controller?.abort(); };
    void refresh();
    const timer = setInterval(refresh,RETRY_MS);
    document.addEventListener("visibilitychange",visibility);
    return () => {stopped=true;controller?.abort();clearInterval(timer);document.removeEventListener("visibilitychange",visibility);};
  },[hints,proofs]);

  return positions.map(p => {
    const destination = proofs.get(identity(p));
    return destination ? {...p,marketId:destination} : p;
  });
}
