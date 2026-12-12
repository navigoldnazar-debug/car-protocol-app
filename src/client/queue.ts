// Upload queue kept in IndexedDB: photos and saves survive a lost connection
// or a closed tab, and are retried until the server accepts them.
//
// - Photos are stored as ArrayBuffers, not Blobs: Safari on iPhone can lose the
//   data of Blobs kept in IndexedDB after the tab is reloaded, which made such
//   uploads fail forever.
// - Up to 3 photos upload at the same time; a failing photo waits on its own
//   timer and never blocks the others.
// - A save waits only for the photos of its own protocol that were queued before it.
import { HttpError } from './api';

type Bin = ArrayBuffer | Blob;
export type Job =
  | { id?: number; type: 'photo'; protocolId: string; side: 'out' | 'ret'; zone: number; kind: 'main' | 'close' | 'acc'; branch: string; full: Bin; thumb: Bin; tries?: number }
  | { id?: number; type: 'save'; protocolId: string; method: 'PUT'; url: string; body: unknown; what: 'handover' | 'return'; tries?: number };

export type QueueEvent =
  | { type: 'change' }
  | { type: 'done'; job: Job; result: any }
  | { type: 'failed'; job: Job; error: HttpError | null }
  | { type: 'auth' };
type Listener = (ev: QueueEvent) => void;

const DB = 'cp-queue', STORE = 'jobs';
const PARALLEL = 3;
const TIMEOUT_MS = 90_000;

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function store(mode: IDBTransactionMode) { return (await db()).transaction(STORE, mode).objectStore(STORE); }
const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

const listeners = new Set<Listener>();
let jobs: Job[] = [];
const inFlight = new Set<number>();
const nextAt = new Map<number, number>(); // job id -> earliest retry time
let paused = false;
let loaded = false;
let timer = 0;

export function onQueue(l: Listener) { listeners.add(l); return () => listeners.delete(l); }
const emit = (e: QueueEvent) => listeners.forEach((l) => l(e));

export function pending(protocolId?: string): Job[] {
  return protocolId ? jobs.filter((j) => j.protocolId === protocolId) : jobs;
}
export function uploadingNow(): number { return inFlight.size; }
export function isOffline(): boolean { return !navigator.onLine; }

async function load() {
  jobs = await req((await store('readonly')).getAll() as IDBRequest<Job[]>);
  loaded = true;
  emit({ type: 'change' });
}

async function remove(job: Job) {
  await req((await store('readwrite')).delete(job.id!));
  jobs = jobs.filter((j) => j.id !== job.id);
  nextAt.delete(job.id!);
  emit({ type: 'change' });
}

/** Keeps blob data safe for IndexedDB (ArrayBuffer instead of Blob). */
const toBuf = async (b: Bin) => (b instanceof Blob ? await b.arrayBuffer() : b);

export async function enqueue(job: Job) {
  if (!loaded) await load();
  if (job.type === 'photo') {
    job = { ...job, full: await toBuf(job.full), thumb: await toBuf(job.thumb) };
    // a retake replaces the photo still waiting in the queue
    const old = jobs.filter((j) => j.type === 'photo' && !inFlight.has(j.id!) && j.protocolId === job.protocolId && j.side === (job as any).side && j.zone === (job as any).zone && j.kind === (job as any).kind);
    for (const o of old) await remove(o);
  }
  const id = await req((await store('readwrite')).add(job));
  jobs.push({ ...job, id: id as number });
  emit({ type: 'change' });
  kick();
}

export function kick() {
  paused = false;
  nextAt.clear(); // connection is back / user is here: retry everything now
  void pump();
}

function runnable(j: Job, now: number): boolean {
  if (inFlight.has(j.id!)) return false;
  if ((nextAt.get(j.id!) ?? 0) > now) return false;
  if (j.type === 'save') {
    // wait for this protocol's photos and saves queued before it
    return !jobs.some((o) => o.id! < j.id! && o.protocolId === j.protocolId);
  }
  return true;
}

async function pump() {
  if (!loaded) await load();
  if (paused) return;
  const now = Date.now();
  for (const j of jobs) {
    if (inFlight.size >= PARALLEL) break;
    if (runnable(j, now)) void runJob(j);
  }
  // schedule the next wake-up for jobs waiting on a retry timer
  clearTimeout(timer);
  const waits = jobs.filter((j) => !inFlight.has(j.id!)).map((j) => nextAt.get(j.id!) ?? 0).filter((t) => t > now);
  if (waits.length) timer = window.setTimeout(() => void pump(), Math.min(...waits) - now + 50);
}

async function send(job: Job): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    let r: Response;
    if (job.type === 'photo') {
      const fd = new FormData();
      fd.append('side', job.side); fd.append('zone', String(job.zone)); fd.append('kind', job.kind); fd.append('branch', job.branch);
      fd.append('full', new Blob([await toBuf(job.full)], { type: 'image/jpeg' }), 'full.jpg');
      fd.append('thumb', new Blob([await toBuf(job.thumb)], { type: 'image/jpeg' }), 'thumb.jpg');
      r = await fetch(`/api/protocols/${job.protocolId}/photos`, { method: 'POST', body: fd, credentials: 'same-origin', signal: ctl.signal });
    } else {
      r = await fetch(job.url, { method: job.method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job.body), signal: ctl.signal });
    }
    const data = await r.json().catch(() => null);
    if (!r.ok) throw new HttpError(r.status, data);
    return data;
  } finally {
    clearTimeout(t);
  }
}

class Unreadable extends Error {}

async function runJob(job: Job) {
  inFlight.add(job.id!);
  emit({ type: 'change' });
  try {
    if (job.type === 'photo') {
      // old queue entries (Blob) may have lost their data in Safari: detect instead of retrying forever
      try { await toBuf(job.full); await toBuf(job.thumb); } catch { throw new Unreadable(); }
    }
    const result = await send(job);
    inFlight.delete(job.id!);
    await remove(job);
    emit({ type: 'done', job, result });
  } catch (e) {
    inFlight.delete(job.id!);
    if (e instanceof Unreadable) { await remove(job); emit({ type: 'failed', job, error: null }); }
    else if (e instanceof HttpError && e.status === 401) { paused = true; emit({ type: 'auth' }); }
    else if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
      // the server refused it: retrying will not help
      await remove(job);
      emit({ type: 'failed', job, error: e });
    } else {
      // no connection or a server hiccup: retry this one later, the others continue
      job.tries = (job.tries ?? 0) + 1;
      nextAt.set(job.id!, Date.now() + Math.min(2000 * 2 ** (job.tries - 1), 30_000));
      emit({ type: 'change' });
    }
  }
  void pump();
}

window.addEventListener('online', kick);
window.addEventListener('offline', () => emit({ type: 'change' }));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
