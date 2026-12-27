import test from "node:test";
import assert from "node:assert/strict";
import { metadataUrl, publicMetadataAddress, resolveMetadataImage } from "../src/metadataImage.ts";

test("metadata accepts only HTTPS public DNS syntax; blocks literal and disguised private addresses", () => {
  for (const address of ["0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.31.2.1",
    "192.0.0.9", "192.168.0.1", "198.18.0.1", "203.0.113.1", "224.1.1.1", "255.255.255.255",
    "::1", "::ffff:169.254.169.254", "fc00::1", "fe80::1", "2001:4860:4860::8888"]) assert.equal(publicMetadataAddress(address), false, address);
  assert.equal(publicMetadataAddress("8.8.8.8"), true);
  for (const url of ["http://public.site.org/x", "https://localhost/", "https://127.1/", "https://2130706433/", "https://0x7f000001/",
    "https://[::ffff:127.0.0.1]/", "https://a.internal/x", "https://user:pass@public.site.org/", "https://public.site.org:8443/",
    "https://public.site.org./", "https://public.site.org/x#fragment", "file:///etc/passwd", "https://8.8.8.8/"]) assert.equal(metadataUrl(url), null, url);
  assert.equal(metadataUrl("https://public.site.org/a?token=xyz")?.hostname, "public.site.org");
});

test("mixed/public DNS is checked before a pinned request; unsafe hosts never reach transport", async () => {
  let calls = 0;
  assert.equal(await resolveMetadataImage("https://public.site.org/metadata", {
    resolve: async () => ["8.8.8.8", "169.254.169.254"],
    fetchPinned: async () => { calls++; return { status: 200, contentType: "image/png" }; },
  }), null);
  assert.equal(calls, 0);
  const hosts: string[] = [];
  const result = await resolveMetadataImage("https://public.site.org/metadata", {
    resolve: async host => { hosts.push(host); return host === "public.site.org" ? ["8.8.8.8"] : ["1.1.1.1"]; },
    fetchPinned: async (url, address) => {
      calls++; assert.equal(url.hostname, "public.site.org"); assert.equal(address, "8.8.8.8");
      return { status: 200, contentType: "application/json", data: Buffer.from('{"image":"https://media.site.org/p.png"}') };
    },
  });
  assert.equal(result, "https://media.site.org/p.png");
  assert.deepEqual(hosts, ["public.site.org", "media.site.org"]);
  assert.equal(calls, 1);
});

test("rejects redirects, invalid, oversized or privately resolved image URLs without fetching image", async () => {
  for (const response of [
    { status: 302, contentType: "image/png" },
    { status: 200, contentType: "text/html", data: Buffer.from('{"image":"https://media.site.org/p.png"}') },
    { status: 200, contentType: "application/json", data: Buffer.from('{"image":"https://169.254.169.254/"}') },
    { status: 200, contentType: "application/json", data: Buffer.from('{"image":"https://private.site.org/"}') },
    { status: 200, contentType: "application/json", data: Buffer.alloc(256 * 1024 + 1) },
  ]) {
    let calls = 0;
    const result = await resolveMetadataImage("https://public.site.org/metadata", {
      resolve: async host => host === "private.site.org" ? ["10.0.0.2"] : ["8.8.8.8"],
      fetchPinned: async () => { calls++; return response; },
    });
    assert.equal(result, null);
    assert.equal(calls, 1);
  }
  assert.equal(await resolveMetadataImage("https://public.site.org/image.png", {
    resolve: async () => ["8.8.8.8"], fetchPinned: async () => ({ status: 200, contentType: "image/png" }),
  }), "https://public.site.org/image.png");
});

test("metadata timeout aborts transport and returns no image", async () => {
  let aborted = false;
  assert.equal(await resolveMetadataImage("https://public.site.org/", {
    timeoutMs: 10,
    resolve: async () => ["8.8.8.8"],
    fetchPinned: async (_url, _address, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => {
      aborted = true; reject(new Error("cancelled"));
    }, { once: true })),
  }), null);
  assert.equal(aborted, true);
});
