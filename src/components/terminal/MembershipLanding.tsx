import { Link } from "@tanstack/react-router";
import { ArrowDownRight, ArrowRight, CandlestickChart, Check, ChartNoAxesCombined, LockKeyhole, Radar, ShieldCheck } from "lucide-react";
import { formatPlanPrice } from "@/lib/billing/core";
import type { MembershipState } from "@/hooks/use-membership";

const features = [
  { number: "01", icon: Radar, title: "Find the next move", text: "Explore new pairs, bonding curves and migrated Solana markets as activity unfolds." },
  { number: "02", icon: CandlestickChart, title: "Make your execution count", text: "Practise buys and sells on real market data. Study your entries and exits without a real order." },
  { number: "03", icon: ChartNoAxesCombined, title: "Know your numbers", text: "Track your positions, trade history and P&L. Learn from your decisions, not from losing real funds." },
] as const;

/** Public entry only. No price requests, market lists, terminal mounts or account-storage reads. */
export function MembershipLanding({ state, onRetry }: { state: Exclude<MembershipState, "active">; onRetry: () => void }) {
  const signedIn = state === "none" || state === "lapsed";
  const cta = state === "lapsed" ? "Manage membership" : signedIn ? "Unlock Bondfire" : "Get full access";
  return (
    <div className="min-h-dvh bg-[#080b0b] text-[#f0f3ef] selection:bg-primary selection:text-primary-foreground">
      <a href="#bondfire-main" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded focus:bg-background focus:px-4 focus:py-3">Skip to main content</a>
      <div className="mx-auto max-w-[1320px] px-5 sm:px-9 lg:px-14">
        <header className="flex min-h-[77px] items-center justify-between gap-3 border-b border-white/10 py-3">
          <Link to="/" aria-label="Bondfire home" className="flex items-center gap-2.5 font-semibold tracking-[-0.04em] text-[23px]">
            <img src="/seo/bondfire-icon.svg" alt="" width="35" height="35" className="size-[35px]" />bondfire<span className="-ml-2 text-primary">.</span>
          </Link>
          <nav aria-label="Main navigation" className="flex items-center gap-2 sm:gap-6">
            <Link to="/getting-started" className="hidden text-sm text-[#a6adac] hover:text-white sm:inline-flex">How it works</Link>
            <Link to="/faq" className="hidden text-sm text-[#a6adac] hover:text-white sm:inline-flex">FAQ</Link>
            {signedIn ? <Link to="/membership" className="flex min-h-11 items-center rounded-md border border-white/15 px-3 text-sm font-medium hover:border-primary/70 sm:px-4">My account</Link>
              : <Link to="/auth" className="flex min-h-11 items-center rounded-md border border-white/15 px-3 text-sm font-medium hover:border-primary/70 sm:px-4">Sign in <ArrowRight aria-hidden className="ml-2 size-4" /></Link>}
          </nav>
        </header>
        <main id="bondfire-main" tabIndex={-1}>
          <section aria-labelledby="landing-title" className="relative grid items-center gap-9 overflow-hidden py-10 sm:gap-12 sm:py-16 lg:grid-cols-[1.15fr_0.85fr] lg:gap-16 lg:py-24">
            <div className="pointer-events-none absolute -right-32 top-4 h-[450px] w-[650px] opacity-[0.07] [background-image:linear-gradient(#b7f44a_1px,transparent_1px),linear-gradient(90deg,#b7f44a_1px,transparent_1px)] [background-size:42px_42px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_70%)]" aria-hidden="true" />
            <div className="relative z-10 min-w-0">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/[0.055] px-3 py-1.5 font-mono text-[10px] tracking-[0.14em] text-primary sm:mb-7 sm:text-xs"><span aria-hidden="true" className="size-1.5 rounded-full bg-primary" /> SOLANA · PAPER TRADING</div>
              <h1 id="landing-title" className="max-w-[660px] text-[clamp(2.35rem,7.8vw,5.3rem)] font-semibold leading-[0.98] tracking-[-0.075em]">Trade the market.<br /><span className="text-[#b7f44a]">Train your instinct.</span></h1>
              <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-[#a9b2ad] sm:mt-7 sm:text-xl">A premium meme coin practice terminal. Discover live Solana markets, test your execution and track your P&L with <strong className="font-medium text-white">$10,000 in virtual cash.</strong></p>
              <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-[#b5beba] sm:mt-8 sm:text-sm">
                <span className="flex items-center gap-1.5"><ShieldCheck aria-hidden className="size-4 text-primary" /> No wallet</span>
                <span className="flex items-center gap-1.5"><Check aria-hidden className="size-4 text-primary" /> No crypto deposits</span>
                <span className="flex items-center gap-1.5"><Check aria-hidden className="size-4 text-primary" /> No real trades</span>
              </div>
              <Link to="/membership" className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-md border border-primary/35 bg-primary/[0.06] px-4 text-sm font-semibold text-primary hover:border-primary sm:hidden">Join Bondfire <ArrowRight aria-hidden className="size-4" /></Link>
              <a href="#access" className="mt-7 hidden min-h-12 w-fit items-center gap-2 rounded-md border border-white/15 px-4 text-sm font-semibold text-[#e5eae5] hover:border-primary/50 sm:inline-flex">Explore membership <ArrowDownRight aria-hidden className="size-4 text-primary" /></a>
            </div>
            <section id="access" aria-labelledby="access-title" className="relative z-10 min-w-0 overflow-hidden rounded-xl border border-[#303b32] bg-[#101615] p-5 shadow-[0_0_70px_-40px_#b7f44a] sm:p-8">
              <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-16 size-56 rounded-full border border-primary/10 shadow-[0_0_0_24px_#b7f44a06,0_0_0_52px_#b7f44a04,0_0_0_80px_#b7f44a03]" />
              <header className="relative flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-mono text-[10px] tracking-[0.13em] text-primary"><LockKeyhole aria-hidden className="size-3.5" /> MEMBERS ONLY</span>
                <span className="rounded-sm border border-white/10 px-2 py-1 font-mono text-[10px] text-[#a9b2ad]">01 / ACCESS</span>
              </header>
              <h2 id="access-title" className="relative mt-5 text-2xl font-semibold tracking-tight sm:mt-6 sm:text-3xl">Bondfire membership</h2>
              <p className="relative mt-1.5 text-sm leading-relaxed text-[#a9b2ad]">Everything you need to practise on real market data, in one terminal.</p>
              <div className="relative mt-5 flex flex-wrap items-baseline gap-x-5 gap-y-2 border-y border-white/10 py-4 sm:py-6">
                <div><p className="text-[11px] font-medium text-[#a9b2ad]">United Kingdom</p><div className="mt-1 flex items-baseline gap-1"><span className="text-3xl font-semibold tracking-tight sm:text-4xl">{formatPlanPrice("gbp")}</span><span className="text-xs text-[#a9b2ad]">/month</span></div></div>
                <div><p className="text-[11px] font-medium text-[#a9b2ad]">Elsewhere</p><div className="mt-1 flex items-baseline gap-1"><span className="text-3xl font-semibold tracking-tight sm:text-4xl">{formatPlanPrice("usd")}</span><span className="text-xs text-[#a9b2ad]">/month</span></div></div>
              </div>
              <ul className="relative mt-5 grid gap-2.5 text-sm text-[#d6ded7]">
                {['Real market discovery and charts','Simulated buys and sells','Account-saved portfolio and trade history','P&L tracking and shareable cards'].map(item => <li key={item} className="flex items-start gap-2.5"><Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />{item}</li>)}
              </ul>
              <Link to="/membership" className="relative mt-6 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-md bg-primary px-4 text-base font-bold text-primary-foreground shadow-[0_7px_24px_-15px_#b7f44a] transition-colors hover:bg-[#d0ff81]">{cta}<ArrowRight aria-hidden className="size-[18px]" /></Link>
              {state === "error" && <p role="status" className="mt-3 text-sm text-[#c9d0cb]">We couldn’t confirm your membership. <button type="button" className="min-h-11 text-primary underline" onClick={onRetry}>Try again</button></p>}
              {state === "lapsed" && <p role="status" className="mt-3 text-sm text-[#c9d0cb]">Your membership is inactive. Your practice records are saved.</p>}
              {state === "loading" && <p role="status" className="mt-3 text-xs text-[#a9b2ad]">Checking your account…</p>}
              <p className="mt-3 text-center text-[11px] leading-relaxed text-[#a9b2ad]">Renews monthly until cancelled. No free trial.</p>
            </section>
          </section>
          <section aria-labelledby="features-title" className="border-t border-white/10 py-8 sm:py-12 lg:py-16">
            <div className="mb-5 flex items-end justify-between gap-3 sm:mb-8"><div><p className="font-mono text-[10px] tracking-[0.16em] text-primary">THE PRACTICE TERMINAL</p><h2 id="features-title" className="mt-2 text-2xl font-semibold tracking-tight sm:text-4xl">Discover. Execute. Review.</h2></div><span aria-hidden="true" className="hidden font-mono text-xs text-[#8d9a92] sm:block">SOLANA / TRAINING MODE</span></div>
            <div className="grid gap-3 md:grid-cols-3">
              {features.map(({ icon: Icon, number, title, text }) => <article key={number} className="group rounded-lg border border-[#28332c] bg-[#101513] p-5 sm:p-6"><div className="flex items-center justify-between"><span className="grid size-11 place-items-center rounded-md border border-primary/20 bg-primary/[0.06] text-primary"><Icon aria-hidden className="size-5" /></span><span aria-hidden className="font-mono text-xs text-[#87928b]">/{number}</span></div><h3 className="mt-5 text-lg font-semibold tracking-tight">{title}</h3><p className="mt-2 text-sm leading-relaxed text-[#a9b2ad]">{text}</p></article>)}
            </div>
          </section>
          <section className="flex flex-wrap items-center justify-between gap-5 border-t border-white/10 py-9" aria-label="About paper trading"><div className="max-w-[650px]"><h2 className="text-xl font-semibold tracking-tight">The market is real. The funds aren’t.</h2><p className="mt-2 text-sm leading-relaxed text-[#a9b2ad]">Bondfire is educational simulation software, not a broker or an exchange. Virtual cash has no cash value and cannot be withdrawn. Market data availability varies. No financial advice or promise of profit.</p></div><Link to="/faq" className="flex min-h-11 items-center gap-1.5 rounded-md border border-white/15 px-4 text-sm font-medium hover:border-primary/60">Read the FAQ <ArrowRight aria-hidden className="size-4" /></Link></section>
        </main>
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 py-6 text-xs text-[#a9b2ad]"><span>Bondfire · Solana paper trading</span><nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2"><Link to="/about" className="hover:text-white">About</Link><Link to="/getting-started" className="hover:text-white">Getting started</Link><Link to="/faq" className="hover:text-white">FAQ</Link><Link to="/membership" className="hover:text-white">Membership</Link></nav></footer>
      </div>
    </div>
  );
}
