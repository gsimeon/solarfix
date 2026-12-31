import { apiFetch } from './apiAuth';
import { DispatchTicket, SolarSite } from '../shared/solarData';

export interface QueuedSignOff {
  id: string;
  ticketId: string;
  siteId: string;
  customerName: string;
  resolutionNotes: string;
  partsUsed: string;
  safetyVerified: boolean;
  completionPhotoDataUrl?: string;
  queuedAt: string;
  attempts: number;
  lastError?: string;
}

const DB_NAME = 'solarfix_field_offline_v1';
const DB_VERSION = 1;
const STORE_QUEUE = 'signoff_queue';
const STORE_CACHE = 'field_cache';
const LS_QUEUE_KEY = 'solarfix_offline_signoff_queue';
const LS_CACHE_KEY = 'solarfix_offline_field_cache';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_QUEUE)) {
          db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function cacheFieldSnapshot(
  sites: SolarSite[],
  tickets: DispatchTicket[]
): Promise<void> {
  const payload = {
    key: 'latest',
    sites,
    tickets,
    cachedAt: new Date().toISOString(),
  };
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CACHE, 'readwrite');
        tx.objectStore(STORE_CACHE).put(payload);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    } catch {
      // Fallback to localStorage below
    } finally {
      db.close();
    }
  }
  try {
    window.localStorage.setItem(LS_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Storage quota exceeded — ignore
  }
}

export async function loadCachedFieldSnapshot(): Promise<{
  sites: SolarSite[];
  tickets: DispatchTicket[];
  cachedAt: string;
} | null> {
  const db = await openDb();
  if (db) {
    try {
      const result = await new Promise<{
        sites: SolarSite[];
        tickets: DispatchTicket[];
        cachedAt: string;
      } | null>((resolve) => {
        const tx = db.transaction(STORE_CACHE, 'readonly');
        const req = tx.objectStore(STORE_CACHE).get('latest');
        req.onsuccess = () => resolve((req.result as {
          sites: SolarSite[];
          tickets: DispatchTicket[];
          cachedAt: string;
        }) ?? null);
        req.onerror = () => resolve(null);
      });
      if (result) return result;
    } finally {
      db.close();
    }
  }
  try {
    const raw = window.localStorage.getItem(LS_CACHE_KEY);
    if (raw) return JSON.parse(raw) as { sites: SolarSite[]; tickets: DispatchTicket[]; cachedAt: string };
  } catch {
    // Ignore
  }
  return null;
}

export async function getQueuedSignOffs(): Promise<QueuedSignOff[]> {
  const db = await openDb();
  if (db) {
    try {
      const rows = await new Promise<QueuedSignOff[]>((resolve) => {
        const tx = db.transaction(STORE_QUEUE, 'readonly');
        const req = tx.objectStore(STORE_QUEUE).getAll();
        req.onsuccess = () => resolve((req.result as QueuedSignOff[]) ?? []);
        req.onerror = () => resolve([]);
      });
      return rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    } finally {
      db.close();
    }
  }
  try {
    const raw = window.localStorage.getItem(LS_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedSignOff[]) : [];
  } catch {
    return [];
  }
}

export async function enqueueSignOff(
  item: Omit<QueuedSignOff, 'id' | 'queuedAt' | 'attempts'>
): Promise<QueuedSignOff> {
  const entry: QueuedSignOff = {
    ...item,
    id: `Q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    queuedAt: new Date().toISOString(),
    attempts: 0,
  };
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_QUEUE, 'readwrite');
        tx.objectStore(STORE_QUEUE).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return entry;
    } catch {
      // Fallback below
    } finally {
      db.close();
    }
  }
  try {
    const existing = await getQueuedSignOffs();
    window.localStorage.setItem(LS_QUEUE_KEY, JSON.stringify([...existing, entry]));
  } catch {
    // Quota guard
  }
  return entry;
}

export async function removeQueuedSignOff(id: string): Promise<void> {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_QUEUE, 'readwrite');
        tx.objectStore(STORE_QUEUE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      return;
    } finally {
      db.close();
    }
  }
  try {
    const existing = await getQueuedSignOffs();
    window.localStorage.setItem(
      LS_QUEUE_KEY,
      JSON.stringify(existing.filter((item) => item.id !== id))
    );
  } catch {
    // Ignore
  }
}

export async function flushQueuedSignOffs(): Promise<{
  synced: number;
  failed: number;
  remaining: QueuedSignOff[];
}> {
  const queue = await getQueuedSignOffs();
  let synced = 0;
  let failed = 0;

  for (const item of queue) {
    try {
      const res = await apiFetch(`/api/tickets/${encodeURIComponent(item.ticketId)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resolutionNotes: item.resolutionNotes,
          partsUsed: item.partsUsed,
          safetyVerified: item.safetyVerified,
          completionPhotoDataUrl: item.completionPhotoDataUrl,
        }),
      });
      if (res.ok) {
        await removeQueuedSignOff(item.id);
        synced += 1;
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }

  const remaining = await getQueuedSignOffs();
  return { synced, failed, remaining };
}

export async function clearOfflineFieldCaches(): Promise<void> {
  try {
    window.localStorage.removeItem(LS_CACHE_KEY);
    window.localStorage.removeItem(LS_QUEUE_KEY);
  } catch {
    // Ignore storage errors
  }
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction([STORE_CACHE, STORE_QUEUE], 'readwrite');
        tx.objectStore(STORE_CACHE).clear();
        tx.objectStore(STORE_QUEUE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } finally {
      db.close();
    }
  }
  if (typeof caches !== 'undefined') {
    try {
      await caches.delete('solarfix-api-cache');
    } catch {
      // Ignore CacheStorage errors
    }
  }
}
