/**
 * Search metadata is derived from one crawlable route inventory.
 * The canonical origin does not come from an untrusted Host or request header.
 */
export const ORIGIN = "https://bondfirecrypto.com";
export const BRAND = "Bondfire";

type SearchPage = {
  title: string;
  description: string;
  label: string;
  image: string;
  imageAlt: string;
};

export const searchPages = {
  "/": {
    label: "Discover",
    title: "Bondfire | Solana Meme Coin Paper Trading Simulator",
    description: "Practise Solana meme coin trading with $10,000 in virtual cash. Active Bondfire members can browse live markets, place simulated trades and track P&L.",
    image: "discover",
    imageAlt: "Bondfire: Solana meme coin paper trading with virtual cash",
  },
  "/getting-started": {
    label: "Getting started",
    title: "How to Paper Trade Solana Meme Coins | Bondfire Guide",
    description: "Learn how to choose a Solana market, place a virtual buy or sell and review P&L in Bondfire. Follow the guide to place your first practice trade.",
    image: "getting-started",
    imageAlt: "Bondfire getting started guide: make your first practice trade",
  },
  "/faq": {
    label: "FAQ",
    title: "Solana Paper Trading FAQ: Wallet, Fees & P&L | Bondfire",
    description: "Find out how Bondfire membership, virtual funds, simulated fees, saved practice accounts and paper trading P&L work. Read answers before your first trade.",
    image: "faq",
    imageAlt: "Bondfire FAQ: virtual funds, fees and practice trading P&L",
  },
  "/status": {
    label: "Market coverage",
    title: "Solana Market Coverage and Live Data Status | Bondfire",
    description: "Check Bondfire’s Solana launch and migrated-pool coverage, learn why charts may be incomplete and see when virtual orders are available. View status.",
    image: "market-coverage",
    imageAlt: "Bondfire market coverage: tracked launches and migrated pools",
  },
  "/about": {
    label: "About",
    title: "About Bondfire | Solana Paper Trading With Live Data",
    description: "See what Bondfire simulates and what it doesn’t. Learn how real Solana market data, virtual cash and practice positions saved to your account fit together.",
    image: "about",
    imageAlt: "About Bondfire: real Solana markets, simulated trades",
  },
} satisfies Record<string, SearchPage>;

export type SearchPath = keyof typeof searchPages;

const product = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": `${ORIGIN}/#brand`, name: BRAND, url: `${ORIGIN}/`, logo: `${ORIGIN}/seo/bondfire-touch.png` },
    { "@type": "WebSite", "@id": `${ORIGIN}/#website`, name: BRAND, url: `${ORIGIN}/`, publisher: { "@id": `${ORIGIN}/#brand` }, inLanguage: "en" },
    {
      "@type": "WebApplication",
      "@id": `${ORIGIN}/#paper-trading`,
      name: "Bondfire",
      url: `${ORIGIN}/`,
      description: "Members-only Solana meme coin paper trading using virtual cash and real market data. No wallet or deposit is required for practice trades.",
      applicationCategory: "FinanceApplication",
      operatingSystem: "Web browser",
      publisher: { "@id": `${ORIGIN}/#brand` },
    },
  ],
};

export function breadcrumbs(path: Exclude<SearchPath, "/">) {
  return [
    { path: "/" as const, label: searchPages["/"].label },
    { path, label: searchPages[path].label },
  ] as const;
}

export function documentHead(
  path: string,
  page: SearchPage,
  options: { noIndex?: boolean; schema?: object } = {},
) {
  const url = ORIGIN + path;
  const image = `${ORIGIN}/seo/${page.image}.png`;
  const meta = [
    { title: page.title },
    { name: "description", content: page.description },
    { property: "og:title", content: page.title },
    { property: "og:description", content: page.description },
    { property: "og:url", content: url },
    { property: "og:site_name", content: BRAND },
    { property: "og:type", content: "website" },
    { property: "og:image", content: image },
    { property: "og:image:alt", content: page.imageAlt },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: page.title },
    { name: "twitter:description", content: page.description },
    { name: "twitter:image", content: image },
    { name: "twitter:image:alt", content: page.imageAlt },
    ...(options.noIndex ? [{ name: "robots", content: "noindex, follow" }] : []),
    ...(options.schema ? [{ "script:ld+json": options.schema }] : []),
  ];
  return { meta, links: [{ rel: "canonical", href: url }] };
}

export function searchHead(path: SearchPath) {
  return documentHead(path, searchPages[path], {
    noIndex: path === "/status",
    schema: path === "/" ? product : {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: breadcrumbs(path).map(({ path: href, label }, index) => ({
        "@type": "ListItem", position: index + 1, name: label, item: ORIGIN + href,
      })),
    },
  });
}

const utilityPages = {
  "/auth": {
    label: "Sign in",
    title: "Sign In to Your Bondfire Paper Trading Account",
    description: "Sign in to your Bondfire account. Markets, charts and paper trading with virtual cash need an active membership.",
    image: "sign-in",
    imageAlt: "Sign in to your Bondfire account",
  },
  "/portfolio": {
    label: "Portfolio",
    title: "Your Paper Trading Portfolio and P&L | Bondfire",
    description: "Review virtual cash, simulated fills, open positions and realised or unrealised P&L in your Bondfire practice portfolio.",
    image: "portfolio",
    imageAlt: "Bondfire practice portfolio: positions, virtual cash and P&L",
  },
} satisfies Record<string, SearchPage>;

export function utilityHead(path: keyof typeof utilityPages) {
  return documentHead(path, utilityPages[path], { noIndex: true });
}

export function marketHead(marketId: string) {
  return documentHead(`/m/${encodeURIComponent(marketId)}`, {
    label: "Market",
    title: "Solana Meme Coin Chart and Practice Trade | Bondfire",
    description: "Open a Solana market chart and review swap activity. Place a virtual buy or sell when a fresh quote is available. No real order is sent.",
    image: "market",
    imageAlt: "Bondfire Solana chart and simulated trade ticket",
  }, { noIndex: true });
}

// Keep existing Solana namespace IDs and pool routes in use. A well-formed but
// unavailable market must not turn into a 404 merely because its feed is cold.
export function hasMarketNamespace(marketId: string) {
  return /^solana:[a-z][a-z0-9-]*:[^:/\s]+$/u.test(marketId);
}

export function sitemapXml() {
  const rows = Object.keys(searchPages).filter((path) => path !== "/status").map((path) => `  <url><loc>${ORIGIN}${path}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
}
