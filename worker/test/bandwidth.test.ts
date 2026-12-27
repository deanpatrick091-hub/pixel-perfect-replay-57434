import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { Socket } from "node:net";
import { gunzipSync } from "node:zlib";
import { WebSocket } from "ws";
import { config } from "../src/config.ts";
import { Store, type Market } from "../src/store.ts";
import { startServer } from "../src/server.ts";
import { ACCESS_PROTOCOL } from "../src/memberAccess.ts";

const key = "fixture-key-never-production-secret-123";
const origin = "https://fixture.invalid";
function token() {
  const iat = Math.floor(Date.now() / 1000);
  const raw = Buffer.from(JSON.stringify({ sub: "member", aud: "bondfire-market-worker", iat, exp: iat + 120, nonce: "fixture" })).toString("base64url");
  return raw + "." + createHmac("sha256", key).update(raw).digest("base64url");
}

function addRows(store: Store, count: number) {
  for (let i = 0; i < count; i++) {
    const address = ("market" + i).padEnd(44, "x");
    const row: Market = {
      id: "solana:curve:" + address, chain: "solana", kind: "curve", address, mint: address,
      venue: "pumpfun", quoteCcy: "SOL", name: "Fixture " + i, symbol: "FIX", imageUri: "https://fixture.invalid/" + address,
      launchedAt: 1800000000000 + i, status: "active", stage: "new", curveProgress: 0.25, reserveQuote: 30,
      reserveBase: 100, priceQuote: 0.3, totalSupply: 100, circulatingSupply: 100, liquidityUsd: null,
      liquidityAt: null, tradeFeed: "unavailable", quoteModel: "pump_curve_v1", stateSource: "fixture",
      stateUpdatedAt: 1800000000000 + i, migratedTo: null, migratedFrom: null, lastTradeAt: null, launchSignature: null,
    };
    store.markets.set(row.id, row);
    store.markDirty(row.id);
  }
}

async function rawRequest(url: string, encoding: string, authenticated = true) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.get(url, { headers: { Origin: origin, "Accept-Encoding": encoding, ...(authenticated && { Authorization: "Bearer " + token() }) } }, res => {
      const parts: Buffer[] = [];
      res.on("data", part => parts.push(part));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
    }).on("error", reject);
  });
}

test("large member snapshot negotiates lossless gzip; old clients and auth gate unchanged", { timeout: 10000 }, async () => {
  const oldMode = process.env.MARKET_ACCESS_MODE, oldKey = process.env.MARKET_ACCESS_TOKEN_SECRET;
  process.env.MARKET_ACCESS_MODE = "member";
  process.env.MARKET_ACCESS_TOKEN_SECRET = key;
  config.port = 0; config.allowedOrigins = [origin];
  const store = new Store();
  addRows(store, 600);
  const running = startServer(store, () => ({ feed: "fixture" }), () => {});
  try {
    await once(running.server, "listening");
    const url = "http://127.0.0.1:" + (running.server.address() as { port: number }).port;
    const original = await rawRequest(url + "/api/snapshot", "identity");
    const compressed = await rawRequest(url + "/api/snapshot", "gzip");
    const optOut = await rawRequest(url + "/api/snapshot", "gzip;q=0, identity");
    const anon = await rawRequest(url + "/api/snapshot", "gzip", false);
    assert.equal(original.status, 200);
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers["content-encoding"], "gzip");
    assert.match(String(compressed.headers.vary), /Accept-Encoding/i);
    assert.equal(compressed.headers["access-control-allow-origin"], origin);
    assert.equal(compressed.headers["cache-control"], "no-store");
    assert.deepEqual(gunzipSync(compressed.body), original.body);
    assert.deepEqual(optOut.body, original.body);
    assert.equal(optOut.headers["content-encoding"], undefined);
    assert.equal(anon.status, 401);
    assert.equal(JSON.parse(original.body.toString()).markets.length, 600);
    assert.ok(compressed.body.length < original.body.length * 0.4);
    console.log("snapshot fixture bytes (identity/gzip):", original.body.length, compressed.body.length);

    const wsUrl = url.replace("http:", "ws:") + "/ws";
    const sockets: Socket[] = [];
    running.server.on("connection", socket => sockets.push(socket));
    const a = new WebSocket(wsUrl, [ACCESS_PROTOCOL, token()], { origin, perMessageDeflate: true });
    await once(a, "message");
    const b = new WebSocket(wsUrl, [ACCESS_PROTOCOL, token()], { origin, perMessageDeflate: false });
    await once(b, "message");
    assert.equal(sockets.length, 2);
    assert.equal(a.extensions, "permessage-deflate");
    assert.equal(b.extensions, "");
    // Both clients still receive the same large market batch, regardless of negotiated compression.
    a.send(JSON.stringify({ op: "sub", topics: ["discovery"] }));
    b.send(JSON.stringify({ op: "sub", topics: ["discovery"] }));
    await new Promise(resolve => setTimeout(resolve, 50));
    const beforeBytes = sockets.map(socket => socket.bytesWritten);
    const frames = Promise.all([once(a, "message"), once(b, "message")]);
    addRows(store, 20);
    const [af, bf] = await frames;
    const aBatch = JSON.parse(String(af[0])), bBatch = JSON.parse(String(bf[0]));
    assert.equal(aBatch.type, "batch");
    assert.equal(aBatch.markets.length, 20);
    assert.deepEqual(aBatch, bBatch);
    const [wsCompressed, wsIdentity] = sockets.map((socket, i) => socket.bytesWritten - beforeBytes[i]);
    console.log("WS batch fixture bytes (identity/deflate):", wsIdentity, wsCompressed);
    assert.ok(wsCompressed < wsIdentity * 0.5);
    a.close(); b.close();
  } finally {
    running.close();
    if (oldMode === undefined) delete process.env.MARKET_ACCESS_MODE; else process.env.MARKET_ACCESS_MODE = oldMode;
    if (oldKey === undefined) delete process.env.MARKET_ACCESS_TOKEN_SECRET; else process.env.MARKET_ACCESS_TOKEN_SECRET = oldKey;
  }
});
