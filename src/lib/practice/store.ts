import { useEffect, useSyncExternalStore } from "react";
import {
  applyPracticeOrder, newPractice, type PracticeAccount, type PracticeOrder, type PracticeQuote, type PracticeResult,
} from "./ledger";

const DB = "bondfire-practice-v1";
const TABLE = "ledger";
const ID = "local-account";
const INITIAL = newPractice();
const SERVER_SNAPSHOT = {account:INITIAL, ready:false, failure:false};
let snapshot = SERVER_SNAPSHOT;
let connection: Promise<IDBDatabase> | undefined;
let channel: BroadcastChannel | undefined;
const listeners = new Set<() => void>();
const ssr = () => SERVER_SNAPSHOT;
const get = () => snapshot;
function push(account: PracticeAccount | undefined, failed = false) {
  snapshot = {account:account ?? snapshot.account, ready:true, failure:failed};
  listeners.forEach(l => l());
}
function open() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("This browser can’t save practice trades."));
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(TABLE);
      r.onerror = () => reject(new Error("This browser can’t save practice trades."));
      r.onblocked = () => reject(new Error("Close the other practice tab and try again."));
      r.onsuccess = () => {
        r.result.onversionchange = () => { r.result.close(); connection = undefined; };
        resolve(r.result);
      };
    }).catch(e => { connection = undefined; throw e; });
  }
  return connection;
}
let writing = false;
let readSeq = 0;
async function load() {
  const seq = ++readSeq;
  try {
    const db = await open();
    const r = db.transaction(TABLE, "readonly").objectStore(TABLE).get(ID);
    r.onsuccess = () => {
      if (seq !== readSeq || writing) return;
      if (r.result == null) push(INITIAL);
      else if (r.result.version === 1) push(r.result);
      else push(undefined, true);
    };
    r.onerror = () => { if (seq === readSeq && !writing) push(undefined, true); };
  } catch { if (seq === readSeq && !writing) push(undefined, true); }
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export function usePractice() {
  const observed = useSyncExternalStore(subscribe, get, ssr);
  useEffect(() => {
    if (!channel && typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(DB);
        channel.onmessage = () => { void load(); };
      } catch { /* Focus also refreshes from the database. */ }
    }
    void load();
    const focus = () => { void load(); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  return observed;
}

/** IndexedDB serializes read/write transactions across this browser's tabs. Never call a wallet or order server. */
export async function placePractice(order: PracticeOrder, quote: PracticeQuote | null) {
  if (writing) throw new Error("Another practice trade is being saved.");
  writing = true;
  readSeq++;
  try {
    const db = await open();
    return await new Promise<PracticeResult>((resolve, reject) => {
      const t = db.transaction(TABLE, "readwrite");
      const store = t.objectStore(TABLE);
      let result: PracticeResult | undefined;
      let reason: unknown;
      t.oncomplete = () => {
        if (!result) return reject(new Error("The practice trade could not be saved."));
        push(result.account);
        channel?.postMessage("updated");
        resolve(result);
      };
      t.onabort = t.onerror = () => reject(reason ?? new Error("The practice trade could not be saved."));
      const r = store.get(ID);
      r.onsuccess = () => {
        try {
          if (r.result != null && r.result?.version !== 1) throw new Error("This practice account needs to be reopened.");
          // Prices are checked again at the moment the saved ledger is read, not just at preview time.
          result = applyPracticeOrder(r.result ?? newPractice(), order, quote);
          if (!result.duplicate) store.put(result.account, ID);
        } catch (e) { reason = e; t.abort(); }
      };
    });
  } finally { writing = false; }
}
