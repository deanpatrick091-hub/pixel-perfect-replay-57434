const WORKER_ORIGIN = "https://pixel-perfect-market-worker.onrender.com";
export const ACCESS_PROTOCOL = "bondfire-member-v1";
export type WorkerAccess = { token: string; expiresAt: number; userId: string };
// Memory only: never written to storage, a cookie or a URL, and gone on reload.
let active: WorkerAccess | null = null;
export function setWorkerAccess(access: WorkerAccess | null) { active = access; }
export function isWorkerOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    return u.origin === WORKER_ORIGIN || (!import.meta.env.PROD && (u.hostname === "localhost" || u.hostname === "127.0.0.1") && u.protocol === "http:");
  } catch { return false; }
}
export function workerAccessToken(url: string): string | null {
  return active && active.expiresAt > Date.now() && isWorkerOrigin(url) ? active.token : null;
}
/** Whether an unexpired pass for exactly this account is held. */
export function hasWorkerAccess(userId: string): boolean {
  return !!active && active.userId === userId && active.expiresAt > Date.now();
}
/** Raw membership tokens only go to the explicitly-known Bondfire worker, never to a market provider. */
export function workerFetch(url: string, init?: RequestInit): Promise<Response> {
  const token = workerAccessToken(url);
  if (!token) return Promise.resolve(new Response(null, { status:401 }));
  const headers = new Headers(init?.headers);
  headers.set("Authorization", "Bearer " + token);
  return fetch(url, {...init, headers, redirect:"error", credentials:"omit", cache:"no-store"});
}
