import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/hooks/use-auth";
import { getMembership } from "@/lib/billing.functions";

export const NO_ACCESS = "An active Bondfire membership is required to place paper trades.";
/** active: paid and current · lapsed: had a membership that is not active now · none: never subscribed. */
export type MembershipState = "loading" | "signed_out" | "none" | "lapsed" | "active" | "error";

export function useMembership() {
  const { user, ready } = useAuth();
  const fetchMembership = useServerFn(getMembership);
  const qc = useQueryClient();
  const key = ["membership", user?.id ?? null];
  const q = useQuery({
    queryKey: key, enabled: ready && !!user, staleTime: 60_000, retry: 2,
    // Re-checked while the app is open, so a cancelled or failed membership locks it without a reload.
    refetchInterval: 60_000, refetchOnWindowFocus: true,
    queryFn: () => fetchMembership({ data: {} }),
  });
  const state: MembershipState = !ready ? "loading" : !user ? "signed_out" : q.isPending ? "loading"
    : q.isError ? "error" : q.data.active ? "active" : q.data.status ? "lapsed" : "none";
  /** Asks the server again right before a trade is saved; the cached answer is never enough. */
  const authorize = useCallback(async () => {
    let fresh;
    try { fresh = await fetchMembership({ data: {} }); } catch { throw new Error("Couldn’t confirm your membership. Try again."); }
    qc.setQueryData(key, fresh);
    if (!fresh.active) throw new Error(NO_ACCESS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchMembership, qc, user?.id]);
  const refresh = useCallback(async () => {
    const fresh = await fetchMembership({ data: { refresh: true } });
    qc.setQueryData(key, fresh);
    return fresh;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchMembership, qc, user?.id]);
  return { state, data: q.data ?? null, authorize, refresh, retry: () => void q.refetch() };
}
