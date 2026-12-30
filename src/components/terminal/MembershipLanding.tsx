import { Link } from "@tanstack/react-router";
import { ArrowDownRight, ArrowRight, Check, ChevronDown, Menu } from "lucide-react";
import { formatPlanPrice } from "@/lib/billing/core";
import type { MembershipState } from "@/hooks/use-membership";
import { CinematicDemo } from "@/components/landing/CinematicDemo";
import { FeatureSequence } from "@/components/landing/FeatureSequence";
import "./membership-landing.css";

const benefits = [
  "Live Solana market data and charts",
  "Simulated buying and selling",
  "Account-saved portfolio and trade history",
  "Real-time simulated P&L and sharing cards",
  "All available trading tools",
] as const;

const faq = [
  ["What is Bondfire?", "Bondfire is a Solana meme coin paper-trading simulator. Practise using real market information and virtual trading funds."],
  ["Is any real money used for trading?", "No. You start with virtual cash. Subscription fees are real payments for software access, not trading deposits."],
  ["Does Bondfire use real market data?", "Yes. The terminal follows real market information where available. Data coverage, freshness and prices may vary."],
  ["Can I withdraw simulated profits?", "No. Virtual funds and simulated profits have no cash value and cannot be withdrawn."],
  ["Is Bondfire suitable for beginners?", "Yes. It is an educational practice environment, not a recommendation to trade. Learn the controls and risks before making decisions involving real money."],
  ["How much does Bondfire cost?", "£5 per month in the UK, or $6 USD per month elsewhere where membership is supported. Billing renews monthly until cancelled."],
  ["How do I cancel my subscription?", <>Manage or cancel through your <Link to="/membership">membership page</Link> and the Stripe billing portal. Contact support for cancellation or billing questions.</>],
  ["Can I request a refund?", <>Yes. Cancellation and refund rights may apply. <a href="mailto:mixllzwos@gmail.com">Contact Bondfire support</a> for a refund request.</>],
  ["Does Bondfire work on mobile?", "Yes. You can use Bondfire in a mobile browser, with charts, trading controls and portfolio views."],
  ["How do I contact support?", <>Email <a href="mailto:mixllzwos@gmail.com">Bondfire support</a> for account access, membership, billing or privacy enquiries.</>],
] as const;

function Logo({large=false}:{large?:boolean}) {
  return <span className={large?"bf-logo bf-logo-large":"bf-logo"} aria-hidden="true"><img src="/seo/bondfire-silver-mark.svg" alt="" width={large?66:42} height={large?66:42}/></span>;
}

/** Public entrance only. Synthetic, explicitly labelled demo never calls or mounts protected feeds. */
export function MembershipLanding({ state, onRetry }: { state: Exclude<MembershipState, "active">; onRetry: () => void }) {
  const signedIn = state === "none" || state === "lapsed";
  const cta = state === "lapsed" ? "Manage membership" : signedIn ? "Unlock Bondfire" : "Get full access";
  return (
    <div className="bf-landing">
      <a href="#bondfire-main" className="bf-skip">Skip to main content</a>
      <header className="bf-nav">
        <div className="bf-nav-inner bf-page">
          <Link to="/" aria-label="Bondfire home" className="bf-brand"><Logo/><span>bondfire</span></Link>
          <nav className="bf-nav-links" aria-label="Main navigation">
            <a href="#features">Features</a><a href="#access">Pricing</a><a href="#faq">FAQ</a>
          </nav>
          <div className="bf-nav-actions">
            {signedIn?<Link to="/membership" className="bf-nav-signin">My account</Link>:<Link to="/auth" className="bf-nav-signin">Sign in</Link>}
            <Link to="/membership" className="bf-nav-cta">Get started <ArrowRight size={14} aria-hidden/></Link>
            <details className="bf-mobile-menu"><summary aria-label="Open navigation"><Menu size={20} aria-hidden/></summary><nav aria-label="Mobile navigation" onClick={event=>event.currentTarget.closest("details")?.removeAttribute("open")}><a href="#features">Features</a><a href="#access">Pricing</a><a href="#faq">FAQ</a></nav></details>
          </div>
        </div>
      </header>
      <main id="bondfire-main" tabIndex={-1}>
        <section className="bf-hero bf-page" aria-labelledby="landing-title">
          <div className="bf-hero-copy">
            <p className="bf-kicker"><span className="bf-kicker-rule" aria-hidden="true"/> SOLANA PAPER TRADING</p>
            <h1 id="landing-title">Master the market.<br/><span className="bf-silver-text">Before risking real money.</span></h1>
            <p className="bf-hero-lede">Practise Solana meme coin trading with real market data and simulated funds.</p>
            <div className="bf-hero-actions">
              <Link to="/membership" className="bf-button bf-primary">Start practising <ArrowRight size={19} aria-hidden/></Link>
              <a href="#features" className="bf-button bf-secondary">See how it works <ArrowDownRight size={17} aria-hidden/></a>
            </div>
            <p className="bf-hero-note">Start with $10,000 in virtual cash. Subscription fees apply.</p>
          </div>
          <div className="bf-hero-visual"><CinematicDemo/></div>
          <div className="bf-hero-bottom" aria-hidden="true"><span>01 — 06 / THE SIMULATION</span><span className="bf-hero-line"/><span>SCROLL TO EXPLORE ↓</span></div>
        </section>

        <FeatureSequence/>

        <section id="access" className="bf-pricing bf-page" aria-labelledby="access-title">
          <div className="bf-pricing-copy">
            <p className="bf-kicker">MEMBERSHIP</p>
            <h2 id="access-title">One subscription.<br/><span className="bf-silver-text">Full access.</span></h2>
            <p>Everything you need to practise on real markets, save your trades and study your performance.</p>
            <p className="bf-small">No real trades. No wallet. No crypto deposits.</p>
          </div>
          <div className="bf-price-panel">
            <div className="bf-plan-label"><Logo/><span>Bondfire membership</span></div>
            <div className="bf-prices">
              <div><span className="bf-cost">{formatPlanPrice("gbp")}</span><span className="bf-per">/month</span><p>United Kingdom · GBP</p></div>
              <div><span className="bf-cost">{formatPlanPrice("usd")}</span><span className="bf-per">/month</span><p>Elsewhere · USD</p></div>
            </div>
            <ul className="bf-benefits">{benefits.map(item=><li key={item}><Check size={15} aria-hidden/>{item}</li>)}</ul>
            <Link to="/membership" className="bf-button bf-primary bf-price-button">{cta}<ArrowRight size={18} aria-hidden/></Link>
            <p className="bf-price-terms">Renews monthly until cancelled. No free trial. <Link to="/membership">Billing and cancellation</Link></p>
            {state === "error" && <p role="status" className="bf-status">We couldn’t confirm your membership. <button type="button" onClick={onRetry}>Try again</button></p>}
            {state === "lapsed" && <p role="status" className="bf-status">Your membership is inactive. Your practice records are saved.</p>}
            {state === "loading" && <p role="status" className="bf-status">Checking your account…</p>}
          </div>
        </section>

        <section className="bf-faq bf-page" id="faq" aria-labelledby="faq-title">
          <div><p className="bf-kicker">GOOD TO KNOW</p><h2 id="faq-title">A few things<br/><span className="bf-silver-text">before you start.</span></h2></div>
          <div className="bf-faq-list">
            {faq.map(([question,answer])=><details key={question}><summary><span>{question}</span><ChevronDown size={18} aria-hidden/></summary><div className="bf-faq-answer">{answer}</div></details>)}
          </div>
        </section>

        <section className="bf-closing" aria-labelledby="closing-title">
          <div className="bf-closing-chart" aria-hidden="true">
            <svg viewBox="0 0 1000 260" preserveAspectRatio="xMidYMid slice">
              <defs><linearGradient id="bf-close-fade"><stop stopColor="#5a5a5a"/><stop offset=".62" stopColor="#a0a0a0"/><stop offset="1" stopColor="#e5e5e5"/></linearGradient></defs>
              {Array.from({length:43},(_,i)=>{const x=i*25,y=Math.round(225-i*3.6+Math.sin(i*.9)*23+Math.sin(i*.23)*40),h=9+(i*7%36);return <g key={i}><line x1={x} y1={y-18} x2={x} y2={y+h+17} stroke="#646464"/><rect x={x-5} y={y} width="10" height={h} fill={i%3===0?"#333":"url(#bf-close-fade)"} stroke="#585858"/></g>;})}
            </svg>
          </div>
          <div className="bf-closing-content bf-page">
            <Logo large/><h2 id="closing-title">Make your mistakes here.</h2>
            <p>Practise, review and refine with simulated funds, not real trading capital.</p>
            <Link to="/membership" className="bf-button bf-primary">Start practising <ArrowRight size={18} aria-hidden/></Link>
          </div>
        </section>
      </main>

      <footer className="bf-footer bf-page">
        <div className="bf-footer-top">
          <div className="bf-footer-brand"><Link to="/" className="bf-brand" aria-label="Bondfire home"><Logo/><span>bondfire</span></Link><p>Solana paper trading.</p></div>
          <nav aria-label="Product"><h3>Product</h3><a href="#features">Features</a><a href="#access">Pricing</a><a href="#faq">FAQ</a><Link to="/auth">Sign in</Link></nav>
          <nav aria-label="Information"><h3>Information</h3><Link to="/about">About and trading risks</Link><Link to="/getting-started">Getting started</Link><Link to="/faq">Market and account FAQ</Link></nav>
          <nav aria-label="Support"><h3>Support</h3><a href="mailto:mixllzwos@gmail.com">Contact support</a><Link to="/membership">Manage subscription</Link></nav>
        </div>
        <div className="bf-footer-bottom"><p>© {new Date().getUTCFullYear()} Dean Patrick trading as Bondfire.</p><p>All trading activity on Bondfire is simulated. No real trading funds are involved. Subscription fees apply. Simulated performance does not guarantee future results.</p></div>
      </footer>
    </div>
  );
}
