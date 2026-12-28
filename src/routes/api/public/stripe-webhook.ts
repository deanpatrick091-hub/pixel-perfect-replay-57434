import { createFileRoute } from "@tanstack/react-router";
import { handleStripeWebhook } from "@/lib/billing/webhook";

/**
 * Stripe calls this. The mode comes from the backend's own switch; the signature is checked with that
 * mode's secret before anything is read or written, and events of the other mode are ignored.
 */
export const Route = createFileRoute("/api/public/stripe-webhook")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { previewPreflight } = await import("@/lib/billing/preview-preflight.server");
        return previewPreflight(request, process.env);
      },
      POST: async ({ request }) => {
        const { billingContext, beginEvent, failEvent, finishEvent, syncCustomer } = await import("@/lib/billing/stripe.server");
        let ctx;
        try { ctx = await billingContext(); } catch { return new Response("Billing mode unavailable", { status: 503 }); }
        if (!ctx?.webhookSecret) return new Response("Webhook is not configured", { status: 503 });
        const c = ctx, secret = ctx.webhookSecret;
        return handleStripeWebhook(request, secret, async () => ({
          begin: (id, type) => beginEvent(c.mode, id, type), sync: customer => syncCustomer(customer, c),
          finish: id => finishEvent(c.mode, id), fail: (id, reason) => failEvent(c.mode, id, reason),
        }), Date.now(), c.mode === "live");
      },
    },
  },
});
