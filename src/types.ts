// ── Hashmi data model ──────────────────────────────────────────────────────────
// Local SQLite is the source of truth on the phone. Every quantity change is a
// stock_ledger row; items.qty is a cache of SUM(ledger.delta) and is NEVER
// overwritten from the server during sync (see sync.ts).

export interface Item {
  id: string;
  name: string;
  sku: string;
  oem: string;
  barcode: string;
  brand: string;
  category: string;
  carFitment: string; // CSV, e.g. "Swift,Baleno,Wagon R"
  purchasePrice: number;
  sellingPrice: number;
  gstRate: number; // percent recorded on the item; 0 = no rate recorded (billing never applies GST)
  hsn: string;
  warrantyMonths: number;
  subCategory: string;
  unit: string; // pcs | set | pair | litre | kg | box | roll …
  mrp: number; // printed MRP for strike-through display (0 = not set)
  make: string; // vehicle make, e.g. Maruti Suzuki
  model: string; // vehicle model, e.g. Swift
  year: string; // e.g. 2018-2024
  variantEngine: string; // e.g. Petrol ZXi · 1.2L
  warehouse: string;
  rack: string;
  shelf: string;
  bin: string;
  qty: number;
  minStockLevel: number;
  photoUri: string;
  supplierId: string;
  notes: string;
  shopId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number;
}

export type LedgerReason =
  | 'OPENING'
  | 'STOCK_IN'
  | 'STOCK_OUT'
  | 'SALE'
  | 'SALE_RETURN'
  | 'RETURN_IN'
  | 'PO_RECEIVE'
  | 'SUPPLIER_INVOICE_IN'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT'
  | 'ADJUST';

export interface LedgerEntry {
  id: string;
  itemId: string;
  delta: number;
  qtyAfter: number;
  reason: LedgerReason;
  refType: string;
  refId: string;
  note: string;
  createdBy: string;
  shopId: string;
  createdAt: number;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  address: string;
  type: string; // Garage | Trade | Retail | Walk-in
  gstin: string;
  openingDue: number;
  dueBalance: number; // cache: openingDue + SUM(khata_entries.amount)
  shopId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number;
}

export interface KhataEntry {
  id: string;
  customerId: string;
  invoiceId: string;
  type: string; // SALE_DUE | PAYMENT | ADJUSTMENT | OPENING | RETURN
  amount: number; // + increases due, - payment received
  mode: string; // Cash | UPI | Card | Credit
  note: string;
  createdBy: string;
  shopId: string;
  createdAt: number;
}

export type InvoiceStatus = 'Paid' | 'Partial' | 'Pending';

export interface Invoice {
  id: string;
  invoiceNo: string; // HSH-0001
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerGstin: string;
  subtotal: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  gstTotal: number;
  total: number;
  paidAmount: number;
  paidAtSale: number;
  paymentMode: string;
  status: InvoiceStatus;
  intraState: number; // 1 = CGST+SGST, 0 = IGST
  photoUri: string;
  notes: string;
  createdBy: string;
  shopId: string;
  createdAt: number;
  updatedAt: number;
}

export interface InvoiceLine {
  id: string;
  invoiceId: string;
  itemId: string;
  name: string;
  sku: string;
  qty: number;
  price: number; // plain selling price snapshot
  purchasePrice: number; // cost snapshot (owner-only)
  gstRate: number;
  discountShare: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  amount: number; // plain line amount (price × qty − discount share)
  shopId: string;
  createdAt: number;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  gstin: string;
  shopId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number;
}

export type POStatus = 'Open' | 'Partially Received' | 'Received' | 'Cancelled';

export interface PurchaseOrder {
  id: string;
  poNo: string; // PO-0001
  supplierId: string;
  supplierName: string;
  status: POStatus;
  total: number;
  notes: string;
  shopId: string;
  createdAt: number;
  updatedAt: number;
}

export interface POLine {
  id: string;
  poId: string;
  itemId: string;
  name: string;
  sku: string;
  qtyOrdered: number;
  qtyReceived: number;
  purchasePrice: number;
  sellingPrice: number;
  gstRate: number;
  shopId: string;
  createdAt: number;
  updatedAt: number;
}

export interface SupplierInvoice {
  id: string;
  supplierId: string;
  supplierName: string;
  invoiceNo: string;
  photoUri: string;
  total: number;
  notes: string;
  shopId: string;
  createdAt: number;
}

export interface ReturnRecord {
  id: string;
  invoiceId: string;
  itemId: string;
  itemName: string;
  sku: string;
  customerId: string;
  customerName: string;
  qty: number;
  type: string; // Sales Return | Warranty Claim | Exchange | Damaged
  reason: string;
  refundAmount: number;
  purchasePrice: number;
  restocked: number; // 1/0
  replacementItemId: string;
  warrantyExpiry: number; // epoch ms, 0 if none
  createdBy: string;
  shopId: string;
  createdAt: number;
}

export interface LocationNode {
  id: string;
  type: string; // Warehouse | Rack | Shelf | Bin
  name: string;
  path: string; // "Main Shop › Rack A › Shelf 2 › Bin 1"
  shopId: string;
  createdAt: number;
}

export interface StockTransfer {
  id: string;
  itemId: string;
  itemName: string;
  qty: number;
  fromPath: string;
  toPath: string;
  note: string;
  shopId: string;
  createdAt: number;
}

export interface StaffMember {
  id: string;
  name: string;
  pinHash: string;
  role: string; // owner | staff
  active: number;
  createdAt: number;
}

export interface DailyClosing {
  id: string;
  closingDate: string; // yyyy-mm-dd
  salesTotal: number;
  collected: number;
  invoicesCount: number;
  returnsTotal: number;
  pendingUdhaar: number;
  createdBy: string;
  createdAt: number;
}

export interface OutboxEntry {
  id: string;
  tableName: string;
  recordId: string;
  op: string; // upsert | delete
  payload: string; // JSON
  attempts: number;
  lastError: string;
  createdAt: number;
}

export interface ShopSettings {
  shopName: string;
  ownerName: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  gstin: string;
  upiId: string;
  intraState: boolean;
  language: 'en' | 'hi';
  ocrApiKey: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export interface CartLine {
  itemId: string;
  qty: number;
  rate?: number; // per-line selling-rate override at the till (undefined = part price)
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  amount: number;
  mode: string;
  note: string;
  createdBy: string;
  shopId: string;
  createdAt: number;
}

export type StockLevel = 'IN' | 'LOW' | 'CRITICAL' | 'OUT';

export function stockLevel(item: Pick<Item, 'qty' | 'minStockLevel'>): StockLevel {
  if (item.qty <= 0) return 'OUT';
  const lvl = Math.max(1, item.minStockLevel || 5);
  if (item.qty <= Math.max(1, Math.ceil(lvl / 2))) return 'CRITICAL';
  if (item.qty <= lvl) return 'LOW';
  return 'IN';
}

export function locationPath(item: Pick<Item, 'warehouse' | 'rack' | 'shelf' | 'bin'>): string {
  return [item.warehouse, item.rack, item.shelf, item.bin].filter(Boolean).join(' › ');
}

export function fitmentList(item: Pick<Item, 'carFitment'>): string[] {
  return (item.carFitment || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
