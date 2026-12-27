import { createFileRoute, Link } from "@tanstack/react-router";
import { articleLink, GuidePage, GuideSection } from "@/components/seo/GuidePage";
import { searchHead } from "@/lib/seo";

export const Route = createFileRoute("/faq")({
  head: () => searchHead("/faq"),
  component: Questions,
});

function Questions() {
  return (
    <GuidePage path="/faq" title="Solana paper trading FAQ"
      intro="Answers about virtual funds, simulated costs, portfolio storage and what to expect when live prices are unavailable.">
      <GuideSection heading="Do I need a wallet, deposit or sign-in?"><p>No wallet or deposit. You do need to sign in and hold an active Bondfire membership to open the app. Your practice account starts with $10,000 in virtual cash, which you cannot deposit, withdraw or send.</p></GuideSection>
      <GuideSection heading="Is there a fee for a paper trade?"><p>Bondfire models a 1% virtual fee on each practice buy or sell, rounded to the nearest cent. It comes out of the virtual account, not your bank account or wallet.</p></GuideSection>
      <GuideSection heading="Where are my practice trades saved?"><p>Practice positions and fills are saved to your Bondfire account. Practice trades made in a browser before membership stay in that browser, are shown separately in the portfolio and are not copied into your account. Older signed-in paper history is also separate.</p></GuideSection>
      <GuideSection heading="Why can I see a chart but not place an order?"><p>Charts can display when an eligible current execution quote is unavailable. Bondfire does not fill paper orders from an old or unverified price. Check <Link to="/status" className={articleLink}>market coverage</Link> and try again after a fresh quote arrives.</p></GuideSection>
      <GuideSection heading="Why does a chart have gaps?"><p>There may have been no trades in an interval, or Bondfire may not have the relevant history. A blank interval alone does not tell you which. Coverage varies by market.</p></GuideSection>
      <GuideSection heading="Can I share my practice P&L?"><p>Tap a profit or loss amount in Portfolio or Trade to open a Bondfire card. Pick a backdrop and save the PNG. The result is simulated, and choosing a backdrop photo does not upload it.</p></GuideSection>
    </GuidePage>
  );
}
