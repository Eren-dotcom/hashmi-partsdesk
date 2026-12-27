export type Role = 'owner' | 'staff';

export type StockDirection = 'IN' | 'OUT';

export type PaymentStatus = 'Paid' | 'Pending' | 'Partial';

export type PaymentMethod = 'Cash' | 'UPI' | 'Bank' | 'Udhaar' | 'Mixed';

export type POStatus = 'Pending' | 'Partial' | 'Received' | 'Cancelled';

export type ReturnType = 'Return' | 'Exchange' | 'Warranty';

export interface ShopSettings {
  id: number;
  shop_name: string;
  address: string;
  phone: string;
  gstin: string;
  upi_id: string;
  invoice_prefix: string;
  next_invoice_no: number;
  language: 'en' | 'hi';
  currency: string;
}

export interface Category {
  id: number;
  name: string;
  icon: string;
  color: string;
  is_custom: number;
  sort_order: number;
}

export interface LocationSite {
  id: number;
  name: string;
  type: 'Shop' | 'Godown' | 'Custom';
  is_default: number;
}

export interface Item {
  id: number;
  name: string;
  sku: string;
  oem: string;
  barcode: string;
  brand: string;
  category_id: number | null;
  sub_category: string;
  unit: string;
  qty: number;
  reorder_point: number;
  purchase_price: number;
  mrp: number;
  selling_price: number;
  gst_percent: number;
  hsn: string;
  supplier_id: number | null;
  warranty_months: number;
  notes: string;
  photo_uri: string;
  warehouse: string;
  rack: string;
  shelf: string;
  bin: string;
  location_site_id: number | null;
  fitment_json: string;
  created_at: string;
  updated_at: string;
  last_sold_at: string | null;
}

export interface Fitment {
  make: string;
  model: string;
  year_from?: string;
  year_to?: string;
  variant?: string;
  engine?: string;
}

export interface ItemLocationQty {
  id: number;
  item_id: number;
  location_site_id: number;
  qty: number;
  rack: string;
  shelf: string;
  bin: string;
}

export interface StockMovement {
  id: number;
  item_id: number;
  direction: StockDirection;
  qty: number;
  balance_after: number;
  reason: string;
  invoice_ref: string;
  location_site_id: number | null;
  created_at: string;
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  address: string;
  gstin: string;
  notes: string;
  balance: number;
  created_at: string;
}

export interface KhataEntry {
  id: number;
  customer_id: number;
  type: 'Udhaar' | 'Payment' | 'Credit' | 'Adjustment';
  amount: number;
  method: string;
  note: string;
  invoice_id: number | null;
  created_at: string;
}

export interface Supplier {
  id: number;
  name: string;
  phone: string;
  address: string;
  gstin: string;
  notes: string;
  payable: number;
  created_at: string;
}

export interface SupplierPayment {
  id: number;
  supplier_id: number;
  amount: number;
  method: string;
  note: string;
  created_at: string;
}

export interface Invoice {
  id: number;
  invoice_no: string;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  customer_gstin: string;
  subtotal: number;
  discount: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst_total: number;
  grand_total: number;
  paid_amount: number;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod;
  notes: string;
  is_interstate: number;
  created_at: string;
  qr_payload: string;
}

export interface InvoiceItem {
  id: number;
  invoice_id: number;
  item_id: number | null;
  name: string;
  sku: string;
  hsn: string;
  qty: number;
  rate: number;
  discount: number;
  gst_percent: number;
  amount: number;
}

export interface PurchaseOrder {
  id: number;
  po_no: string;
  supplier_id: number | null;
  supplier_name: string;
  status: POStatus;
  notes: string;
  total: number;
  created_at: string;
  received_at: string | null;
}

export interface POItem {
  id: number;
  po_id: number;
  item_id: number | null;
  name: string;
  sku: string;
  qty_ordered: number;
  qty_received: number;
  rate: number;
}

export interface ReturnRecord {
  id: number;
  type: ReturnType;
  invoice_id: number | null;
  customer_id: number | null;
  item_id: number | null;
  item_name: string;
  qty: number;
  amount: number;
  reason: string;
  restock: number;
  created_at: string;
  warranty_expiry: string | null;
}

export interface Transfer {
  id: number;
  item_id: number;
  from_site_id: number;
  to_site_id: number;
  qty: number;
  note: string;
  created_at: string;
}

export interface ScanContext {
  mode: 'find' | 'in' | 'out' | 'add' | 'invoice' | 'bulk' | 'po' | 'receive' | 'return' | 'warranty' | 'transfer' | 'label' | 'khata' | 'supplier_invoice' | 'reorder';
  title?: string;
  direction?: StockDirection;
  returnTo?: string;
  meta?: Record<string, any>;
}

export interface DashboardStats {
  itemCount: number;
  totalQty: number;
  stockValue: number;
  lowStock: number;
  outOfStock: number;
  todayIn: number;
  todayOut: number;
  todaySales: number;
  todayEarning: number;
  pendingUdhaar: number;
}

export interface EarningsPeriod {
  sales: number;
  profit: number;
  cash: number;
  upi: number;
  bank: number;
  udhaar: number;
  gst: number;
  invoiceCount: number;
  averageBill: number;
  returns: number;
  netEarning: number;
}

export const DEFAULT_CATEGORIES: Array<{ name: string; icon: string; color: string }> = [
  { name: 'Engine', icon: 'cog', color: '#F5A623' },
  { name: 'Brake', icon: 'disc', color: '#EF4444' },
  { name: 'Suspension', icon: 'git-branch', color: '#8B5CF6' },
  { name: 'Steering', icon: 'navigate', color: '#3B82F6' },
  { name: 'Electrical', icon: 'flash', color: '#EAB308' },
  { name: 'Filters', icon: 'funnel', color: '#22C55E' },
  { name: 'Cooling', icon: 'snow', color: '#06B6D4' },
  { name: 'Transmission', icon: 'settings', color: '#F97316' },
  { name: 'Clutch', icon: 'radio-button-on', color: '#EC4899' },
  { name: 'Exhaust', icon: 'cloud', color: '#78716C' },
  { name: 'Body', icon: 'car', color: '#64748B' },
  { name: 'Lighting', icon: 'bulb', color: '#FBBF24' },
  { name: 'Tyres & Wheels', icon: 'ellipse', color: '#1F2937' },
  { name: 'Battery', icon: 'battery-charging', color: '#10B981' },
  { name: 'AC', icon: 'thermometer', color: '#38BDF8' },
  { name: 'Interior', icon: 'sofa', color: '#A78BFA' },
  { name: 'Accessories', icon: 'diamond', color: '#F472B6' },
  { name: 'Oils & Fluids', icon: 'water', color: '#84CC16' },
];
