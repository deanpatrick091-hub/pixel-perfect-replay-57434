import { describe, expect, it, vi } from "vitest";
import { handleStripeWebhook, type WebhookDeps } from "./webhook";

const secret = "whsec_test", now = 1_700_000_000_000;
async function request(event: object, key = secret) {
  const body = JSON.stringify(event), t = now / 1000, enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${t}.${body}`)))].map(b => b.toString(16).padStart(2, "0")).join("");
  return new Request("https://app.example/api/public/stripe-webhook", { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${mac}` } });
}
const event = (over: object = {}) => ({ id: "evt_1", type: "customer.subscription.updated", livemode: false, data: { object: { customer: "cus_A" } }, ...over });
/** An in-memory event store that behaves like the real one: handled only after finish(). */
function store() {
  const events = new Map<string, boolean>();
  const deps = {
    begin: vi.fn(async (id: string) => events.has(id) ? (events.get(id) ? "done" as const : "retry" as const) : (events.set(id, false), "new" as const)),
    sync: vi.fn(async (_c: string) => true as unknown),
    finish: vi.fn(async (id: string) => { events.set(id, true); }),
    fail: vi.fn(async () => {}),
  } satisfies WebhookDeps;
  return { deps, events, load: async () => deps };
}

describe("Stripe webhook", () => {
  it("touches nothing when the signature is wrong or the secret is missing", async () => {
    const s = store(), load = vi.fn(s.load);
    expect((await handleStripeWebhook(await request(event(), "whsec_wrong"), secret, load, now)).status).toBe(400);
    expect((await handleStripeWebhook(await request(event()), undefined, load, now)).status).toBe(503);
    expect(load).not.toHaveBeenCalled();
  });
  it("ignores live-mode and unrelated events", async () => {
    const s = store();
    await handleStripeWebhook(await request(event({ livemode: true })), secret, s.load, now);
    await handleStripeWebhook(await request(event({ type: "charge.succeeded" })), secret, s.load, now);
    expect(s.deps.begin).not.toHaveBeenCalled();
  });
  it("live webhook ignores verified test events, processes a verified live event only", async () => {
    const s = store();
    await handleStripeWebhook(await request(event()), secret, s.load, now, true);
    expect(s.deps.begin).not.toHaveBeenCalled();
    expect((await handleStripeWebhook(await request(event({ livemode: true })), secret, s.load, now, true)).status).toBe(200);
    expect(s.deps.sync).toHaveBeenCalledWith("cus_A");
  });
  it("re-reads the customer from Stripe once, then answers a replay without syncing again", async () => {
    const s = store();
    expect((await handleStripeWebhook(await request(event()), secret, s.load, now)).status).toBe(200);
    expect(s.deps.sync).toHaveBeenCalledWith("cus_A");
    const replay = await handleStripeWebhook(await request(event()), secret, s.load, now);
    expect(await replay.json()).toMatchObject({ duplicate: true });
    expect(s.deps.sync).toHaveBeenCalledTimes(1);
  });
  it("keeps a failed event unfinished so Stripe's retry processes it", async () => {
    const s = store();
    s.deps.sync.mockRejectedValueOnce(new Error("stripe_request_failed"));
    expect((await handleStripeWebhook(await request(event()), secret, s.load, now)).status).toBe(500);
    expect(s.events.get("evt_1")).toBe(false);
    expect(s.deps.fail).toHaveBeenCalledWith("evt_1", "stripe_request_failed");
    expect((await handleStripeWebhook(await request(event()), secret, s.load, now)).status).toBe(200);
    expect(s.deps.sync).toHaveBeenCalledTimes(2);
    expect(s.events.get("evt_1")).toBe(true);
  });
  it("does not lose an event that was recorded but cut off before it finished", async () => {
    const s = store();
    s.events.set("evt_1", false); // recorded by an earlier delivery that never completed
    expect((await handleStripeWebhook(await request(event()), secret, s.load, now)).status).toBe(200);
    expect(s.deps.sync).toHaveBeenCalledTimes(1);
  });
  it("answers 500, not success, when the result cannot be recorded", async () => {
    const s = store();
    s.deps.finish.mockRejectedValueOnce(new Error("event_write_failed"));
    expect((await handleStripeWebhook(await request(event()), secret, s.load, now)).status).toBe(500);
    expect(s.events.get("evt_1")).toBe(false);
  });
  it("handles two deliveries of one event arriving together", async () => {
    const s = store();
    const [a, b] = await Promise.all([
      handleStripeWebhook(await request(event()), secret, s.load, now), handleStripeWebhook(await request(event()), secret, s.load, now)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(s.events.get("evt_1")).toBe(true);
  });
});
