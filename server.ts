import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'orders-backup.json');
const TEMP_STORE_FILE = path.join(DATA_DIR, 'orders-backup.json.tmp');
const MAX_ORDERS = 300;
const MAX_DELETED_IDS = 500;
const MAX_RECEIPT_LEN = 2_000_000;

const ALLOWED_STATUSES = new Set([
  'Pending',
  'Preparing',
  'Ready',
  'Out for Delivery',
  'Completed',
  'Cancelled',
]);

const ORDER_ID_RE = /^[A-Za-z0-9_-]{3,40}$/;

interface StoredOrder {
  id: string;
  customerName: string;
  customerPhone?: string;
  items: unknown[];
  totalPrice: number;
  status: string;
  createdAt: string;
  orderDate?: string;
  serviceType: 'Pickup' | 'Delivery';
  address?: string;
  deliveryAddress?: string;
  receiptImage?: string;
  paymentMethod?: string;
  paymentRef?: string;
  paymentVerified?: boolean;
  coordinates?: { lat: number; lng: number };
  deliveryDistanceKm?: number;
  deliveryFee?: number;
  createdAtMs?: number;
  updatedAtMs: number;
  firestoreSynced?: boolean;
}

interface StoredStoreConfig {
  openingTime: string;
  closingTime: string;
  isOpenManualOverride?: 'auto' | 'open' | 'closed';
  address?: string;
  updatedAtMs: number;
}

interface OrderStore {
  orders: StoredOrder[];
  deletedIds: string[];
  storeConfig?: StoredStoreConfig;
}

function sortOrders(list: StoredOrder[]): StoredOrder[] {
  return [...list].sort((a, b) => {
    const timeDiff = (b.createdAtMs || 0) - (a.createdAtMs || 0);
    if (timeDiff !== 0) return timeDiff;
    const numA = parseInt(a.id.replace(/\D/g, ''), 10) || 0;
    const numB = parseInt(b.id.replace(/\D/g, ''), 10) || 0;
    return numB - numA;
  });
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadStore(): OrderStore {
  try {
    ensureDataDir();
    if (!fs.existsSync(STORE_FILE)) {
      return { orders: [], deletedIds: [] };
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<OrderStore>;
    const orders = Array.isArray(parsed.orders) ? parsed.orders : [];
    const deletedIds = Array.isArray(parsed.deletedIds)
      ? parsed.deletedIds.filter((x): x is string => typeof x === 'string').slice(-MAX_DELETED_IDS)
      : [];
    const storeConfig = sanitizeStoreConfig(parsed.storeConfig) || undefined;
    return { orders: sortOrders(orders), deletedIds, storeConfig };
  } catch (err) {
    console.warn('Could not load backup order store, starting fresh:', err);
    return { orders: [], deletedIds: [] };
  }
}

const store: OrderStore = loadStore();

function persistStore() {
  try {
    ensureDataDir();
    store.orders = sortOrders(store.orders).slice(0, MAX_ORDERS);
    store.deletedIds = store.deletedIds.slice(-MAX_DELETED_IDS);
    fs.writeFileSync(TEMP_STORE_FILE, JSON.stringify(store), 'utf8');
    fs.renameSync(TEMP_STORE_FILE, STORE_FILE);
  } catch (err) {
    console.error('Failed to persist backup order store:', err);
  }
}

function sanitizeString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function sanitizeReceipt(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  if (val.length > MAX_RECEIPT_LEN) return undefined;
  if (val.startsWith('data:image/') || val.startsWith('https://') || val.startsWith('http://')) {
    return val;
  }
  return undefined;
}

function sanitizeCoordinates(val: unknown): { lat: number; lng: number } | undefined {
  if (!val || typeof val !== 'object') return undefined;
  const rec = val as Record<string, unknown>;
  const lat = Number(rec.lat);
  const lng = Number(rec.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  return { lat, lng };
}

function sanitizeStoreConfig(raw: unknown): StoredStoreConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const openingTime = sanitizeString(rec.openingTime, 32);
  const closingTime = sanitizeString(rec.closingTime, 32);
  if (!openingTime || !closingTime) return null;

  const override = rec.isOpenManualOverride;
  const isOpenManualOverride: 'auto' | 'open' | 'closed' =
    override === 'open' || override === 'closed' ? override : 'auto';

  const address = sanitizeString(rec.address, 250);
  const updatedAtMs =
    typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs) && rec.updatedAtMs > 0
      ? rec.updatedAtMs
      : 0;

  const clean: StoredStoreConfig = {
    openingTime,
    closingTime,
    isOpenManualOverride,
    updatedAtMs,
  };
  if (address) clean.address = address;
  return clean;
}

function sanitizeOrderInput(raw: unknown): StoredOrder | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;

  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  if (!ORDER_ID_RE.test(id)) return null;

  const totalPrice = Number(rec.totalPrice);
  if (!Number.isFinite(totalPrice) || totalPrice < 0 || totalPrice > 1_000_000) return null;

  const items = Array.isArray(rec.items) ? rec.items.slice(0, 100) : [];
  if (items.length === 0) return null;

  const status = typeof rec.status === 'string' && ALLOWED_STATUSES.has(rec.status)
    ? rec.status
    : 'Pending';

  const serviceType: 'Pickup' | 'Delivery' = rec.serviceType === 'Delivery' ? 'Delivery' : 'Pickup';

  const nowMs = Date.now();
  const createdAtMs = typeof rec.createdAtMs === 'number' && Number.isFinite(rec.createdAtMs)
    ? rec.createdAtMs
    : nowMs;
  const updatedAtMs = typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
    ? rec.updatedAtMs
    : nowMs;

  const deliveryDistanceKm =
    typeof rec.deliveryDistanceKm === 'number' && Number.isFinite(rec.deliveryDistanceKm) && rec.deliveryDistanceKm >= 0
      ? Math.min(100, rec.deliveryDistanceKm)
      : undefined;

  const deliveryFee =
    typeof rec.deliveryFee === 'number' && Number.isFinite(rec.deliveryFee) && rec.deliveryFee >= 0
      ? Math.min(50_000, rec.deliveryFee)
      : undefined;

  const clean: StoredOrder = {
    id,
    customerName: sanitizeString(rec.customerName, 120) || 'Walk-In Customer',
    items,
    totalPrice,
    status,
    createdAt: sanitizeString(rec.createdAt, 40) || '',
    serviceType,
    paymentVerified: Boolean(rec.paymentVerified),
    createdAtMs,
    updatedAtMs,
    firestoreSynced: typeof rec.firestoreSynced === 'boolean' ? rec.firestoreSynced : false,
  };

  const phone = sanitizeString(rec.customerPhone, 40);
  if (phone) clean.customerPhone = phone;

  const orderDate = sanitizeString(rec.orderDate, 20);
  if (orderDate) clean.orderDate = orderDate;

  const address = sanitizeString(rec.address, 400);
  if (address) clean.address = address;

  const deliveryAddress = sanitizeString(rec.deliveryAddress, 400);
  if (deliveryAddress) clean.deliveryAddress = deliveryAddress;

  const receiptImage = sanitizeReceipt(rec.receiptImage);
  if (receiptImage) clean.receiptImage = receiptImage;

  const paymentMethod = sanitizeString(rec.paymentMethod, 60);
  if (paymentMethod) clean.paymentMethod = paymentMethod;

  const paymentRef = sanitizeString(rec.paymentRef, 120);
  if (paymentRef) clean.paymentRef = paymentRef;

  const coords = sanitizeCoordinates(rec.coordinates);
  if (coords) clean.coordinates = coords;

  if (deliveryDistanceKm !== undefined) clean.deliveryDistanceKm = deliveryDistanceKm;
  if (deliveryFee !== undefined) clean.deliveryFee = deliveryFee;

  return clean;
}

function upsertOrder(incoming: StoredOrder, forceUpdate = false): { order: StoredOrder; changed: boolean } {
  const existingIdx = store.orders.findIndex((o) => o.id === incoming.id);

  // Remove from deletedIds if this is an explicitly newer creation
  if (forceUpdate && store.deletedIds.includes(incoming.id)) {
    store.deletedIds = store.deletedIds.filter((d) => d !== incoming.id);
  } else if (store.deletedIds.includes(incoming.id)) {
    return { order: incoming, changed: false };
  }

  if (existingIdx === -1) {
    store.orders.unshift(incoming);
    return { order: incoming, changed: true };
  }

  const existing = store.orders[existingIdx];
  const incomingIsNewer = incoming.updatedAtMs >= existing.updatedAtMs;
  const merged: StoredOrder = incomingIsNewer
    ? {
        ...existing,
        ...incoming,
        receiptImage: incoming.receiptImage || existing.receiptImage,
        firestoreSynced: incoming.firestoreSynced || existing.firestoreSynced,
      }
    : {
        ...incoming,
        ...existing,
        receiptImage: existing.receiptImage || incoming.receiptImage,
        firestoreSynced: existing.firestoreSynced || incoming.firestoreSynced,
      };

  const changed =
    existing.status !== merged.status ||
    existing.paymentVerified !== merged.paymentVerified ||
    existing.firestoreSynced !== merged.firestoreSynced ||
    existing.updatedAtMs !== merged.updatedAtMs ||
    (!existing.receiptImage && Boolean(merged.receiptImage));

  store.orders[existingIdx] = merged;
  return { order: merged, changed };
}

// Connected SSE listeners
const sseClients = new Set<Response>();

function broadcast(eventPayload: Record<string, unknown>) {
  const data = `data: ${JSON.stringify(eventPayload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(data);
    } catch {
      sseClients.delete(client);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, orderCount: store.orders.length });
  });

  // Real-time SSE stream so Admin & Customer stay synced across devices even when Firestore is at limit
  app.get('/api/orders/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sseClients.add(res);

    // Send initial snapshot immediately upon connecting
    res.write(
      `data: ${JSON.stringify({
        type: 'snapshot',
        orders: store.orders,
        deletedIds: store.deletedIds,
        storeConfig: store.storeConfig,
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // Fetch all stored orders
  app.get('/api/orders', (_req: Request, res: Response) => {
    res.json({
      orders: sortOrders(store.orders),
      deletedIds: store.deletedIds,
      storeConfig: store.storeConfig,
    });
  });

  // Fetch / update store hours & config (cross-device even when Firestore is at limit)
  app.get('/api/store-config', (_req: Request, res: Response) => {
    res.json({ storeConfig: store.storeConfig || null });
  });

  app.post('/api/store-config', (req: Request, res: Response) => {
    const clean = sanitizeStoreConfig(req.body);
    if (!clean) {
      res.status(400).json({ error: 'Invalid store config payload' });
      return;
    }

    if (!store.storeConfig || clean.updatedAtMs >= store.storeConfig.updatedAtMs) {
      store.storeConfig = clean;
      persistStore();
      broadcast({ type: 'store_config', storeConfig: clean });
    }

    res.json({ ok: true, storeConfig: store.storeConfig });
  });

  // Submit / upsert a single order
  app.post('/api/orders', (req: Request, res: Response) => {
    const clean = sanitizeOrderInput(req.body);
    if (!clean) {
      res.status(400).json({ error: 'Invalid order payload' });
      return;
    }

    const { order, changed } = upsertOrder(clean, true);
    if (changed) {
      persistStore();
      broadcast({ type: 'upsert', order });
    }
    res.status(201).json({ ok: true, order });
  });

  // Merge a batch of orders (e.g. from localStorage or Firestore recovery)
  app.post('/api/orders/sync-batch', (req: Request, res: Response) => {
    const incomingList = Array.isArray(req.body?.orders) ? req.body.orders.slice(0, MAX_ORDERS) : [];
    const updatedOrders: StoredOrder[] = [];

    for (const rawItem of incomingList) {
      const clean = sanitizeOrderInput(rawItem);
      if (!clean) continue;
      const { order, changed } = upsertOrder(clean, false);
      if (changed) {
        updatedOrders.push(order);
      }
    }

    if (updatedOrders.length > 0) {
      persistStore();
      broadcast({
        type: 'snapshot',
        orders: store.orders,
        deletedIds: store.deletedIds,
      });
    }

    res.json({
      ok: true,
      mergedCount: updatedOrders.length,
      orders: sortOrders(store.orders),
      deletedIds: store.deletedIds,
    });
  });

  // Clear all orders
  app.post('/api/orders/clear', (_req: Request, res: Response) => {
    const clearedIds = store.orders.map((o) => o.id);
    for (const id of clearedIds) {
      if (!store.deletedIds.includes(id)) {
        store.deletedIds.push(id);
      }
    }
    store.orders = [];
    persistStore();
    broadcast({ type: 'clear', clearedIds });
    res.json({ ok: true, clearedCount: clearedIds.length });
  });

  // Update status, payment verification, or Firestore sync flag
  app.patch('/api/orders/:id', (req: Request, res: Response) => {
    const orderId = String(req.params.id || '').trim();
    if (!ORDER_ID_RE.test(orderId)) {
      res.status(400).json({ error: 'Invalid order ID' });
      return;
    }

    const idx = store.orders.findIndex((o) => o.id === orderId);
    if (idx === -1) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const current = store.orders[idx];
    const body = (req.body || {}) as Record<string, unknown>;
    const updated: StoredOrder = { ...current };
    let changed = false;

    if (typeof body.status === 'string' && ALLOWED_STATUSES.has(body.status) && body.status !== current.status) {
      updated.status = body.status;
      changed = true;
    }
    if (typeof body.paymentVerified === 'boolean' && body.paymentVerified !== current.paymentVerified) {
      updated.paymentVerified = body.paymentVerified;
      changed = true;
    }
    if (typeof body.firestoreSynced === 'boolean' && body.firestoreSynced !== current.firestoreSynced) {
      updated.firestoreSynced = body.firestoreSynced;
      changed = true;
    }

    if (changed) {
      updated.updatedAtMs =
        typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs)
          ? Math.max(current.updatedAtMs, body.updatedAtMs)
          : Date.now();
      store.orders[idx] = updated;
      persistStore();
      broadcast({ type: 'upsert', order: updated });
    }

    res.json({ ok: true, order: updated });
  });

  // Delete a single order
  app.delete('/api/orders/:id', (req: Request, res: Response) => {
    const orderId = String(req.params.id || '').trim();
    if (!ORDER_ID_RE.test(orderId)) {
      res.status(400).json({ error: 'Invalid order ID' });
      return;
    }

    const beforeLen = store.orders.length;
    store.orders = store.orders.filter((o) => o.id !== orderId);
    if (!store.deletedIds.includes(orderId)) {
      store.deletedIds.push(orderId);
    }

    if (store.orders.length !== beforeLen) {
      persistStore();
      broadcast({ type: 'delete', id: orderId });
    }

    res.json({ ok: true });
  });

  // Mount Vite middleware in development, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Honey Bakes server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
