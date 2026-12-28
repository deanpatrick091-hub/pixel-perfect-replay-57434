import { useEffect, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { placePracticeOrder } from "@/lib/practice.functions";
import { accountFromRows } from "./account-rows";
import { newPractice, type PracticeAccount, type PracticeOrder, type PracticeQuote, type PracticeResult } from "./ledger";

/**
 * The signed-in member's practice account, kept on the server. The browser only reads it; every
 * order goes to the server, which sets the price and moves the virtual money. Trades saved in
 * this browser before accounts existed stay in local-store.ts and are never merged in.
 */
const CHANNEL = "bondfire-practice-account-v1";
const INITIAL = newPractice();
const SERVER_SNAPSHOT = { account: INITIAL, ready: false, failure: false, owner: null as string | null };
const MAX_SNAPSHOT_ATTEMPTS = 3;
let snapshot = SERVER_SNAPSHOT;
let owner: string | null = null;
let revision = -1;
let seq = 0;
let channel: BroadcastChannel | undefined;
let mounted = 0;
let detach: (() => void) | undefined;
const listeners = new Set<() => void>();
const ssr = () => SERVER_SNAPSHOT;
const get = () => snapshot;
function push(account: PracticeAccount | undefined, failed = false) {
  snapshot = { account: account ?? snapshot.account, ready: true, failure: failed, owner };
  listeners.forEach(l => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

function resetOwner(uid: string | null) {
  owner = uid;
  revision = -1;
  snapshot = { ...SERVER_SNAPSHOT, owner: uid };
  listeners.forEach(l => l());
}

async function load(minRevision = 0): Promise<void> {
  const mine = ++seq;
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user.id ?? null;
    if (mine !== seq) return;
    if (uid !== owner) resetOwner(uid);
    if (!uid) return;
    const current = () => mine === seq && owner === uid;
    const readAccount = () => supabase.from("practice_accounts").select("cash_cents,realized_cents,fees_cents,revision").eq("user_id", uid).maybeSingle();
    for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt++) {
      // Every order changes the account revision in the same SQL transaction as its positions/fills.
      // Bracket those separate reads with the monotonic account revision. Equal endpoints mean no
      // committed movement intervened. Never combine an older holding with newer cash (or vice versa).
      const before = await readAccount();
      if (!current()) return;
      if (before.error) { push(undefined, true); return; }
      const [positions, fills] = await Promise.all([
        supabase.from("practice_positions").select("mint,symbol,market_id,qty,cost_cents,last_fill_usd").eq("user_id", uid),
        supabase.from("practice_fills")
          .select("id,market_id,mint,symbol,side,filled_at,quote_at,qty,price_usd,price_sol,notional_cents,fee_cents,realized_cents,revision")
          .eq("user_id", uid).order("revision", { ascending: false }).limit(1000),
      ]);
      if (!current()) return;
      const after = await readAccount();
      if (!current()) return;
      if (after.error || positions.error || fills.error) { push(undefined, true); return; }
      const start = before.data?.revision ?? 0, end = after.data?.revision ?? 0;
      if (start !== end || end < minRevision || end < revision || (fills.data[0]?.revision ?? 0) !== end) continue;
      revision = end;
      push(accountFromRows(after.data, positions.data, fills.data));
      return;
    }
    // A busy/changing account can be retried; never publish a mixed snapshot or spin forever.
    if (current()) push(undefined, true);
  } catch { if (mine === seq) push(undefined, true); }
}

function attach() {
  let attached = true;
  const refresh = () => { if (attached) void load(); };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = refresh;
    } catch { /* Focus also refreshes the account. */ }
  }
  window.addEventListener("focus", refresh);
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
      const uid = session?.user.id ?? null;
      if (uid !== owner) { seq++; resetOwner(uid); }
      // Do not hold the Supabase auth event path while making async database calls.
      queueMicrotask(refresh);
    }
  });
  refresh();
  return () => {
    attached = false;
    window.removeEventListener("focus", refresh);
    data.subscription.unsubscribe();
    channel?.close(); channel = undefined;
  };
}

export function usePractice() {
  const { user, ready } = useAuth();
  const observed = useSyncExternalStore(subscribe, get, ssr);
  useEffect(() => {
    if (mounted++ === 0) detach = attach();
    return () => { if (--mounted === 0) { detach?.(); detach = undefined; seq++; resetOwner(null); } };
  }, []);
  // On the very first render after changing accounts, the old module snapshot may still exist.
  // The auth identity must match synchronously, before the attach/load effect has run.
  return ready && user?.id && observed.owner === user.id ? observed : SERVER_SNAPSHOT;
}

/**
 * Sends only the order itself. The displayed quote is never sent: the server prices the exact market,
 * checks membership and saves the fill, and a repeated order id never fills twice.
 */
export async function placePractice(order: PracticeOrder, _displayed?: PracticeQuote | null): Promise<PracticeResult> {
  const { data: initialSession } = await supabase.auth.getSession();
  const uid = initialSession.session?.user.id;
  if (!uid) throw new Error("Sign in before placing a practice trade.");
  let result;
  try {
    result = await placePracticeOrder({ data: {
      id: order.id, marketId: order.marketId, mint: order.mint, side: order.side, amount: order.amount, all: order.all === true,
    } });
  } catch { throw new Error("Couldn’t save this practice trade."); }
  if (!result.ok) throw new Error(result.error);
  const { data: currentSession } = await supabase.auth.getSession();
  if (currentSession.session?.user.id !== uid) throw new Error("Account changed. The saved trade belongs to the original account.");
  await load(result.revision);
  const { data: finalSession } = await supabase.auth.getSession();
  if (finalSession.session?.user.id !== uid || snapshot.owner !== uid) throw new Error("Account changed. The saved trade belongs to the original account.");
  channel?.postMessage("updated");
  if (snapshot.failure || revision < result.revision) throw new Error("Trade saved, but portfolio refresh is unavailable. Try again to refresh the same saved trade.");
  const saved = { account: snapshot.account, fill: result.fill, duplicate: result.duplicate };
  if (mounted === 0) { seq++; resetOwner(null); }
  return saved;
}
