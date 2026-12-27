import { useEffect, useSyncExternalStore } from "react";
import { newPractice, type PracticeAccount } from "./ledger";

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
/** Read-only: practice trades made in this browser before accounts existed. Never written, merged or reset. */
let readSeq = 0;
async function load() {
  const seq = ++readSeq;
  try {
    const db = await open();
    const r = db.transaction(TABLE, "readonly").objectStore(TABLE).get(ID);
    r.onsuccess = () => {
      if (seq !== readSeq) return;
      if (r.result == null) push(INITIAL);
      else if (r.result.version === 1) push(r.result);
      else push(undefined, true);
    };
    r.onerror = () => { if (seq === readSeq) push(undefined, true); };
  } catch { if (seq === readSeq) push(undefined, true); }
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export function useLocalPractice() {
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
