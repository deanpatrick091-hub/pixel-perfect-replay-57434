import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/hooks/use-auth";
import { getWorkerAccess } from "@/lib/billing.functions";
import { feed } from "@/lib/feed/client";
import { hasWorkerAccess, setWorkerAccess } from "@/lib/feed/worker-access";

export const RENEW_MS = 45_000;
export type WorkerAccessStatus = "pending" | "ready" | "error";

/**
 * Holds the signed-in member's market-service pass in memory and renews it. `ready` is reported only
 * after a valid unexpired pass for this exact account is in place. Signing out, switching account,
 * a refused renewal, expiry, missing configuration or leaving the app clears the pass and stops the feed.
 */
export function useWorkerAccess(enabled: boolean, onRevoked: () => void) {
  const { user } = useAuth();
  const issue = useServerFn(getWorkerAccess);
  const issueRef = useRef(issue); issueRef.current = issue;
  const revoked = useRef(onRevoked); revoked.current = onRevoked;
  const uid = enabled ? user?.id ?? null : null;
  const [held, setHeld] = useState<{ uid: string | null; status: WorkerAccessStatus }>({ uid: null, status: "pending" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const lock = () => {
      clearTimeout(expiryTimer);
      setWorkerAccess(null);
      feed.stop();
      setHeld({ uid, status: "error" });
    };
    const run = async (first: boolean) => {
      let r: Awaited<ReturnType<typeof issue>>;
      try { r = await issueRef.current(); } catch { r = { error: "unavailable" }; }
      // A reply that arrives after sign-out or an account switch is dropped.
      if (cancelled) return;
      if ("token" in r && r.userId === uid && Number.isFinite(r.expiresAt) && r.expiresAt > Date.now()) {
        clearTimeout(expiryTimer);
        setWorkerAccess(r); feed.refreshMemberAccess(); setHeld({ uid, status: "ready" });
        // Expiry is independent of renewal requests: a network stall cannot leave the paid UI mounted
        // after the last usable pass has gone. A later successful renewal remounts it safely.
        expiryTimer = setTimeout(() => { if (!cancelled && !hasWorkerAccess(uid)) lock(); }, Math.max(0, r.expiresAt - Date.now()));
      } else if ("error" in r && r.error === "not_configured") {
        lock(); return;
      } else if ("token" in r || r.error === "membership") {
        lock(); revoked.current(); return;
      } else if (!hasWorkerAccess(uid)) {
        lock();
        if (first) return;
      }
      timer = setTimeout(() => void run(false), RENEW_MS);
    };
    void run(true);
    return () => { cancelled = true; clearTimeout(timer); clearTimeout(expiryTimer); setWorkerAccess(null); feed.stop(); };
  }, [uid, attempt]);

  return { status: uid && held.uid === uid ? held.status : "pending" as WorkerAccessStatus, retry: () => setAttempt(n => n + 1) };
}
