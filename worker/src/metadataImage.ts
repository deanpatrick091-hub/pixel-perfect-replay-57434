import { Resolver } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { request } from "node:https";
import { checkServerIdentity } from "node:tls";

const forbidden = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) forbidden.addSubnet(prefix, bits, "ipv4");

// IPv6 is deliberately not used for this optional fetch. This rejects mapped IPv4, link-local,
// ULA, loopback and all other IPv6; it never relies on a second DNS lookup or an IPv6 fallback.
export function publicMetadataAddress(address: string) {
  return isIP(address) === 4 && !forbidden.check(address, "ipv4");
}

export function metadataUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    const h = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || isIP(h) ||
        h.length > 253 || !h.includes(".") || !h.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|arpa|invalid|test|example|onion)$/i.test(h)) return null;
    return url;
  } catch { return null; }
}

type MetadataReply = { status: number; contentType: string; data?: Buffer };
type MetadataDeps = {
  resolve?: (host: string, signal: AbortSignal) => Promise<string[]>;
  fetchPinned?: (url: URL, address: string, signal: AbortSignal) => Promise<MetadataReply>;
  timeoutMs?: number;
};

/** DNS resolver is scoped and cancelable, with no untrusted attempt to access local resolver hosts. */
async function resolveIPv4(host: string, signal: AbortSignal): Promise<string[]> {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });
  try { return await resolver.resolve4(host); }
  finally { signal.removeEventListener("abort", cancel); }
}

const MAX_METADATA_BYTES = 256 * 1024;
function fetchPinned(url: URL, address: string, signal: AbortSignal): Promise<MetadataReply> {
  if (!publicMetadataAddress(address) || !metadataUrl(url.href)) return Promise.reject(new Error("metadata address denied"));
  return new Promise((resolve, reject) => {
    // Connect directly to the validated IP. Preserve the original DNS hostname for HTTP Host,
    // TLS SNI and certificate identity. No redirects, auth, proxy, pooled socket or second lookup.
    const req = request({
      method: "GET", hostname: address, port: 443, path: url.pathname + url.search,
      servername: url.hostname, rejectUnauthorized: true, agent: false, family: 4, signal,
      checkServerIdentity: (_host, cert) => checkServerIdentity(url.hostname, cert),
      headers: { host: url.hostname, accept: "application/json, application/*+json, image/*" },
    }, res => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      // Never download image bodies, follow redirects, or parse unbounded/unsupported content.
      if (status !== 200 || !/^(?:application\/(?:json|[-+.\w]+\+json))$/.test(contentType)) {
        resolve({ status, contentType }); res.destroy(); return;
      }
      const size = Number(res.headers["content-length"]);
      if (Number.isFinite(size) && size > MAX_METADATA_BYTES) { reject(new Error("metadata response too large")); res.destroy(); return; }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_METADATA_BYTES) { reject(new Error("metadata response too large")); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => resolve({ status, contentType, data: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function resolveMetadataImage(raw: unknown, deps: MetadataDeps = {}): Promise<string | null> {
  const url = metadataUrl(raw);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 4000);
  const resolve = deps.resolve ?? resolveIPv4;
  async function pinnedAddress(target: URL) {
    controller.signal.throwIfAborted();
    const addresses = await resolve(target.hostname, controller.signal);
    controller.signal.throwIfAborted();
    // Deny mixed safe/unsafe DNS answers, not merely pick the first apparently public address.
    return addresses.length && addresses.every(publicMetadataAddress) ? addresses[0] : null;
  }
  try {
    const address = await pinnedAddress(url);
    if (!address) return null;
    const result = await (deps.fetchPinned ?? fetchPinned)(url, address, controller.signal);
    controller.signal.throwIfAborted();
    if (result.status !== 200) return null;
    if (result.contentType.startsWith("image/")) return url.href;
    if (!result.data || result.data.length > MAX_METADATA_BYTES || !/^application\/(?:json|[-+.\w]+\+json)$/.test(result.contentType)) return null;
    const image = metadataUrl((JSON.parse(result.data.toString("utf8")) as { image?: unknown }).image);
    // Validate the image hostname without fetching the image server-side.
    return image && await pinnedAddress(image) ? image.href : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}
