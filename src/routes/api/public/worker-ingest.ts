import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

// The market worker pushes executable market state, reference prices and its heartbeat here.
// Public prefix (the worker has no user session) — the shared secret below is the only gate.

const num = z.number().finite().nullable().optional();
const MarketSchema = z.object({
  id: z.string().min(5).max(140),
  chain: z.string().max(20),
  kind: z.enum(["curve", "amm"]),
  address: z.string().min(20).max(64),
  mint: z.string().min(20).max(64),
  venue: z.string().max(40),
  quote_ccy: z.string().max(10),
  name: z.string().max(120).nullable().optional(),
  symbol: z.string().max(40).nullable().optional(),
  image_uri: z.string().max(500).nullable().optional(),
  launched_at: z.string().nullable().optional(),
  status: z.enum(["active", "migrated", "retired"]),
  stage: z.enum(["new", "final_stretch", "migrated"]),
  curve_progress: num,
  reserve_quote: num,
  reserve_base: num,
  price_quote: num,
  total_supply: num,
  circulating_supply: num,
  liquidity_usd: num,
  trade_feed: z.enum(["live", "unavailable", "unverified"]),
  quote_model: z.string().max(40).nullable().optional(),
  state_source: z.string().max(60).nullable().optional(),
  state_updated_at: z.string().nullable().optional(),
  migrated_to: z.string().max(140).nullable().optional(),
  migrated_from: z.string().max(140).nullable().optional(),
});

const BodySchema = z.object({
  markets: z.array(MarketSchema).max(500).default([]),
  reference_prices: z
    .array(z.object({ pair: z.string().max(20), price: z.number().positive(), source: z.string().max(60), updated_at: z.string() }))
    .max(10)
    .default([]),
  heartbeat: z
    .object({
      id: z.string().max(60),
      public_url: z.string().url().max(300).nullable(),
      status: z.string().max(30),
      coverage: z.record(z.unknown()),
      stats: z.record(z.unknown()),
    })
    .optional(),
});

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const Route = createFileRoute("/api/public/worker-ingest")({
  server: {
    handlers: {
      // Authenticated startup snapshot: only market metadata; no account/order data or secrets.
      GET: async ({ request }) => {
        const secret = process.env["WORKER_INGEST_SECRET"];
        if (!secret || secret.length < 24) return Response.json({ error: "WORKER_INGEST_SECRET is not configured on the website" }, { status: 503 });
        if (!timingSafeEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) return Response.json({ error: "unauthorized" }, { status: 401 });
        const requested = new URL(request.url).searchParams.getAll("market");
        if (requested.length > 0 && (requested.length !== 1 || !/^solana:(?:curve|pool):[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(requested[0]!))) {
          return Response.json({ error: "invalid market id" }, { status: 400, headers: { "cache-control": "no-store" } });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        if (requested.length === 1) {
          // Trusted worker-only, exact historical chart identity. No execution prices/reserves,
          // account data, provider credentials, or arbitrary lookup strings leave this endpoint.
          const { data, error } = await supabaseAdmin.from("markets")
            .select("id,chain,kind,address,mint,venue,quote_ccy,name,symbol,image_uri,launched_at,status,stage,total_supply,circulating_supply,migrated_to,migrated_from")
            .eq("chain", "solana").eq("id", requested[0]!).limit(1);
          if (error) return Response.json({ error: "market lookup unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
          return Response.json({ markets: data ?? [] }, { headers: { "cache-control": "no-store" } });
        }
        const { data, error } = await supabaseAdmin.from("markets").select("*").eq("chain", "solana").order("updated_at", { ascending: false }).limit(3_000);
        if (error) return Response.json({ error: "market snapshot unavailable" }, { status: 503 });
        return Response.json({ markets: data ?? [] }, { headers: { "cache-control": "no-store" } });
      },
      POST: async ({ request }) => {
        const secret = process.env["WORKER_INGEST_SECRET"];
        if (!secret || secret.length < 24) {
          return Response.json({ error: "WORKER_INGEST_SECRET is not configured on the website" }, { status: 503 });
        }
        const auth = request.headers.get("authorization") ?? "";
        if (!timingSafeEqual(auth, `Bearer ${secret}`)) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: z.infer<typeof BodySchema>;
        try {
          body = BodySchema.parse(await request.json());
        } catch (e) {
          return Response.json({ error: "invalid payload", detail: String(e).slice(0, 500) }, { status: 400 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const now = new Date().toISOString();
        const errors: string[] = [];
        const rejected: { id: string; reason: string }[] = [];

        // Dedupe by id (last wins) and reject rows whose chain+address already belongs to a different market id,
        // so one conflicting row can't fail the whole batch and be retried forever.
        const byId = new Map(body.markets.map((m) => [m.id, m]));
        const seenAddr = new Map<string, string>();
        let rows = [...byId.values()].filter((m) => {
          const k = `${m.chain}:${m.address}`, other = seenAddr.get(k);
          if (other && other !== m.id) { rejected.push({ id: m.id, reason: `address also sent as ${other}` }); return false; }
          seenAddr.set(k, m.id); return true;
        });
        if (rows.length) {
          // Chunked so the address filter stays within URL limits.
          const existing: { id: string; chain: string; address: string }[] = [];
          let lookupError: { message: string } | null = null;
          for (let i = 0; i < rows.length && !lookupError; i += 100) {
            const r = await supabaseAdmin.from("markets").select("id,chain,address").in("address", rows.slice(i, i + 100).map((m) => m.address));
            if (r.error) lookupError = r.error; else existing.push(...(r.data ?? []));
          }
          if (lookupError) errors.push(`markets lookup: ${lookupError.message}`);
          else {
            const owner = new Map(existing.map((e) => [`${e.chain}:${e.address}`, e.id]));
            rows = rows.filter((m) => {
              const o = owner.get(`${m.chain}:${m.address}`);
              if (o && o !== m.id) { rejected.push({ id: m.id, reason: `address already belongs to ${o}` }); return false; }
              return true;
            });
            if (rows.length) {
              const { error } = await supabaseAdmin.from("markets").upsert(rows.map((m) => ({ ...m, updated_at: now })) as never, { onConflict: "id" });
              if (error) errors.push(`markets: ${error.message}`);
            }
          }
        }
        if (body.reference_prices.length) {
          const { error } = await supabaseAdmin.from("reference_prices").upsert(body.reference_prices, { onConflict: "pair" });
          if (error) errors.push(`reference_prices: ${error.message}`);
        }
        if (body.heartbeat) {
          const hb = body.heartbeat;
          const { error } = await supabaseAdmin.from("worker_status").upsert(
            {
              id: hb.id,
              public_url: hb.public_url,
              status: hb.status,
              coverage: hb.coverage as never,
              stats: hb.stats as never,
              last_heartbeat_at: now,
            },
            { onConflict: "id" },
          );
          if (error) errors.push(`heartbeat: ${error.message}`);
        }
        if (errors.length) {
          console.error("worker-ingest failed", errors);
          return Response.json({ ok: false, errors }, { status: 500 });
        }
        if (rejected.length) console.warn("worker-ingest rejected markets", rejected.slice(0, 5));
        return Response.json({ ok: true, markets: body.markets.length - rejected.length, rejected });
      },
    },
  },
});
