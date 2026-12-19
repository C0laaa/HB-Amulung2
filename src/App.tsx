import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ShoppingBag,
  Search,
  Coffee,
  Utensils,
  MapPin,
  Clock,
  Info,
  Heart,
  LogOut,
  UserCheck,
  Cake
} from 'lucide-react';
import { MenuItem, CartItem, Order, OrderStatus, CustomerAccount, AdminNotification, StoreConfig } from './types';
import { isStoreCurrentlyOpen } from './utils/storeHours';
import { MENU_ITEMS } from './data';
import MenuItemCard from './components/MenuItemCard';
import DrinkCustomizerModal from './components/DrinkCustomizerModal';
import MealDetailModal from './components/MealDetailModal';
import CartDrawer from './components/CartDrawer';
import { CafeLogo } from './components/CafeLogo';
import AdminPanel from './components/AdminPanel';
import LoginGateway from './components/LoginGateway';
import CustomerAccountModal from './components/CustomerAccountModal';
import CategorySliderBar from './components/CategorySliderBar';
import {
  notifyCustomerOrderStatus,
  notifyAdminNewOrder,
  requestNotificationPermission
} from './utils/pushNotifications';
import {
  db,

  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  limit,
  writeBatch
} from './lib/firebase';
import {
  isFirestoreQuotaError,
  markFirestoreQuotaExceeded,
  isFirestoreInQuotaCooldown,
  clearFirestoreQuotaCooldown,
  loadDeletedOrderIds,
  saveDeletedOrderIds,
  addDeletedOrderId,
  removeDeletedOrderId,
  loadOrdersFromLocalStorage,
  saveOrdersToLocalStorage,
  mergeOrders,
  postOrdersBroadcast,
  listenOrdersBroadcast,
  relayUpsertOrder,
  relaySyncBatchOrders,
  relayPatchOrder,
  relayDeleteOrder,
  relayClearOrders,
  relaySaveStoreConfig,
  subscribeToOrderRelay
} from './utils/orderRelay';

function sanitizeForFirestore<T>(data: T): T {
  if (data === undefined) {
    return null as any;
  }
  if (data === null || typeof data !== 'object') {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map(item => sanitizeForFirestore(item)) as any;
  }
  const cleaned: Record<string, any> = {};
  for (const key of Object.keys(data as Record<string, any>)) {
    const val = (data as Record<string, any>)[key];
    if (val !== undefined) {
      cleaned[key] = sanitizeForFirestore(val);
    }
  }
  return cleaned as T;
}

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  // Customer Account State
  const [customerAccount, setCustomerAccount] = useState<CustomerAccount | null>(() => {
    try {
      const saved = localStorage.getItem('honey_bakes_customer_account');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.isLoggedIn && parsed.name) {
          return parsed;
        }
      }
    } catch (e) {
      console.error('Error parsing customer account:', e);
    }
    return null;
  });

  // Portal & Role States: Only persist active role if user is authorized / logged in
  const [userRole, setUserRole] = useState<'gateway' | 'customer' | 'admin'>(() => {
    try {
      const savedRole = localStorage.getItem('honey_bakes_role');
      if (savedRole === 'admin') {
        return 'admin';
      }
      if (savedRole === 'customer') {
        const savedAccount = localStorage.getItem('honey_bakes_customer_account');
        if (savedAccount) {
          const parsed = JSON.parse(savedAccount);
          if (parsed && parsed.isLoggedIn && parsed.name) {
            return 'customer';
          }
        }
      }
    } catch (e) {
      console.error('Error reading saved userRole:', e);
    }
    return 'gateway';
  });

  const [customerName, setCustomerName] = useState<string>(() => {
    const savedAcct = localStorage.getItem('honey_bakes_customer_account');
    if (savedAcct) {
      try {
        const parsed = JSON.parse(savedAcct);
        if (parsed?.name) return parsed.name;
      } catch (e) {}
    }
    return '';
  });

  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);
  const [accountModalRequired, setAccountModalRequired] = useState<boolean>(false);

  // Synchronize role storage whenever userRole changes
  useEffect(() => {
    try {
      localStorage.setItem('honey_bakes_role', userRole);
    } catch (e) {}
  }, [userRole]);

  const handleSelectRole = (role: 'customer' | 'admin', account?: CustomerAccount) => {
    if (role === 'customer') {
      if (account && account.isLoggedIn) {
        setCustomerAccount(account);
        setCustomerName(account.name);
        try {
          localStorage.setItem('honey_bakes_customer_account', JSON.stringify(account));
          localStorage.setItem('honey_bakes_customer_name', account.name);
          localStorage.setItem('honey_bakes_role', 'customer');
        } catch (e) {}
        setUserRole('customer');
        setCurrentTab('drinks');
      } else {
        // Must authenticate first — keep on gateway
        setUserRole('gateway');
      }
    } else {
      setUserRole('admin');
      try {
        localStorage.setItem('honey_bakes_role', 'admin');
      } catch (e) {}
    }
  };

  const handleSaveAccount = async (newAccount: CustomerAccount) => {
    setCustomerAccount(newAccount);
    setCustomerName(newAccount.name);
    try {
      localStorage.setItem('honey_bakes_customer_account', JSON.stringify(newAccount));
      localStorage.setItem('honey_bakes_customer_name', newAccount.name);
    } catch (e) {
      console.error('Failed to save customer account', e);
    }

    if (db && newAccount.email) {
      try {
        const custRef = doc(db, 'customers', newAccount.email.toLowerCase());
        await setDoc(custRef, sanitizeForFirestore({
          id: newAccount.id,
          name: newAccount.name,
          email: newAccount.email.toLowerCase(),
          phone: newAccount.phone || null,
          password: newAccount.password || null,
          createdAt: newAccount.createdAt,
          updatedAt: new Date().toISOString()
        }), { merge: true });
      } catch (err) {
        console.warn('Failed to sync customer account to Firestore:', err);
      }
    }

    setIsAccountModalOpen(false);
    setAccountModalRequired(false);
    setCurrentTab('drinks');
  };

  const handleSignOutCustomer = () => {
    setCustomerAccount(null);
    setCustomerName('');
    try {
      localStorage.removeItem('honey_bakes_customer_account');
      localStorage.removeItem('honey_bakes_customer_name');
      localStorage.setItem('honey_bakes_role', 'gateway');
    } catch (e) {}
    setIsAccountModalOpen(false);
    setUserRole('gateway');
  };

  // Navigation states: 'drinks' | 'meals' | 'pastries'
  const [currentTab, setCurrentTab] = useState<'drinks' | 'meals' | 'pastries'>('drinks');
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Cart and Detail States
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedDrink, setSelectedDrink] = useState<MenuItem | null>(null);
  const [selectedMeal, setSelectedMeal] = useState<MenuItem | null>(null);
  const [isCartOpen, setIsCartOpen] = useState<boolean>(false);
  const [cartDrawerTab, setCartDrawerTab] = useState<'cart' | 'history'>('cart');
  const [showHeartAlert, setShowHeartAlert] = useState<boolean>(false);

  // Admin & Orders States
  const [orders, setOrders] = useState<Order[]>(() => loadOrdersFromLocalStorage());
  const ordersRef = useRef<Order[]>(orders);
  useEffect(() => {
    ordersRef.current = orders;
  }, [orders]);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const deletedOrderIdsRef = useRef<Set<string>>(loadDeletedOrderIds());
  const syncInFlightRef = useRef<boolean>(false);

  // Real-time Notification States
  const [adminNotifications, setAdminNotifications] = useState<AdminNotification[]>([]);

  // Store Configuration State (Hours, Open Status, Location)
  const [storeConfig, setStoreConfig] = useState<StoreConfig>(() => {
    try {
      const saved = localStorage.getItem('honey_bakes_store_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.openingTime && parsed.closingTime) {
          return parsed;
        }
      }
    } catch (e) {}
    return {
      openingTime: '8:00 AM',
      closingTime: '8:30 PM',
      isOpenManualOverride: 'auto',
      address: 'Zone 5, Calamagui, Amulung, Cagayan'
    };
  });

  const storeConfigRef = useRef<StoreConfig>(storeConfig);
  useEffect(() => {
    storeConfigRef.current = storeConfig;
  }, [storeConfig]);

  const applyStoreConfigIfNewer = (incoming?: StoreConfig | null) => {
    if (!incoming || !incoming.openingTime || !incoming.closingTime) return;
    setStoreConfig((prev) => {
      const prevTs = prev.updatedAtMs || 0;
      const incomingTs = incoming.updatedAtMs || 0;
      // Reject older or untimestamped updates when we already have a newer timestamped config
      if (prevTs > 0 && incomingTs < prevTs) {
        return prev;
      }
      // Also avoid pointless state churn if identical
      if (
        prev.openingTime === incoming.openingTime &&
        prev.closingTime === incoming.closingTime &&
        (prev.isOpenManualOverride || 'auto') === (incoming.isOpenManualOverride || 'auto') &&
        (prev.address || '') === (incoming.address || '') &&
        prevTs === incomingTs
      ) {
        return prev;
      }
      try {
        localStorage.setItem('honey_bakes_store_config', JSON.stringify(incoming));
      } catch (e) {}
      return incoming;
    });
  };

  const handleUpdateStoreConfig = async (newConfig: StoreConfig) => {
    const stampedConfig: StoreConfig = {
      ...newConfig,
      updatedAtMs: Date.now()
    };
    setStoreConfig(stampedConfig);
    storeConfigRef.current = stampedConfig;
    try {
      localStorage.setItem('honey_bakes_store_config', JSON.stringify(stampedConfig));
      const channel = new BroadcastChannel('honey_bakes_store_config_channel');
      channel.postMessage(stampedConfig);
      channel.close();
    } catch (e) {}

    // Always sync store hours through the server relay so customers on all devices
    // receive updates immediately even when Firestore is at its limit.
    relaySaveStoreConfig(stampedConfig).catch(() => {});

    if (db && !isFirestoreInQuotaCooldown()) {
      try {
        await setDoc(doc(db, 'settings', 'store_config'), sanitizeForFirestore(stampedConfig), { merge: true });
        clearFirestoreQuotaCooldown();
      } catch (err) {
        if (isFirestoreQuotaError(err)) markFirestoreQuotaExceeded();
        console.warn('Firestore store config save skipped (synced via relay):', err);
      }
    }
  };

  useEffect(() => {
    let unsubFirestore: (() => void) | null = null;
    if (db) {
      try {
        unsubFirestore = onSnapshot(
          doc(db, 'settings', 'store_config'),
          (snap) => {
            if (snap.exists()) {
              const data = snap.data() as StoreConfig;
              const incomingTs = data?.updatedAtMs || 0;
              const currentTs = storeConfigRef.current.updatedAtMs || 0;
              applyStoreConfigIfNewer(data);
              // Only mirror Firestore -> server relay if Firestore copy is strictly newer (never push stale untimestamped docs)
              if (data && data.openingTime && data.closingTime && incomingTs > 0 && incomingTs >= currentTs) {
                relaySaveStoreConfig(data).catch(() => {});
              }
            }
          },
          (error) => {
            if (isFirestoreQuotaError(error)) markFirestoreQuotaExceeded();
            console.warn('Firestore settings listener notice:', error?.message || error);
          }
        );
      } catch (e) {
        console.warn('Firestore settings listener notice:', e);
      }
    }

    const channel = new BroadcastChannel('honey_bakes_store_config_channel');
    channel.onmessage = (event) => {
      if (event.data) {
        applyStoreConfigIfNewer(event.data as StoreConfig);
      }
    };

    const handleStorageConfig = (e: StorageEvent) => {
      if (e.key === 'honey_bakes_store_config' && e.newValue) {
        try {
          applyStoreConfigIfNewer(JSON.parse(e.newValue) as StoreConfig);
        } catch {}
      }
    };
    window.addEventListener('storage', handleStorageConfig);

    return () => {
      if (unsubFirestore) unsubFirestore();
      channel.close();
      window.removeEventListener('storage', handleStorageConfig);
    };
  }, []);

  // Periodic timer to re-evaluate store hours status every minute
  const [, setCurrentMinuteTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentMinuteTick(t => t + 1);
    }, 30000); // Check every 30 seconds
    return () => clearInterval(timer);
  }, []);

  const storeStatus = isStoreCurrentlyOpen(storeConfig);
  const [menuItems, setMenuItems] = useState<MenuItem[]>(() => {
    const removedIds = new Set(['pistachio-cheesecake', 'honey-signature-cheesecake']);
    const defaultMap = new Map(MENU_ITEMS.map(item => [item.id, item]));
    const saved = localStorage.getItem('honey_bakes_menu_items');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const cleaned = parsed.filter((item: any) => !removedIds.has(item.id));
          const existingIds = new Set(cleaned.map((i: any) => i.id));
          const missingDefaults = MENU_ITEMS.filter(item => !existingIds.has(item.id) && !removedIds.has(item.id));
          
          const merged = cleaned.map((item: MenuItem) => {
            const def = defaultMap.get(item.id);
            if (def) {
              return {
                ...def,
                ...item,
                availability: item.availability !== undefined ? item.availability : def.availability,
                image: (item.image !== undefined && item.image !== '') ? item.image : def.image,
              };
            }
            return item;
          });

          return [...merged, ...missingDefaults];
        }
      } catch (e) {
        console.error('Error parsing stored menu items:', e);
      }
    }
    return MENU_ITEMS.filter(item => !removedIds.has(item.id));
  });

  // Subscribe to real-time Firestore menu_items updates so customer and admin are always in sync
  useEffect(() => {
    if (!db) return;
    const menuRef = collection(db, 'menu_items');
    const unsubscribe = onSnapshot(
      menuRef,
      (snapshot) => {
        if (!snapshot.empty) {
          const fetchedItems: MenuItem[] = [];
          snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            // Carefully resolve prices object so omitted or deleted sizes are never resurrected
            let resolvedPrices: { small?: number; medium?: number } | undefined = undefined;
            if (data.prices && typeof data.prices === 'object') {
              resolvedPrices = {};
              if (data.prices.small !== undefined && data.prices.small !== null && Number(data.prices.small) > 0) {
                resolvedPrices.small = Number(data.prices.small);
              }
              if (data.prices.medium !== undefined && data.prices.medium !== null && Number(data.prices.medium) > 0) {
                resolvedPrices.medium = Number(data.prices.medium);
              }
            }

            fetchedItems.push({
              id: docSnap.id,
              name: data.name || '',
              description: data.description || '',
              type: data.type || 'drink',
              category: data.category || 'Signatures',
              prices: resolvedPrices,
              price: data.price !== undefined ? Number(data.price) : undefined,
              availability: data.availability,
              isAvailable: data.isAvailable !== undefined ? data.isAvailable : true,
              popular: data.popular,
              image: data.image
            } as MenuItem);
          });

          if (fetchedItems.length > 0) {
            setMenuItems(prev => {
              const firestoreMap = new Map(fetchedItems.map(item => [item.id, item]));
              const updatedList = prev.map(localItem => {
                const remoteItem = firestoreMap.get(localItem.id);
                if (!remoteItem) return localItem;
                return {
                  ...localItem,
                  ...remoteItem,
                  availability: remoteItem.availability !== undefined ? remoteItem.availability : localItem.availability,
                  image: (remoteItem.image && typeof remoteItem.image === 'string' && remoteItem.image.trim().length > 0)
                    ? remoteItem.image.trim()
                    : localItem.image,
                  prices: remoteItem.prices !== undefined ? remoteItem.prices : localItem.prices
                };
              });
              // Also include any newly added items in Firestore not present locally
              fetchedItems.forEach(item => {
                if (!updatedList.some(existing => existing.id === item.id)) {
                  updatedList.push(item);
                }
              });
              try {
                localStorage.setItem('honey_bakes_menu_items', JSON.stringify(updatedList));
              } catch (e) {}
              return updatedList;
            });
          }
        }
      },
      (error) => {
        console.warn('Firestore menu items listener error:', error);
      }
    );

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('honey_bakes_menu_items', JSON.stringify(menuItems));
    } catch (e) {
      console.error('Failed to save menuItems to localStorage', e);
    }
  }, [menuItems]);

  const handleUpdateMenuItem = async (updatedItem: MenuItem) => {
    const updated = menuItems.map(item => item.id === updatedItem.id ? updatedItem : item);
    setMenuItems(updated);
    broadcastMenuItemsUpdate(updated);

    if (db) {
      try {
        // Use setDoc WITHOUT { merge: true } so removed sizes (like small) are not merged/kept
        await setDoc(doc(db, 'menu_items', updatedItem.id), sanitizeForFirestore(updatedItem));
      } catch (err) {
        console.warn('Firestore update menu item skipped (quota/offline):', err);
      }
    }
  };

  const handleAddMenuItem = async (newItem: MenuItem) => {
    const updated = [newItem, ...menuItems];
    setMenuItems(updated);
    broadcastMenuItemsUpdate(updated);
    if (db) {
      try {
        await setDoc(doc(db, 'menu_items', newItem.id), sanitizeForFirestore(newItem));
      } catch (err) {
        console.warn('Firestore add menu item skipped (quota/offline):', err);
      }
    }
  };

  const handleDeleteMenuItem = async (itemId: string) => {
    const updated = menuItems.filter(item => item.id !== itemId);
    setMenuItems(updated);
    broadcastMenuItemsUpdate(updated);
    if (db) {
      try {
        await deleteDoc(doc(db, 'menu_items', itemId));
      } catch (err) {
        console.warn('Firestore delete menu item skipped (quota/offline):', err);
      }
    }
  };

  const handleResetMenu = async () => {
    const defaults = MENU_ITEMS.filter(item => item.id !== 'pistachio-cheesecake' && item.id !== 'honey-signature-cheesecake');
    setMenuItems(defaults);
    broadcastMenuItemsUpdate(defaults);
    if (db) {
      try {
        const batch = writeBatch(db);
        defaults.forEach(item => {
          batch.set(doc(db, 'menu_items', item.id), sanitizeForFirestore(item));
        });
        await batch.commit();
      } catch (err) {
        console.warn('Firestore reset menu skipped (quota/offline):', err);
      }
    }
  };

  // Helper to sync menu changes across tabs & local storage
  const broadcastMenuItemsUpdate = (updatedMenu: MenuItem[]) => {
    try {
      localStorage.setItem('honey_bakes_menu_items', JSON.stringify(updatedMenu));
      window.dispatchEvent(new Event('honey_bakes_menu_items_changed'));
    } catch (e) {
      console.warn('Failed to save menu items to localStorage:', e);
    }
  };

  // Helper to sync order changes across tabs & safe local storage
  const broadcastOrdersUpdate = (updatedOrders: Order[]) => {
    saveOrdersToLocalStorage(updatedOrders);
    try {
      window.dispatchEvent(new Event('honey_bakes_orders_changed'));
    } catch (e) {
      console.warn('Failed to dispatch local orders event:', e);
    }
  };

  // Helper to flush any orders that failed to save to Firestore once quota resets
  const flushPendingOrdersToFirestore = async (candidateOrders: Order[]) => {
    if (!db || syncInFlightRef.current || isFirestoreInQuotaCooldown()) return;
    const unsynced = candidateOrders.filter(
      (o) => !o.firestoreSynced && !deletedOrderIdsRef.current.has(o.id)
    );
    if (unsynced.length === 0) return;

    syncInFlightRef.current = true;
    try {
      for (const order of unsynced.slice(0, 5)) {
        if (isFirestoreInQuotaCooldown()) break;
        try {
          await setDoc(doc(db, 'orders', order.id), sanitizeForFirestore({ ...order, firestoreSynced: true }));
          clearFirestoreQuotaCooldown();
          const syncedAt = Date.now();
          setOrders((prev) => {
            const next = prev.map((o) =>
              o.id === order.id ? { ...o, firestoreSynced: true, updatedAtMs: Math.max(o.updatedAtMs || 0, syncedAt) } : o
            );
            saveOrdersToLocalStorage(next);
            return next;
          });
          relayPatchOrder(order.id, { firestoreSynced: true });
        } catch (err) {
          if (isFirestoreQuotaError(err)) {
            markFirestoreQuotaExceeded();
          }
          break;
        }
      }
    } finally {
      syncInFlightRef.current = false;
    }
  };

  // Subscribe to local storage, BroadcastChannel, and cross-tab events for instant sync
  useEffect(() => {
    const syncOrdersFromStorage = () => {
      const parsed = loadOrdersFromLocalStorage();
      setOrders((prev) => mergeOrders(prev, parsed, deletedOrderIdsRef.current));
    };

    const syncMenuFromStorage = () => {
      try {
        const saved = localStorage.getItem('honey_bakes_menu_items');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMenuItems(parsed);
          }
        }
      } catch (e) {
        console.warn('Error reading menu items from localStorage sync:', e);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'honey_bakes_orders') {
        syncOrdersFromStorage();
      }
      if (e.key === 'honey_bakes_menu_items') {
        syncMenuFromStorage();
      }
      if (e.key === 'honey_bakes_deleted_order_ids') {
        deletedOrderIdsRef.current = loadDeletedOrderIds();
        setOrders((prev) => prev.filter((o) => !deletedOrderIdsRef.current.has(o.id)));
      }
    };

    const unsubscribeBroadcast = listenOrdersBroadcast((event) => {
      if (event.type === 'upsert') {
        deletedOrderIdsRef.current.delete(event.order.id);
        setOrders((prev) => {
          const next = mergeOrders(prev, [event.order], deletedOrderIdsRef.current);
          saveOrdersToLocalStorage(next);
          return next;
        });
      } else if (event.type === 'delete') {
        deletedOrderIdsRef.current.add(event.id);
        saveDeletedOrderIds(deletedOrderIdsRef.current);
        setOrders((prev) => {
          const next = prev.filter((o) => o.id !== event.id);
          saveOrdersToLocalStorage(next);
          return next;
        });
      } else if (event.type === 'clear') {
        (event.clearedIds || []).forEach((id) => deletedOrderIdsRef.current.add(id));
        saveDeletedOrderIds(deletedOrderIdsRef.current);
        setOrders([]);
        saveOrdersToLocalStorage([]);
      } else if (event.type === 'snapshot') {
        if (event.deletedIds) {
          event.deletedIds.forEach((id) => deletedOrderIdsRef.current.add(id));
          saveDeletedOrderIds(deletedOrderIdsRef.current);
        }
        setOrders((prev) => {
          const next = mergeOrders(prev, event.orders, deletedOrderIdsRef.current);
          saveOrdersToLocalStorage(next);
          return next;
        });
      }
    });

    window.addEventListener('storage', handleStorage);
    window.addEventListener('honey_bakes_orders_changed', syncOrdersFromStorage);
    window.addEventListener('honey_bakes_menu_items_changed', syncMenuFromStorage);

    return () => {
      unsubscribeBroadcast();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('honey_bakes_orders_changed', syncOrdersFromStorage);
      window.removeEventListener('honey_bakes_menu_items_changed', syncMenuFromStorage);
    };
  }, []);

  // Subscribe to server-side Order Relay (SSE + polling fallback) so orders reach Admin
  // across ALL devices even when Firestore quota is exhausted.
  useEffect(() => {
    // Push any local-only orders to the server relay on startup so nothing is trapped on one device
    const initialLocal = loadOrdersFromLocalStorage();
    if (initialLocal.length > 0) {
      relaySyncBatchOrders(initialLocal).catch(() => {});
    }

    const unsubscribeRelay = subscribeToOrderRelay((event) => {
      if (event.type === 'snapshot') {
        if (event.storeConfig) {
          applyStoreConfigIfNewer(event.storeConfig);
        } else if (localStorage.getItem('honey_bakes_role') === 'admin' && storeConfigRef.current.openingTime && storeConfigRef.current.closingTime) {
          // Seed relay from admin's active storeConfig if server doesn't have one yet
          relaySaveStoreConfig({
            ...storeConfigRef.current,
            updatedAtMs: storeConfigRef.current.updatedAtMs || Date.now()
          }).catch(() => {});
        }
        if (event.deletedIds && event.deletedIds.length > 0) {
          event.deletedIds.forEach((id) => deletedOrderIdsRef.current.add(id));
          saveDeletedOrderIds(deletedOrderIdsRef.current);
        }
        setOrders((prev) => {
          const next = mergeOrders(prev, event.orders, deletedOrderIdsRef.current);
          saveOrdersToLocalStorage(next);
          return next;
        });
      } else if (event.type === 'store_config') {
        applyStoreConfigIfNewer(event.storeConfig);
      } else if (event.type === 'upsert') {
        deletedOrderIdsRef.current.delete(event.order.id);
        setOrders((prev) => {
          const next = mergeOrders(prev, [event.order], deletedOrderIdsRef.current);
          saveOrdersToLocalStorage(next);
          return next;
        });
      } else if (event.type === 'delete') {
        deletedOrderIdsRef.current.add(event.id);
        saveDeletedOrderIds(deletedOrderIdsRef.current);
        setOrders((prev) => {
          const next = prev.filter((o) => o.id !== event.id);
          saveOrdersToLocalStorage(next);
          return next;
        });
      } else if (event.type === 'clear') {
        (event.clearedIds || []).forEach((id) => deletedOrderIdsRef.current.add(id));
        saveDeletedOrderIds(deletedOrderIdsRef.current);
        setOrders([]);
        saveOrdersToLocalStorage([]);
      }
    });

    return () => unsubscribeRelay();
  }, []);

  // Subscribe to real-time Firestore orders updates and MERGE (never overwrite local/relay orders!)
  useEffect(() => {
    if (!db) return;
    const ordersRefCol = collection(db, 'orders');
    const mockOrderIds = new Set(['HBC-2941', 'HBC-4832', 'HBC-9103', 'HBC-8012']);
    
    let unsubscribe: (() => void) | null = null;
    try {
      const ordersQuery = query(ordersRefCol, limit(100));
      unsubscribe = onSnapshot(
        ordersQuery,
        (snapshot) => {
          clearFirestoreQuotaCooldown();
          const fetchedOrders: Order[] = [];
          const nowLocal = new Date();
          const todayLocalStr = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;

          snapshot.forEach((docSnap) => {
            if (mockOrderIds.has(docSnap.id) || deletedOrderIdsRef.current.has(docSnap.id)) {
              return;
            }
            const data = docSnap.data();
            fetchedOrders.push({
              id: docSnap.id,
              customerName: data.customerName || 'Walk-In Customer',
              customerPhone: data.customerPhone || data.phone || '',
              items: data.items || [],
              totalPrice: data.totalPrice || 0,
              status: data.status || 'Pending',
              createdAt: data.createdAt || '',
              orderDate: data.orderDate || todayLocalStr,
              serviceType: data.serviceType || 'Pickup',
              address: data.address,
              receiptImage: data.receiptImage,
              paymentVerified: data.paymentVerified || false,
              coordinates: data.coordinates,
              deliveryDistanceKm: data.deliveryDistanceKm,
              deliveryFee: data.deliveryFee,
              createdAtMs: typeof data.createdAtMs === 'number' ? data.createdAtMs : 0,
              updatedAtMs: typeof data.updatedAtMs === 'number' ? data.updatedAtMs : 0,
              firestoreSynced: true
            } as Order);
          });

          setOrders((prev) => {
            const merged = mergeOrders(prev, fetchedOrders, deletedOrderIdsRef.current);
            saveOrdersToLocalStorage(merged);
            // If Firestore is back online, flush any unsynced relay/local orders up to Firestore
            flushPendingOrdersToFirestore(merged).catch(() => {});
            return merged;
          });

          // Also ensure the server relay has any orders fetched from Firestore
          if (fetchedOrders.length > 0) {
            relaySyncBatchOrders(fetchedOrders).catch(() => {});
          }
        },
        (error) => {
          if (isFirestoreQuotaError(error)) {
            markFirestoreQuotaExceeded();
          }
          console.warn('Firestore orders sync operating via server relay fallback:', error?.message || 'Quota or network pause');
        }
      );
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaExceeded();
      }
      console.warn('Firestore subscription notice:', err);
    }

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // Load cart, active order ID, and role from localStorage on mount
  useEffect(() => {
    try {
      const savedCart = localStorage.getItem('honey_bakes_cart');
      if (savedCart) {
        setCart(JSON.parse(savedCart));
      }

      const savedActiveOrderId = localStorage.getItem('honey_bakes_active_order_id');
      if (savedActiveOrderId) {
        setActiveOrderId(savedActiveOrderId);
      }

      // Restore cart and active order ID
    } catch (e) {
      console.error('Failed to load storage values on mount', e);
    }
  }, []);

  // Save state properties on changes
  useEffect(() => {
    try {
      localStorage.setItem('honey_bakes_role', userRole);
    } catch (e) {
      console.error('Failed to save userRole to localStorage', e);
    }
  }, [userRole]);

  useEffect(() => {
    try {
      localStorage.setItem('honey_bakes_cart', JSON.stringify(cart));
    } catch (e) {
      console.error('Failed to save cart to localStorage', e);
    }
  }, [cart]);

  useEffect(() => {
    saveOrdersToLocalStorage(orders);
  }, [orders]);

  useEffect(() => {
    try {
      if (activeOrderId) {
        localStorage.setItem('honey_bakes_active_order_id', activeOrderId);
      } else {
        localStorage.removeItem('honey_bakes_active_order_id');
      }
    } catch (e) {
      console.error('Failed to save activeOrderId to localStorage', e);
    }
  }, [activeOrderId]);

  // Track customer order status updates and dispatch Web Push notification when updated (even when phone is closed)
  const prevOrderStatusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeOrderId) {
      prevOrderStatusRef.current = null;
      return;
    }
    const currentOrder = orders.find(o => o.id === activeOrderId);
    if (currentOrder && currentOrder.status) {
      if (prevOrderStatusRef.current && prevOrderStatusRef.current !== currentOrder.status) {
        notifyCustomerOrderStatus(currentOrder.id, currentOrder.status);
      }
      prevOrderStatusRef.current = currentOrder.status;
    }
  }, [orders, activeOrderId]);


  // Dynamically set category to 'All' when tab changes
  useEffect(() => {
    setActiveCategory('All');
  }, [currentTab]);

  // Group and Category Lists with dynamic categories from added items
  const baseDrinkCategories = ['Signatures', 'Classics', 'Non-Coffee'];
  const baseMealCategories = ['Mains', 'All Day Breakfast', 'Sandwich', 'Salad and Starter', 'Pasta'];
  const basePastryCategories = ['Cheesecakes', 'Crepe & Specialty Cakes', 'Fresh Pastries'];

  const currentTabType = currentTab === 'drinks' ? 'drink' : currentTab === 'meals' ? 'meal' : 'pastry';
  const tabItemCategories = menuItems
    .filter(i => i.type === currentTabType || (currentTab === 'pastries' && basePastryCategories.includes(i.category)))
    .map(i => i.category)
    .filter(Boolean);

  const currentBase = currentTab === 'drinks' 
    ? baseDrinkCategories 
    : currentTab === 'meals' 
      ? baseMealCategories 
      : currentTab === 'pastries'
        ? basePastryCategories
        : [];

  const currentCategories = ['All', ...Array.from(new Set([...currentBase, ...tabItemCategories]))];

  // Filter items based on active tab, category, and search query
  const filteredItems = menuItems.filter((item) => {
    // Tab match
    const isPastryCategory = basePastryCategories.includes(item.category);
    const matchesTab = (item.type === 'drink' && currentTab === 'drinks') || 
                       (item.type === 'meal' && !isPastryCategory && currentTab === 'meals') ||
                       ((item.type === 'pastry' || (item.type === 'meal' && isPastryCategory)) && currentTab === 'pastries');
    if (!matchesTab) return false;

    // Category match
    if (activeCategory !== 'All' && item.category !== activeCategory) return false;

    // Search Match
    if (searchQuery.trim() !== '') {
      const query = searchQuery.toLowerCase();
      const nameMatch = (item.name || '').toLowerCase().includes(query);
      const descMatch = (item.description || '').toLowerCase().includes(query);
      const catMatch = (item.category || '').toLowerCase().includes(query);
      return nameMatch || descMatch || catMatch;
    }

    return true;
  });

  // Cart manipulation handlers
  const handleAddToCart = (newCartItem: CartItem) => {
    setCart(prevCart => {
      const existingIndex = prevCart.findIndex(item => item.id === newCartItem.id);
      if (existingIndex > -1) {
        const updated = [...prevCart];
        updated[existingIndex].quantity += newCartItem.quantity;
        return updated;
      } else {
        return [...prevCart, newCartItem];
      }
    });
  };

  const handleUpdateQuantity = (id: string, newQty: number) => {
    if (newQty <= 0) {
      handleRemoveItem(id);
      return;
    }
    setCart(prevCart =>
      prevCart.map(item => (item.id === id ? { ...item, quantity: newQty } : item))
    );
  };

  const handleRemoveItem = (id: string) => {
    setCart(prevCart => prevCart.filter(item => item.id !== id));
  };

  const handleClearCart = () => {
    if (window.confirm('Are you sure you want to clear your current order summary?')) {
      setCart([]);
    }
  };

  const handleReorderItems = (reorderCartItems: CartItem[]) => {
    setCart(prevCart => {
      let updatedCart = [...prevCart];
      reorderCartItems.forEach(reItem => {
        const existingIdx = updatedCart.findIndex(c => c.id === reItem.id);
        if (existingIdx > -1) {
          updatedCart[existingIdx] = {
            ...updatedCart[existingIdx],
            quantity: updatedCart[existingIdx].quantity + reItem.quantity
          };
        } else {
          updatedCart.push({ ...reItem });
        }
      });
      return updatedCart;
    });

    setIsCartOpen(true);
  };

  // Order placing & POS management handlers
  const handleSubmitOrder = async (
    customerName: string,
    customerPhone: string,
    serviceType: 'Pickup' | 'Delivery',
    address?: string,
    receiptImage?: string,
    coordinates?: { lat: number; lng: number },
    deliveryDistanceKm?: number,
    deliveryFee?: number
  ) => {
    if (cart.length === 0) return;

    const ticketNum = Math.floor(1000 + Math.random() * 9000);
    const orderId = `HBC-${ticketNum}`;

    const now = new Date();
    const nowMs = now.getTime();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const newOrder: Order = {
      id: orderId,
      customerName: customerName.trim() || 'Walk-In Customer',
      customerPhone: customerPhone.trim() || '',
      items: [...cart],
      totalPrice: totalCartPrice + (deliveryFee || 0),
      status: 'Pending',
      createdAt: timeStr,
      orderDate: todayStr,
      serviceType,
      address,
      receiptImage,
      paymentVerified: false,
      coordinates,
      deliveryDistanceKm,
      deliveryFee,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      firestoreSynced: false
    };

    // Ensure order ID isn't blocked by a stale tombstone
    deletedOrderIdsRef.current.delete(orderId);
    removeDeletedOrderId(orderId);

    // Add real-time notification for Admin
    const adminNotif: AdminNotification = {
      id: 'notif-' + nowMs,
      orderId,
      customerName: newOrder.customerName,
      serviceType,
      totalPrice: newOrder.totalPrice,
      timestamp: timeStr,
      read: false
    };
    setAdminNotifications(prev => [adminNotif, ...prev]);

    // 1. Immediately update local state, localStorage & BroadcastChannel (never blocked by Firestore!)
    setOrders(prev => {
      const next = mergeOrders(prev, [newOrder], deletedOrderIdsRef.current);
      broadcastOrdersUpdate(next);
      return next;
    });
    postOrdersBroadcast({ type: 'upsert', order: newOrder });
    setActiveOrderId(orderId);
    setCart([]);
    setIsCartOpen(true);

    // Request notification permission so customer receives status alerts when phone is locked
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      requestNotificationPermission().catch(() => {});
    }

    // 2. Always deliver to the server-side relay so the Admin side receives the order
    //    in real time across devices even when Firestore has hit its daily limit.
    relayUpsertOrder(newOrder).catch(() => {});

    // 3. In parallel (non-blocking), attempt to persist to Firestore as well
    if (db && !isFirestoreInQuotaCooldown()) {
      setDoc(doc(db, 'orders', orderId), sanitizeForFirestore({ ...newOrder, firestoreSynced: true }))
        .then(() => {
          clearFirestoreQuotaCooldown();
          setOrders(prev => {
            const next = prev.map(o =>
              o.id === orderId ? { ...o, firestoreSynced: true } : o
            );
            saveOrdersToLocalStorage(next);
            return next;
          });
          relayPatchOrder(orderId, { firestoreSynced: true }).catch(() => {});
        })
        .catch((err) => {
          if (isFirestoreQuotaError(err)) {
            markFirestoreQuotaExceeded();
          }
          console.warn('Firestore save order skipped (quota/offline): delivered via order relay', err);
        });
    }
  };


  const handleUpdateOrderStatus = (orderId: string, status: OrderStatus) => {
    const updatedAtMs = Date.now();
    setOrders(prev => {
      const next = prev.map(o => o.id === orderId ? { ...o, status, updatedAtMs } : o);
      broadcastOrdersUpdate(next);
      return next;
    });
    const updatedOrder = ordersRef.current.find(o => o.id === orderId);
    if (updatedOrder) {
      postOrdersBroadcast({ type: 'upsert', order: { ...updatedOrder, status, updatedAtMs } });
    }
    relayPatchOrder(orderId, { status, updatedAtMs }).catch(() => {});

    if (db && !isFirestoreInQuotaCooldown()) {
      updateDoc(doc(db, 'orders', orderId), { status, updatedAtMs }).catch(err => {
        if (isFirestoreQuotaError(err)) markFirestoreQuotaExceeded();
        console.warn('Firestore update order status skipped (quota/offline): updated via relay', err);
      });
    }
  };

  const handleTogglePaymentVerification = (orderId: string) => {
    const target = ordersRef.current.find(o => o.id === orderId);
    const newVerified = target ? !target.paymentVerified : true;
    const updatedAtMs = Date.now();

    setOrders(prev => {
      const next = prev.map(o => o.id === orderId ? { ...o, paymentVerified: newVerified, updatedAtMs } : o);
      broadcastOrdersUpdate(next);
      return next;
    });
    if (target) {
      postOrdersBroadcast({ type: 'upsert', order: { ...target, paymentVerified: newVerified, updatedAtMs } });
    }
    relayPatchOrder(orderId, { paymentVerified: newVerified, updatedAtMs }).catch(() => {});

    if (db && !isFirestoreInQuotaCooldown()) {
      updateDoc(doc(db, 'orders', orderId), { paymentVerified: newVerified, updatedAtMs }).catch(err => {
        if (isFirestoreQuotaError(err)) markFirestoreQuotaExceeded();
        console.warn('Firestore payment verification update skipped (quota/offline): updated via relay', err);
      });
    }
  };

  const handleDeleteOrder = (orderId: string) => {
    deletedOrderIdsRef.current.add(orderId);
    addDeletedOrderId(orderId);
    setOrders(prev => {
      const next = prev.filter(o => o.id !== orderId);
      broadcastOrdersUpdate(next);
      return next;
    });
    if (activeOrderId === orderId) {
      setActiveOrderId(null);
    }
    postOrdersBroadcast({ type: 'delete', id: orderId });
    relayDeleteOrder(orderId).catch(() => {});

    if (db && !isFirestoreInQuotaCooldown()) {
      deleteDoc(doc(db, 'orders', orderId)).catch(err => {
        if (isFirestoreQuotaError(err)) markFirestoreQuotaExceeded();
        console.warn('Firestore delete order skipped (quota/offline): deleted via relay', err);
      });
    }
  };

  const handleClearAllOrders = async () => {
    const currentOrders = [...ordersRef.current];
    const clearedIds = currentOrders.map(o => o.id);
    clearedIds.forEach(id => deletedOrderIdsRef.current.add(id));
    saveDeletedOrderIds(deletedOrderIdsRef.current);

    setOrders([]);
    broadcastOrdersUpdate([]);
    setActiveOrderId(null);
    postOrdersBroadcast({ type: 'clear', clearedIds });
    relayClearOrders().catch(() => {});

    if (db && !isFirestoreInQuotaCooldown()) {
      try {
        const batch = writeBatch(db);
        currentOrders.forEach(o => {
          batch.delete(doc(db, 'orders', o.id));
        });
        await batch.commit();
      } catch (err) {
        if (isFirestoreQuotaError(err)) markFirestoreQuotaExceeded();
        console.warn('Firestore clear orders skipped (quota/offline): cleared via relay', err);
      }
    }
  };

  const handleCancelActiveOrder = () => {
    if (activeOrderId) {
      const activeOrderObj = orders.find(o => o.id === activeOrderId);
      if (activeOrderObj && (activeOrderObj.status === 'Pending' || activeOrderObj.status === 'Preparing')) {
        handleUpdateOrderStatus(activeOrderId, 'Cancelled');
      }
    }
    setActiveOrderId(null);
  };

  // Click handler on menu item card
  const handleItemClick = (item: MenuItem) => {
    const latestItem = menuItems.find(i => i.id === item.id) || item;
    if (latestItem.type === 'drink') {
      setSelectedDrink(latestItem);
    } else {
      setSelectedMeal(latestItem);
    }
  };

  const totalCartItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const totalCartPrice = cart.reduce((acc, item) => acc + (item.calculatedPrice * item.quantity), 0);

  if (userRole === 'gateway' || (userRole === 'customer' && (!customerAccount || !customerAccount.isLoggedIn))) {
    return <LoginGateway onSelectRole={handleSelectRole} savedAccount={customerAccount} />;
  }

  const isAdminMode = userRole === 'admin';

  return (
    <div className="min-h-screen bg-stone-100/70 py-0 md:py-6 px-0 md:px-6 flex justify-center items-start">
      <div ref={containerRef} className="w-full max-w-7xl bg-stone-50 md:rounded-3xl md:shadow-2xl h-[100dvh] md:h-[calc(100vh-3rem)] flex flex-col overflow-hidden border-0 md:border md:border-stone-200/80 relative">
        
        {isAdminMode ? (
          <AdminPanel
            orders={orders}
            onUpdateOrderStatus={handleUpdateOrderStatus}
            onTogglePaymentVerification={handleTogglePaymentVerification}
            onDeleteOrder={handleDeleteOrder}
            onClearAllOrders={handleClearAllOrders}
            onClose={() => setUserRole('gateway')}
            menuItems={menuItems}
            onUpdateMenuItem={handleUpdateMenuItem}
            onAddMenuItem={handleAddMenuItem}
            onDeleteMenuItem={handleDeleteMenuItem}
            onResetMenu={handleResetMenu}
            adminNotifications={adminNotifications}
            onClearNotifications={() => setAdminNotifications([])}
            storeConfig={storeConfig}
            onUpdateStoreConfig={handleUpdateStoreConfig}
          />
        ) : (
          <>
        {/* Cafe Header / Hero Cover */}
        <header className="bg-white border-b border-brand-border pt-4 pb-4 px-4 md:px-8 relative space-y-3 shadow-xs">
          {/* Top Row: Logo + Portal/Sign Out Buttons */}
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <CafeLogo className="mt-0.5 mb-1" />
              <p className="text-xs text-stone-500 font-medium flex items-center gap-1 truncate">
                <MapPin className="w-3.5 h-3.5 text-brand-accent shrink-0" /> {storeConfig.address || 'Zone 5, Calamagui, Amulung, Cagayan'}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Customer Sign Out / Switch Portal */}
              <button
                id="customer-signout-btn"
                onClick={handleSignOutCustomer}
                className="px-3 py-2 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded-xl border border-stone-200 transition-all active:scale-95 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                title="Sign out of customer account"
              >
                <LogOut className="w-3.5 h-3.5 text-stone-500" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>

          {/* Badges Row: Open Hours & Customer Account */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Quick timing alert */}
            <div className="flex items-center gap-1.5 text-[11px] text-brand-deep bg-brand-yellow/20 px-3 py-1.5 rounded-xl border border-brand-border/60 font-semibold">
              <Clock className="w-3.5 h-3.5 text-brand-gold shrink-0" />
              <span>Hours: {storeConfig.openingTime} – {storeConfig.closingTime}</span>
              {!storeStatus.isOpen ? (
                <span className="text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold border border-rose-200 ml-1 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block"></span>
                  Closed
                </span>
              ) : (
                <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold border border-emerald-200 ml-1 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>
                  Open Now
                </span>
              )}
            </div>

            {/* Customer Account Display Badge */}
            <div className="flex items-center gap-2 bg-brand-cream/40 border border-brand-border/70 rounded-xl px-3 py-1.5 text-xs">
              <UserCheck className="w-3.5 h-3.5 text-brand-gold shrink-0" />
              <span className="truncate max-w-[180px] sm:max-w-xs">
                Customer: <strong className="text-brand-dark font-bold">{customerAccount?.name || customerName}</strong>
                {customerAccount?.email && <span className="text-stone-400 font-normal hidden xl:inline"> ({customerAccount.email})</span>}
              </span>
              <button
                id="customer-account-btn"
                onClick={() => {
                  setAccountModalRequired(false);
                  setIsAccountModalOpen(true);
                }}
                className="text-[10px] font-extrabold text-brand-gold hover:text-brand-accent underline shrink-0 cursor-pointer ml-1"
              >
                Manage Profile
              </button>
            </div>
          </div>

          {/* Search bar */}
          <div className="relative max-w-3xl">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
            <input
              id="menu-search-input"
              type="text"
              placeholder={`Search ${currentTab === 'drinks' ? 'lattes, matchas...' : currentTab === 'meals' ? 'breakfast, sandwich...' : 'cheesecakes, croissants...'}`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-3 bg-stone-100/80 border border-stone-200/50 rounded-2xl text-xs focus:outline-none focus:border-brand-gold focus:bg-white text-stone-800 placeholder:text-stone-400 transition-all font-semibold"
            />
            {searchQuery && (
              <button
                id="clear-search-btn"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 text-xs font-bold"
              >
                Clear
              </button>
            )}
          </div>
        </header>

        {/* Tab Selection: Drinks vs Meals vs Pastries */}
        <div className="bg-white px-2.5 sm:px-4 pt-3 pb-0.5 border-b border-brand-border/40">
          <div className="flex bg-stone-100 rounded-2xl p-1 border border-stone-200/30 gap-1 overflow-x-auto scrollbar-none touch-pan-x items-center">
            <button
              id="tab-drinks"
              onClick={() => setCurrentTab('drinks')}
              className={`flex-1 shrink-0 px-3 py-2 rounded-xl font-bold text-[11px] sm:text-xs uppercase tracking-wide transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                currentTab === 'drinks'
                  ? 'bg-brand-gold text-white shadow-xs font-extrabold'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <Coffee className="w-3.5 h-3.5 shrink-0" />
              <span>Drinks</span>
            </button>
            <button
              id="tab-meals"
              onClick={() => setCurrentTab('meals')}
              className={`flex-1 shrink-0 px-3 py-2 rounded-xl font-bold text-[11px] sm:text-xs uppercase tracking-wide transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                currentTab === 'meals'
                  ? 'bg-brand-gold text-white shadow-xs font-extrabold'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <Utensils className="w-3.5 h-3.5 shrink-0" />
              <span>Meals</span>
            </button>
            <button
              id="tab-pastries"
              onClick={() => setCurrentTab('pastries')}
              className={`flex-1 shrink-0 px-3 py-2 rounded-xl font-bold text-[11px] sm:text-xs uppercase tracking-wide transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                currentTab === 'pastries'
                  ? 'bg-brand-gold text-white shadow-xs font-extrabold'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <Cake className="w-3.5 h-3.5 shrink-0" />
              <span>Bread & Pastries</span>
            </button>
          </div>
        </div>

        {/* Dynamic Interactive Menu Content Body */}
        <main className="flex-1 overflow-y-auto p-3 sm:p-4 md:p-5 pb-28 space-y-4 sm:space-y-5">
          {/* Store Closed or Open Notice Banner */}
          {!storeStatus.isOpen ? (
            <div className="bg-rose-950/90 text-rose-100 p-4 rounded-3xl flex gap-3 shadow-md border border-rose-800/80">
              <Clock className="w-5 h-5 text-rose-400 flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-rose-300">Orders Currently Closed</h4>
                  <span className="text-[9px] bg-rose-500/30 text-rose-200 border border-rose-400/40 px-2 py-0.5 rounded-full font-bold uppercase">
                    Operating Hours: {storeConfig.openingTime} – {storeConfig.closingTime}
                  </span>
                </div>
                <p className="text-[10.5px] text-rose-200/90 leading-relaxed">
                  The cafe order system is currently closed outside of regular store hours. You can still browse our menu, and ordering will automatically resume during opening hours!
                </p>
              </div>
            </div>
          ) : (
            <div className="bg-brand-dark text-brand-cream p-4 rounded-3xl flex gap-3 shadow-md">
              <Info className="w-5 h-5 text-brand-yellow flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-brand-yellow">Delivery & Pickup Orders</h4>
                <p className="text-[10.5px] text-brand-cream/80 leading-relaxed">
                  Customize your drinks, meals, and pastries here, then proceed to checkout for fast Home Delivery or convenient Store Pickup!
                </p>
              </div>
            </div>
          )}

          {/* Interactive Category Slider Bar */}
          <CategorySliderBar
            categories={currentCategories}
            activeCategory={activeCategory}
            onSelectCategory={setActiveCategory}
          />

          {/* Primary Menu Grid */}
          <div className="space-y-3">
            <div className="flex justify-between items-center pl-1">
              <h3 className="text-xs font-bold text-stone-400 uppercase tracking-widest">
                {activeCategory} {currentTab === 'pastries' ? 'Bread & Pastries' : currentTab}
              </h3>
              <span className="text-[11px] text-stone-400 font-medium">
                {filteredItems.length} Item{filteredItems.length !== 1 ? 's' : ''} found
              </span>
            </div>

            {filteredItems.length === 0 ? (
              <div className="bg-white rounded-3xl p-8 text-center border border-brand-border/50 space-y-2">
                <p className="text-sm font-bold text-stone-800">No matching items found</p>
                <p className="text-xs text-stone-500 leading-relaxed">
                  Try adjusting your search query or switching to another category.
                </p>
                <button
                  id="reset-search-categories"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveCategory('All');
                  }}
                  className="mt-2 text-xs font-bold text-brand-accent underline hover:text-brand-deep"
                >
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-4 md:gap-5">
                {filteredItems.map((item) => (
                  <MenuItemCard
                    key={item.id}
                    item={item}
                    onSelect={handleItemClick}
                  />
                ))}
              </div>
            )}
          </div>
        </main>

        {/* Favorite Heart Alert Toast */}
        <AnimatePresence>
          {showHeartAlert && (
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 15 }}
              className="absolute top-20 left-1/2 -translate-x-1/2 bg-brand-deep text-white px-4 py-2 rounded-xl text-xs font-bold shadow-lg z-50 border border-brand-gold flex items-center gap-2"
            >
              <Heart className="w-4 h-4 fill-brand-yellow text-brand-yellow" />
              <span>Added Honey Bakes to your Favorites!</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 
          Sticky Bottom Floating Counter Check Out Button.
        */}
        {!isAdminMode && (
          <motion.div 
            id="floating-cart-button"
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            drag
            dragConstraints={containerRef}
            dragMomentum={false}
            dragElastic={0.1}
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.9 }}
            onTap={() => {
              setCartDrawerTab('cart');
              setIsCartOpen(true);
            }}
            className="fixed md:absolute bottom-6 right-6 z-40 pointer-events-auto flex items-center justify-center bg-brand-dark hover:bg-stone-900 text-white w-14 h-14 md:w-16 md:h-16 rounded-full shadow-2xl border-2 border-brand-gold cursor-grab active:cursor-grabbing select-none"
          >
            <div className="flex flex-col items-center justify-center w-full h-full relative pointer-events-none">
              <ShoppingBag className="w-5.5 h-5.5 text-brand-yellow" />
              <span 
                className={`absolute -top-1 -right-1 bg-amber-500 text-white text-[10px] font-black w-5.5 h-5.5 rounded-full flex items-center justify-center border-2 border-brand-dark transition-all duration-300 ${
                  totalCartItems > 0 ? 'scale-100 opacity-100 animate-bounce' : 'scale-0 opacity-0'
                }`}
              >
                {totalCartItems}
              </span>
            </div>
          </motion.div>
        )}

        {/* Drink Customization Panel Modal */}
        <DrinkCustomizerModal
          item={selectedDrink ? (menuItems.find(i => i.id === selectedDrink.id) || selectedDrink) : null}
          isOpen={selectedDrink !== null}
          onClose={() => setSelectedDrink(null)}
          onAddToCart={handleAddToCart}
        />

        {/* Meal Detail Modal */}
        <MealDetailModal
          item={selectedMeal ? (menuItems.find(i => i.id === selectedMeal.id) || selectedMeal) : null}
          isOpen={selectedMeal !== null}
          onClose={() => setSelectedMeal(null)}
          onAddToCart={handleAddToCart}
        />

        {/* Sliding Counter Order Pass Drawer */}
        <CartDrawer
          isOpen={isCartOpen}
          onClose={() => setIsCartOpen(false)}
          cart={cart}
          onUpdateQuantity={handleUpdateQuantity}
          onRemoveItem={handleRemoveItem}
          onClearCart={handleClearCart}
          onSubmitOrder={handleSubmitOrder}
          activeOrder={orders.find(o => o.id === activeOrderId) || null}
          onCancelActiveOrder={handleCancelActiveOrder}
          customerName={customerName}
          orders={orders}
          customerAccount={customerAccount}
          onReorderItems={handleReorderItems}
          onSwitchToMenu={(tab) => setCurrentTab(tab)}
          initialTab={cartDrawerTab}
          storeConfig={storeConfig}
        />

        {/* Customer Account Registration & Sign In Modal */}
        <CustomerAccountModal
          isOpen={isAccountModalOpen}
          onClose={() => {
            setIsAccountModalOpen(false);
            setAccountModalRequired(false);
          }}
          currentAccount={customerAccount}
          onSaveAccount={handleSaveAccount}
          onSignOut={handleSignOutCustomer}
          forceRequired={accountModalRequired}
        />
          </>
        )}
      </div>
    </div>
  );
}
