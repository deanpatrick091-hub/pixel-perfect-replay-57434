import { createFileRoute, Link } from "@tanstack/react-router";
import { articleLink, GuidePage, GuideSection } from "@/components/seo/GuidePage";
import { searchHead } from "@/lib/seo";

export const Route = createFileRoute("/about")({
  head: () => searchHead("/about"),
  component: About,
});

function About() {
  return (
    <GuidePage path="/about" title="About Bondfire"
      intro="Bondfire is a Solana paper trading platform for practising on meme coin markets without putting money into a trade.">
      <GuideSection heading="Real markets, simulated trades"><p>Bondfire displays tracked Solana launches and pools. You choose your own market and make practice buys and sells with virtual cash. No practice order moves funds or sends a blockchain transaction.</p></GuideSection>
      <GuideSection heading="Where your practice account lives"><p>Bondfire is members only. Your simulated positions, fills and balance are kept with your Bondfire account. It isn’t a bank or exchange account. Visit the <Link to="/faq" className={articleLink}>FAQ</Link> for storage and fee details.</p></GuideSection>
      <GuideSection heading="What the simulation can’t show"><p>Real orders may get different prices, take longer to fill or fail altogether. Thin liquidity, fees and missing data affect what you see. Practice results don’t predict returns, and the platform does not provide investment advice.</p></GuideSection>
    </GuidePage>
  );
}
