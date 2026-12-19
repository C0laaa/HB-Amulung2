import type { Order, OrderStatus, StoreConfig } from '../types';

const ORDERS_STORAGE_KEY = 'honey_bakes_orders';
const DELETED_IDS_STORAGE_KEY = 'honey_bakes_deleted_order_ids';
const QUOTA_COOLDOWN_KEY = 'honey_bakes_firestore_quota_until';
const ORDERS_CHANNEL_NAME = 'honey_bakes_orders_channel';
const MAX_DELETED_IDS = 500;
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes before retrying Firestore after quota error

export type OrderRelayEvent =
  | { type: 'snapshot'; orders: Order[]; deletedIds?: string[]; storeConfig?: StoreConfig }
  | { type: 'upsert'; order: Order }
  | { type: 'delete'; id: string }
  | { type: 'clear'; clearedIds?: string[] }
  | { type: 'store_config'; storeConfig: StoreConfig };

export function isFirestoreQuotaError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as { code?: string; message?: string };
  const code = String(anyErr.code || '').toLowerCase();
  const message = String(anyErr.message || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    message.includes('quota') ||
    message.includes('resource_exhausted') ||
    message.includes('resource exhausted')
  );
}

export function markFirestoreQuotaExceeded(): void {
  try {
    localStorage.setItem(QUOTA_COOLDOWN_KEY, String(Date.now() + QUOTA_COOLDOWN_MS));
  } catch {}
}

export function isFirestoreInQuotaCooldown(): boolean {
  try {
    const raw = localStorage.getItem(QUOTA_COOLDOWN_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until)) return false;
    if (Date.now() >= until) {
      localStorage.removeItem(QUOTA_COOLDOWN_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function clearFirestoreQuotaCooldown(): void {
  try {
    localStorage.removeItem(QUOTA_COOLDOWN_KEY);
  } catch {}
}

export function loadDeletedOrderIds(): Set<string> {
  try {
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((x): x is string => typeof x === 'string'));
      }
    }
  } catch {}
  return new Set();
}

export function saveDeletedOrderIds(ids: Set<string>): void {
  try {
    const arr = Array.from(ids).slice(-MAX_DELETED_IDS);
    localStorage.setItem(DELETED_IDS_STORAGE_KEY, JSON.stringify(arr));
  } catch {}
}

export function addDeletedOrderId(id: string): void {
  const ids = loadDeletedOrderIds();
  ids.add(id);
  saveDeletedOrderIds(ids);
}

export function removeDeletedOrderId(id: string): void {
  const ids = loadDeletedOrderIds();
  if (ids.delete(id)) {
    saveDeletedOrderIds(ids);
  }
}

export function sortOrdersNewestFirst(list: Order[]): Order[] {
  return [...list].sort((a, b) => {
    const timeDiff = (b.createdAtMs || 0) - (a.createdAtMs || 0);
    if (timeDiff !== 0) return timeDiff;
    const numA = parseInt(a.id.replace(/\D/g, ''), 10) || 0;
    const numB = parseInt(b.id.replace(/\D/g, ''), 10) || 0;
    return numB - numA;
  });
}

/**
 * Safely saves orders to localStorage. If large base64 receipt images hit the
 * browser's ~5MB localStorage limit, progressively strips receipts from older
 * non-pending orders so order tickets themselves are never silently lost.
 */
export function saveOrdersToLocalStorage(orders: Order[]): void {
  const sorted = sortOrdersNewestFirst(orders);
  try {
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(sorted));
    return;
  } catch {
    // Retry stripping receipts from completed/cancelled orders first
  }

  try {
    const compactCompleted = sorted.map((order) =>
      order.status === 'Completed' || order.status === 'Cancelled'
        ? { ...order, receiptImage: undefined }
        : order
    );
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(compactCompleted));
    return;
  } catch {}

  try {
    const noReceipts = sorted.map((order) => ({ ...order, receiptImage: undefined }));
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(noReceipts.slice(0, 100)));
  } catch {}
}

export function loadOrdersFromLocalStorage(): Order[] {
  try {
    const saved = localStorage.getItem(ORDERS_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return sortOrdersNewestFirst(parsed);
      }
    }
  } catch {}
  return [];
}

/**
 * Merges orders from multiple sources (local state, server relay, Firestore)
 * without losing unsynced orders when Firestore is at quota or returns stale data.
 */
export function mergeOrders(
  currentOrders: Order[],
  incomingOrders: Order[],
  deletedIds: Set<string>
): Order[] {
  const byId = new Map<string, Order>();

  const insert = (order: Order) => {
    if (!order || !order.id || deletedIds.has(order.id)) return;
    const existing = byId.get(order.id);
    if (!existing) {
      byId.set(order.id, order);
      return;
    }

    const existingUpdated = existing.updatedAtMs || 0;
    const incomingUpdated = order.updatedAtMs || 0;
    const winner = incomingUpdated >= existingUpdated ? order : existing;
    const loser = incomingUpdated >= existingUpdated ? existing : order;

    byId.set(order.id, {
      ...loser,
      ...winner,
      // Preserve receiptImage and timestamps if one source omitted them
      receiptImage: winner.receiptImage || loser.receiptImage,
      createdAtMs: winner.createdAtMs || loser.createdAtMs,
      updatedAtMs: Math.max(existingUpdated, incomingUpdated),
      firestoreSynced: Boolean(existing.firestoreSynced || order.firestoreSynced),
    });
  };

  for (const o of currentOrders) insert(o);
  for (const o of incomingOrders) insert(o);

  return sortOrdersNewestFirst(Array.from(byId.values()));
}

export function postOrdersBroadcast(message: OrderRelayEvent): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(ORDERS_CHANNEL_NAME);
      ch.postMessage(message);
      ch.close();
    }
  } catch {}
}

export function listenOrdersBroadcast(onEvent: (event: OrderRelayEvent) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  const ch = new BroadcastChannel(ORDERS_CHANNEL_NAME);
  ch.onmessage = (e) => {
    if (e.data && typeof e.data === 'object' && 'type' in e.data) {
      onEvent(e.data as OrderRelayEvent);
    }
  };
  return () => ch.close();
}

// --- Server Relay HTTP + SSE API ---

export async function relayFetchOrders(): Promise<{ orders: Order[]; deletedIds: string[]; storeConfig?: StoreConfig } | null> {
  try {
    const res = await fetch('/api/orders', { cache: 'no-store' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return null;
    const data = await res.json();
    if (!data || !Array.isArray(data.orders)) return null;
    return {
      orders: data.orders as Order[],
      deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
      storeConfig: data.storeConfig as StoreConfig | undefined,
    };
  } catch {
    return null;
  }
}

export async function relaySaveStoreConfig(config: StoreConfig): Promise<boolean> {
  try {
    const res = await fetch('/api/store-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function relayUpsertOrder(order: Order): Promise<boolean> {
  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(order),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function relaySyncBatchOrders(orders: Order[]): Promise<boolean> {
  if (orders.length === 0) return true;
  try {
    const res = await fetch('/api/orders/sync-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orders }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function relayPatchOrder(
  orderId: string,
  patch: Partial<{ status: OrderStatus; paymentVerified: boolean; firestoreSynced: boolean; updatedAtMs: number }>
): Promise<boolean> {
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function relayDeleteOrder(orderId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function relayClearOrders(): Promise<boolean> {
  try {
    const res = await fetch('/api/orders/clear', { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Subscribes to real-time order updates from the Express relay via SSE,
 * with automatic fallback polling when SSE disconnects or is buffered by a proxy.
 */
export function subscribeToOrderRelay(onEvent: (event: OrderRelayEvent) => void): () => void {
  let closed = false;
  let eventSource: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let sseHealthy = false;

  const pollOnce = async () => {
    if (closed) return;
    const data = await relayFetchOrders();
    if (!closed && data) {
      onEvent({
        type: 'snapshot',
        orders: data.orders,
        deletedIds: data.deletedIds,
        storeConfig: data.storeConfig,
      });
    }
  };

  const startPolling = () => {
    if (pollTimer || closed) return;
    pollTimer = setInterval(() => {
      if (!sseHealthy) {
        pollOnce();
      }
    }, 4000);
  };

  const connectSSE = () => {
    if (closed || typeof EventSource === 'undefined') {
      startPolling();
      return;
    }

    try {
      eventSource = new EventSource('/api/orders/stream');

      eventSource.onopen = () => {
        sseHealthy = true;
      };

      eventSource.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as OrderRelayEvent;
          if (parsed && typeof parsed === 'object' && 'type' in parsed) {
            onEvent(parsed);
          }
        } catch {}
      };

      eventSource.onerror = () => {
        sseHealthy = false;
        eventSource?.close();
        eventSource = null;
        startPolling();
        if (!closed && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectSSE();
          }, 5000);
        }
      };
    } catch {
      sseHealthy = false;
      startPolling();
    }
  };

  // Initial fetch immediately, then open SSE
  pollOnce();
  connectSSE();

  // Also keep a gentle safety poll every 15s even if SSE looks open,
  // in case an intermediate proxy buffers SSE chunks silently.
  const safetyPollTimer = setInterval(() => {
    if (!closed) {
      pollOnce();
    }
  }, 15_000);

  return () => {
    closed = true;
    eventSource?.close();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pollTimer) clearInterval(pollTimer);
    clearInterval(safetyPollTimer);
  };
}
