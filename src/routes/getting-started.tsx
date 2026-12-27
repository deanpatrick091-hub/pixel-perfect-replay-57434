import { createFileRoute, Link } from "@tanstack/react-router";
import { articleLink, GuidePage, GuideSection } from "@/components/seo/GuidePage";
import { searchHead } from "@/lib/seo";

export const Route = createFileRoute("/getting-started")({
  head: () => searchHead("/getting-started"),
  component: GettingStarted,
});

function GettingStarted() {
  return (
    <GuidePage path="/getting-started" title="How to paper trade Solana meme coins"
      intro="Bondfire pairs real Solana market data with a simulated account. Bondfire is members only: sign in and start a membership, then begin with $10,000 in virtual cash. No wallet or deposit is required.">
      <GuideSection heading="1. Pick the exact market">
        <p>Open <Link to="/" className={articleLink}>Discover</Link> to browse new pairs and migrated pools. If several coins share a name, search by mint or pool address instead. A token’s mint identifies the token; its pool identifies the market you are viewing.</p>
      </GuideSection>
      <GuideSection heading="2. Place a virtual buy">
        <p>Open the token, go to Trade and choose a virtual USD amount. Review the quote before confirming. If a fresh price is unavailable, wait for a new quote. A practice fill does not send a transaction or affect the live market.</p>
      </GuideSection>
      <GuideSection heading="3. Sell and review the result">
        <p>Sell some or all of your virtual position, then open your <Link to="/portfolio" className={articleLink}>practice portfolio</Link> to check cash, fills and P&L. Open P&L estimates the value of remaining holdings. Realised P&L is from completed sells and includes simulated fees.</p>
      </GuideSection>
      <GuideSection heading="What the chart and P&L measure">
        <p>Market candles show market activity, not your practice orders. Bondfire can mark paper fills in its native chart where the corresponding candle is available. When a fresh valuation is unavailable, the portfolio can label an estimate using the last fill instead.</p>
        <p>See <Link to="/status" className={articleLink}>market coverage</Link> for chart and quote limitations.</p>
      </GuideSection>
    </GuidePage>
  );
}
