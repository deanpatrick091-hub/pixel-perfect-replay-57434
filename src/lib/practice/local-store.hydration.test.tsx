import {cleanup, renderHook, waitFor} from "@testing-library/react";
import {renderToString} from "react-dom/server";
import {afterEach, expect, it, vi} from "vitest";
import {newPractice} from "./ledger";
import {useLocalPractice as usePractice} from "./local-store";

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it("hydrates from the server snapshot even after another app branch loaded the saved account", async()=>{
 const saved={...newPractice(),cashUsd:8745};
 const read=()=>{const r={result:saved,onsuccess:()=>{}};queueMicrotask(()=>r.onsuccess());return r;};
 const open=()=>{const r={onsuccess:()=>{},result:{transaction:()=>({objectStore:()=>({get:read})})}};queueMicrotask(()=>r.onsuccess());return r;};
 vi.stubGlobal("indexedDB",{open});
 vi.stubGlobal("BroadcastChannel",undefined);
 const live=renderHook(()=>usePractice());
 await waitFor(()=>expect(live.result.current).toMatchObject({ready:true,account:{cashUsd:8745}}));
 function Probe(){const p=usePractice();return <span>{String(p.ready)+":"+p.account.cashUsd}</span>;}
 expect(renderToString(<Probe/>)).toContain("false:10000");
 expect(live.result.current.account.cashUsd).toBe(8745);
});
