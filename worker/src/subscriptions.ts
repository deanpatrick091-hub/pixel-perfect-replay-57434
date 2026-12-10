export const MAX_WS_MESSAGE_BYTES = 8 * 1024;
export const MAX_WS_MARKET_TOPICS = 20;
const marketTopic = /^market:solana:(?:curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Bound retained per-connection state without changing supported client topics. */
export function applySubscriptionMessage(current: Set<string>, msg: unknown): boolean {
  if (!msg || typeof msg !== "object" || !("op" in msg) || !("topics" in msg) ||
    (msg.op !== "sub" && msg.op !== "unsub") || !Array.isArray(msg.topics)) return false;
  let markets = current.size - Number(current.has("discovery"));
  let changed = false;
  for (const topic of msg.topics.slice(0, MAX_WS_MARKET_TOPICS + 1)) {
    if (typeof topic !== "string" || (topic !== "discovery" && !marketTopic.test(topic))) continue;
    if (msg.op === "unsub") {
      if (!current.delete(topic)) continue;
      if (topic !== "discovery") markets--;
    } else {
      if (current.has(topic) || (topic !== "discovery" && markets >= MAX_WS_MARKET_TOPICS)) continue;
      current.add(topic);
      if (topic !== "discovery") markets++;
    }
    changed = true;
  }
  return changed;
}
