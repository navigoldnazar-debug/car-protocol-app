// Upload queue kept in IndexedDB: photos and saves survive a lost connection
// or a closed tab, and are retried until the server accepts them.
import { HttpError } from './api';

export type Job =
  | { id?: number; type: 'photo'; protocolId: string; side: 'out' | 'ret'; zone: number; kind: 'main' | 'close'; branch: string; full: Blob; thumb: Blob }
  | { id?: number; type: 'save'; protocolId: string; method: 'PUT'; url: string; body: unknown; what: 'handover' | 'return' };

type Listener = (ev: { type: 'change' } | { type: 'done'; job: Job; result: any } | { type: 'failed'; job: Job; error: HttpError } | { type: 'auth' }) => void;

const DB = 'cp-queue', STORE = 'jobs';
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
let jobsCache: Job[] = [];
let running = false;
let paused = false;
let wake: (() => void) | null = null;

export function onQueue(l: Listener) { listeners.add(l); return () => listeners.delete(l); }
const emit: Listener = (e) => listeners.forEach((l) => l(e));

export function pending(protocolId?: string): Job[] {
  return protocolId ? jobsCache.filter((j) => j.protocolId === protocolId) : jobsCache;
}

async function refresh() {
  jobsCache = await req((await store('readonly')).getAll() as IDBRequest<Job[]>);
  emit({ type: 'change' });
}

export async function enqueue(job: Job) {
  if (job.type === 'photo') {
    // a retake replaces the photo still waiting in the queue
    const old = jobsCache.filter((j) => j.type === 'photo' && j.protocolId === job.protocolId && j.side === job.side && j.zone === job.zone && j.kind === job.kind);
    const s = await store('readwrite');
    for (const o of old) await req(s.delete(o.id!));
  }
  await req((await store('readwrite')).add(job));
  await refresh();
  kick();
}

export function kick() { paused = false; wake?.(); if (!running) void run(); }

async function send(job: Job): Promise<any> {
  if (job.type === 'photo') {
    const fd = new FormData();
    fd.append('side', job.side); fd.append('zone', String(job.zone)); fd.append('kind', job.kind); fd.append('branch', job.branch);
    fd.append('full', job.full, 'full.jpg'); fd.append('thumb', job.thumb, 'thumb.jpg');
    const r = await fetch(`/api/protocols/${job.protocolId}/photos`, { method: 'POST', body: fd, credentials: 'same-origin' });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw new HttpError(r.status, data);
    return data;
  }
  const r = await fetch(job.url, { method: job.method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job.body) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new HttpError(r.status, data);
  return data;
}

async function run() {
  running = true;
  let delay = 2000;
  try {
    await refresh();
    while (jobsCache.length && !paused) {
      const job = jobsCache[0];
      try {
        const result = await send(job);
        await req((await store('readwrite')).delete(job.id!));
        delay = 2000;
        await refresh();
        emit({ type: 'done', job, result });
      } catch (e) {
        if (e instanceof HttpError && e.status === 401) { paused = true; emit({ type: 'auth' }); break; }
        if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
          // the server refused it: retrying will not help
          await req((await store('readwrite')).delete(job.id!));
          await refresh();
          emit({ type: 'failed', job, error: e });
          continue;
        }
        // network error or server error: wait and retry
        await new Promise<void>((res) => { wake = res; setTimeout(res, delay); });
        wake = null;
        delay = Math.min(delay * 2, 60000);
      }
    }
  } finally {
    running = false;
  }
}

window.addEventListener('online', kick);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
