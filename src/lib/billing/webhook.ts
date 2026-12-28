import { MEMBERSHIP_EVENTS, eventCustomer, verifyStripeSignature } from "./core";

export type WebhookDeps = {
  begin(id: string, type: string): Promise<"new" | "retry" | "done">;
  sync(customerId: string): Promise<unknown>;
  finish(id: string): Promise<void>;
  fail(id: string, reason: string): Promise<void>;
};

/**
 * Stripe's notifications. Nothing is read or written before the signature over the raw body is verified.
 * The event only says which customer changed; status is always re-read from Stripe, so duplicates, replays,
 * out-of-order and concurrent deliveries all end in the same state. Any failure answers 500 and leaves the
 * event unfinished, so Stripe's retry processes it again.
 */
export async function handleStripeWebhook(request: Request, secret: string | undefined, load: () => Promise<WebhookDeps>, nowMs = Date.now(), live = false): Promise<Response> {
  if (!secret) return new Response("Webhook is not configured", { status: 503 });
  const body = await request.text();
  if (!(await verifyStripeSignature(body, request.headers.get("stripe-signature"), secret, nowMs))) {
    return new Response("Invalid signature", { status: 400 });
  }
  let event: { id?: unknown; type?: unknown; livemode?: unknown };
  try { event = JSON.parse(body) as typeof event; } catch { return new Response("Invalid payload", { status: 400 }); }
  if (typeof event.id !== "string" || typeof event.type !== "string") return new Response("Invalid payload", { status: 400 });
  // Only events of the trusted mode count: a test event never acts in live, nor a live event in test.
  if (event.livemode !== live || !MEMBERSHIP_EVENTS.has(event.type)) return Response.json({ received: true, ignored: true });
  const customer = eventCustomer(event);
  if (!customer) return Response.json({ received: true, ignored: true });
  let deps: WebhookDeps;
  try {
    deps = await load();
    if ((await deps.begin(event.id, event.type)) === "done") return Response.json({ received: true, duplicate: true });
  } catch { return new Response("Event store unavailable", { status: 500 }); }
  try {
    await deps.sync(customer);
    await deps.finish(event.id);
  } catch (e) {
    await deps.fail(event.id, e instanceof Error ? e.message : "sync_failed").catch(() => {});
    return new Response("Sync failed", { status: 500 });
  }
  return Response.json({ received: true });
}
