import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { ACCESS_PROTOCOL } from "../src/memberAccess.ts";
import { config } from "../src/config.ts";
import { Store } from "../src/store.ts";
import { startServer } from "../src/server.ts";

const key="test-only-server-key-never-production";
function token(sub:string, ttl=120) {
 const iat=Math.floor(Date.now()/1000);
 const raw=Buffer.from(JSON.stringify({sub,aud:"bondfire-market-worker",iat,exp:iat+ttl,nonce:"fixture"})).toString("base64url");
 return raw+"."+createHmac("sha256",key).update(raw).digest("base64url");
}
test("member-only HTTP and WebSocket endpoints return no data without a valid capability", {timeout:10000}, async () => {
 const original=process.env.MARKET_ACCESS_TOKEN_SECRET;
 const originalMode=process.env.MARKET_ACCESS_MODE;
 delete process.env.MARKET_ACCESS_MODE;
 process.env.MARKET_ACCESS_TOKEN_SECRET=key;
 config.port=0;
 config.allowedOrigins=["https://pixel-perfect-replay-57434.lovable.app","https://bondfirecrypto.com"];
 const running=startServer(new Store(),()=>({feed:"test"}),()=>{});
 try {
   await once(running.server,"listening");
   const port=(running.server.address() as {port:number}).port;
   const url="http://127.0.0.1:"+port;
   assert.equal((await fetch(url+"/health")).status,200);
   for (const route of ["/status","/api/snapshot","/api/search","/api/markets/invalid","/api/candles","/api/history","/api/dex-stats","/api/indexed-minutes"]) {
     assert.equal((await fetch(url+route)).status,401,route);
   }
   const allowed=await fetch(url+"/api/snapshot",{headers:{Authorization:"Bearer "+token("member")}});
   assert.equal(allowed.status,200);
   assert.deepEqual((await allowed.json() as {markets:unknown[]}).markets,[]);
   assert.equal((await fetch(url+"/api/snapshot",{headers:{Authorization:"Bearer invalid"}})).status,401);
   assert.equal((await fetch(url+"/api/snapshot?token="+token("member"))).status,401);
   for (const origin of config.allowedOrigins) {
     const preflight=await fetch(url+"/api/snapshot",{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Headers":"Authorization"}});
     assert.equal(preflight.status,204); assert.equal(preflight.headers.get("access-control-allow-origin"),origin);
     assert.equal(preflight.headers.get("access-control-allow-headers"),"Authorization");
   }
   assert.equal((await fetch(url+"/api/snapshot",{method:"OPTIONS",headers:{Origin:"https://untrusted.example","Access-Control-Request-Headers":"Authorization"}})).status,403);
   const anon=new WebSocket(url.replace("http:","ws:")+"/ws");
   let anonMessage=false;
   anon.on("message",()=>{anonMessage=true;});
   assert.equal((await once(anon,"close"))[0],1008);
   assert.equal(anonMessage,false);
   const member=new WebSocket(url.replace("http:","ws:")+"/ws",[ACCESS_PROTOCOL,token("member")],{origin:config.allowedOrigins[1]});
   const [hello]=await once(member,"message");
   assert.equal(JSON.parse(String(hello)).type,"hello");
   member.send(JSON.stringify({op:"auth",token:token("member")}));
   await new Promise(resolve=>setTimeout(resolve,50));
   assert.equal(member.readyState,WebSocket.OPEN);
   const close=once(member,"close");
   member.send(JSON.stringify({op:"auth",token:token("wrong-subject")}));
   assert.equal((await close)[0],1008);
   const short=new WebSocket(url.replace("http:","ws:")+"/ws",[ACCESS_PROTOCOL,token("member",2)],{origin:config.allowedOrigins[1]});
   assert.equal(JSON.parse(String((await once(short,"message"))[0])).type,"hello");
   assert.equal((await once(short,"close"))[0],1008);
 } finally {
   running.close();
   if (original===undefined) delete process.env.MARKET_ACCESS_TOKEN_SECRET;
   else process.env.MARKET_ACCESS_TOKEN_SECRET=original;
   if (originalMode===undefined) delete process.env.MARKET_ACCESS_MODE; else process.env.MARKET_ACCESS_MODE=originalMode;
 }
});

test("staged worker accepts old public clients and new authenticated clients until the planned restart", {timeout:10000}, async () => {
 const original=process.env.MARKET_ACCESS_TOKEN_SECRET, originalMode=process.env.MARKET_ACCESS_MODE;
 process.env.MARKET_ACCESS_TOKEN_SECRET=key; process.env.MARKET_ACCESS_MODE="staged-public";
 config.port=0; config.allowedOrigins=["https://pixel-perfect-replay-57434.lovable.app","https://bondfirecrypto.com"];
 const running=startServer(new Store(),()=>({feed:"test"}),()=>{});
 try {
   await once(running.server,"listening");
   const port=(running.server.address() as {port:number}).port;
   const url="http://127.0.0.1:"+port;
   assert.equal((await fetch(url+"/api/snapshot")).status,200);
   const legacy=new WebSocket(url.replace("http:","ws:")+"/ws",{origin:config.allowedOrigins[0]});
   assert.equal(JSON.parse(String((await once(legacy,"message"))[0])).type,"hello");
   const next=new WebSocket(url.replace("http:","ws:")+"/ws",[ACCESS_PROTOCOL,token("member")],{origin:config.allowedOrigins[1]});
   assert.equal(JSON.parse(String((await once(next,"message"))[0])).type,"hello");
   legacy.close(); next.close();
 } finally {
   running.close(); if(original===undefined)delete process.env.MARKET_ACCESS_TOKEN_SECRET;else process.env.MARKET_ACCESS_TOKEN_SECRET=original;
   if(originalMode===undefined)delete process.env.MARKET_ACCESS_MODE;else process.env.MARKET_ACCESS_MODE=originalMode;
 }
});
