import type { ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useFeed } from "@/lib/feed/client";
import { StatusDot } from "@/components/terminal/bits";
import { fmtAge } from "@/lib/format";

export const Route = createFileRoute("/status")({
  head: () => ({
    meta: [
      { title: "Coverage & feed status — bondfire" },
      { name: "description", content: "Which Solana launchpads and pools are live, and the health of the market data feed." },
      { property: "og:title", content: "Market coverage — bondfire" },
      { property: "og:description", content: "Supported markets and the status of market data." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Status,
});

function Status() {
  const feed = useFeed();
  const ws = useQuery({
    queryKey: ["worker-status"],
    refetchInterval: 10_000,
    queryFn: async () => (await supabase.from("worker_status").select("*").order("last_heartbeat_at", { ascending: false }).limit(1).maybeSingle()).data,
  });
  const hb = ws.data;
  const stats = (hb?.stats ?? {}) as Record<string, any>;


  return (
    <div className="scroll-thin h-full overflow-y-auto p-3">
      <div className="mx-auto max-w-4xl space-y-3">
        <div className="panel p-4">
          <div className="mb-2 flex items-center gap-3"><h1 className="text-sm font-semibold">Feed status</h1><StatusDot status={feed.status} lastAt={feed.lastMessageAt} kind={feed.setupKind} /></div>
          {!hb ? (
            <p className="text-sm text-muted-foreground">
              {feed.setupKind === "waking" || feed.status === "checking" ? "Loading market data…" : "Market data is currently unavailable."}
            </p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs md:grid-cols-4">
              <Item k="Last check-in" v={`${fmtAge(new Date(hb.last_heartbeat_at).getTime())} ago`} />
              <Item k="Last event" v={stats["feed"]?.lastEventAt ? `${fmtAge(stats["feed"].lastEventAt)} ago` : "—"} />
              <Item k="Launches seen" v={stats["feed"]?.launches ?? "—"} />
              <Item k="Migrations seen" v={stats["feed"]?.migrations ?? "—"} />
              <Item k="Tracked markets" v={stats["trackedMarkets"] ?? "—"} />
              <Item k="SOL/USD" v={stats["solUsd"]?.price ? `$${stats["solUsd"].price}` : "unavailable"} />
              <Item k="Last page update" v={feed.lastMessageAt ? `${fmtAge(feed.lastMessageAt)} ago` : "—"} />
            </dl>
          )}
        </div>

        <div className="panel p-4">
          <h2 className="mb-2 text-sm font-semibold">Coverage</h2>
          <p className="text-xs text-muted-foreground">
            Discover shows tracked Solana launches and migrated pools. Chart history and virtual order availability can vary by market.
          </p>
        </div>
      </div>
    </div>
  );
}

const Item = ({ k, v }: { k: string; v: ReactNode }) => (
  <div className="flex justify-between gap-2 border-b border-border/30 py-0.5"><dt className="text-muted-foreground">{k}</dt><dd className="num">{v}</dd></div>
);
