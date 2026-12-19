export type ItemType = 'drink' | 'meal' | 'pastry';

export interface DrinkCustomization {
  temperature: 'Hot' | 'Iced';
  size: 'Small' | 'Medium';
  upgrades: string[]; // e.g. ["Oat Milk"]
  extras: string[]; // e.g. ["Espresso Shot", "Cold Foam"]
}

export interface MenuItem {
  id: string;
  name: string;
  type: ItemType;
  category: string;
  description: string;
  availability?: 'Hot' | 'Iced' | 'Hot / Iced' | 'Iced Only' | 'Hot Only' | 'Iced' | string;
  isAvailable?: boolean; // Controls whether product is available/visible on customer side
  // Prices
  price?: number; // For meals or items with a single price
  prices?: {
    small?: number;
    medium?: number;
  };
  image?: string;
  popular?: boolean;
}

export interface CartItem {
  id: string; // Unique instance ID (e.g., itemID + customization hash)
  menuItem: MenuItem;
  quantity: number;
  customization?: DrinkCustomization;
  calculatedPrice: number; // Single item price including custom options
}

export interface UpgradeOption {
  name: string;
  price: number;
}

export interface ExtraOption {
  name: string;
  price: number;
}

export interface CustomerAccount {
  id: string;
  name: string;
  email: string;
  phone?: string;
  password?: string;
  isLoggedIn: boolean;
  createdAt?: string;
}

export interface StoreConfig {
  openingTime: string; // e.g. "9:00 AM"
  closingTime: string; // e.g. "9:00 PM"
  isOpenManualOverride?: 'auto' | 'open' | 'closed';
  address?: string;
  updatedAtMs?: number;
}

export type OrderStatus = 'Pending' | 'Preparing' | 'Ready' | 'Out for Delivery' | 'Completed' | 'Cancelled';

export interface AdminNotification {
  id: string;
  orderId: string;
  customerName: string;
  serviceType: 'Pickup' | 'Delivery';
  totalPrice: number;
  timestamp: string;
  read: boolean;
}

export interface Order {
  id: string;
  customerName: string;
  customerPhone?: string;
  items: CartItem[];
  totalPrice: number;
  status: OrderStatus;
  createdAt: string;
  orderDate?: string; // Date string in YYYY-MM-DD format (e.g., '2026-07-26')
  serviceType: 'Pickup' | 'Delivery';
  address?: string; // Optional delivery address
  deliveryAddress?: string; // Optional alias for delivery address
  receiptImage?: string; // GCash receipt image as data URL
  paymentMethod?: string; // GCash or Cash on Delivery / Counter
  paymentRef?: string; // GCash transaction ref number
  paymentVerified?: boolean; // Admin check to verify if payment came through
  coordinates?: { lat: number; lng: number };
  deliveryDistanceKm?: number;
  deliveryFee?: number;
  createdAtMs?: number;
  updatedAtMs?: number;
  firestoreSynced?: boolean;
}

