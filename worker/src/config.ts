import { validateHeliusCanaryEndpoint } from "./history/heliusEndpoint.ts";

const env = process.env;
const list = (v?: string) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const helius = env.HELIUS_CHART_PRIMARY === "true" && env.HELIUS_CANARY_RPC_URL
  ? validateHeliusCanaryEndpoint(env.HELIUS_CANARY_RPC_URL) : null;
const chartRpc = helius?.href ?? env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const chartSocket = helius ? new URL(helius.href) : null;
if (chartSocket) chartSocket.protocol = "wss:";

export const config = {
  port: Number(env.PORT ?? 8787),
  publicUrl: env.PUBLIC_URL || null,
  allowedOrigins: list(env.ALLOWED_ORIGINS),
  ingestUrl: env.INGEST_URL || null,
  ingestSecret: env.WORKER_INGEST_SECRET || null,
  pumpPortalKey: env.PUMPPORTAL_API_KEY || null,
  maxTradeSubs: Number(env.MAX_TRADE_SUBSCRIPTIONS ?? 40),
  // Metered trade subscriptions stay off unless explicitly enabled, even when a key is present.
  enableTradeSubs: env.ENABLE_TRADE_SUBSCRIPTIONS === "true",
  finalStretch: Number(env.FINAL_STRETCH_THRESHOLD ?? 0.7),
  // Free public mainnet RPC by default (https://solana.com/docs/references/clusters); override server-side.
  solanaRpcUrl: chartRpc || "https://api.mainnet-beta.solana.com",
  heliusPrimary: Boolean(helius),
  rpcMaxRps: helius ? Math.min(2, Number(env.SOLANA_RPC_MAX_RPS) || 2) : Number(env.SOLANA_RPC_MAX_RPS ?? 2),
  rpcTimeoutMs: Number(env.SOLANA_RPC_TIMEOUT_MS ?? 15_000),
  // Free public mainnet WebSocket (logsSubscribe) for curves someone is viewing; set SOLANA_WS_ENABLED=false to poll only.
  solanaWsUrl: chartSocket?.href ?? (env.SOLANA_WS_URL || (chartRpc || "https://api.mainnet-beta.solana.com").replace(/^http/, "ws")),
  wsEnabled: env.SOLANA_WS_ENABLED !== "false",
  wsMaxSubs: Number(env.SOLANA_WS_MAX_SUBS ?? 5),
  workerId: env.WORKER_ID ?? "primary",
};

export const runtime = { tradesRejected: null as string | null };
export const tradeSubsEnabled = () => config.enableTradeSubs && !!config.pumpPortalKey && !runtime.tradesRejected;

/** Public diagnostics identify the provider without exposing credentials in path, query or user info. */
export function publicRpcOrigin(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (!["https:", "http:", "wss:", "ws:"].includes(url.protocol)) return "configured endpoint";
    return url.origin;
  } catch {
    return "configured endpoint";
  }
}
