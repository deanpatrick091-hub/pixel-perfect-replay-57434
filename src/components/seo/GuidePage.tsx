import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { breadcrumbs, type SearchPath } from "@/lib/seo";

export function GuideBreadcrumbs({ path }: { path: Exclude<SearchPath, "/"> }) {
  const [home, here] = breadcrumbs(path);
  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-2">
        <li><Link to={home.path} className="underline underline-offset-4">{home.label}</Link></li>
        <li aria-hidden="true">/</li>
        <li aria-current="page">{here.label}</li>
      </ol>
    </nav>
  );
}

export function GuideLinks() {
  return (
    <nav aria-label="Paper trading resources" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <Link to="/getting-started" className="underline underline-offset-4">Getting started</Link>
      <Link to="/faq" className="underline underline-offset-4">FAQ</Link>
      <Link to="/status" className="underline underline-offset-4">Market coverage</Link>
      <Link to="/about" className="underline underline-offset-4">About Bondfire</Link>
    </nav>
  );
}

export function GuidePage({ path, title, intro, children }: {
  path: Exclude<SearchPath, "/">;
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <div className="scroll-thin h-full overflow-y-auto px-4 py-6 sm:px-6 sm:py-9">
      <article className="mx-auto max-w-3xl">
        <GuideBreadcrumbs path={path} />
        <header className="border-b border-border pb-6">
          <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Bondfire practice</p>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="mt-3 max-w-2xl text-base leading-relaxed text-muted-foreground">{intro}</p>
        </header>
        <div className="space-y-7 py-7 text-sm leading-relaxed sm:text-base">{children}</div>
        <footer className="space-y-4 border-t border-border py-5">
          <Link to="/" className="inline-flex min-h-11 items-center rounded border border-border bg-surface px-4 text-sm font-semibold hover:bg-surface-2 focus-visible:outline focus-visible:outline-2">Open live markets</Link>
          <GuideLinks />
        </footer>
      </article>
    </div>
  );
}

export function GuideSection({ heading, children }: { heading: string; children: ReactNode }) {
  return <section className="space-y-2"><h2 className="text-lg font-semibold">{heading}</h2>{children}</section>;
}

export const articleLink = "underline underline-offset-4 hover:text-foreground focus-visible:outline focus-visible:outline-2";
