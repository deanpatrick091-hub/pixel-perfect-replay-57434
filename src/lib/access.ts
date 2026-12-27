/**
 * Pages anyone may open. Every other page is members only: it renders nothing of the app
 * (no feed, market, chart, portfolio or P&L) until the server confirms an active membership.
 */
const PUBLIC_PATHS = new Set(["/auth", "/reset-password", "/membership", "/about", "/faq", "/getting-started"]);

export function isPublicPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PUBLIC_PATHS.has(path);
}
