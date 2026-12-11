// Master data — the fields the owner app reads, mirroring the backend's
// customers/farmers/products/vehicles/workforce entities. `version` is the
// optimistic-concurrency token every update sends back.
import type { IsoDate, IsoDateTime } from '../common';

export interface ContactDetails {
  /** Who to ask for (a customer's shop). */
  person?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export interface CustomerRecord {
  id: string;
  name: string;
  contact: ContactDetails;
  /** Village or town. */
  place: string | null;
  /** Default delivery address. */
  address: string | null;
  /** How a driver finds the shop ("opposite the bus stand"). */
  landmark?: string | null;
  /** The shop's front, photographed when the customer was taken down: GET /customers/:id/shop-photo. */
  shopPhoto?: { uploadedAt: IsoDateTime } | null;
  /** The route they are usually delivered on. */
  routeId: string | null;
  creditLimit: string;
  paymentTermsDays: number;
  // Credit terms beyond limit and days; changed only through
  // POST /customers/:id/credit-terms (customers:credit).
  financeChargeRateMonthly: string; // superseded by financeChargeRateAnnual
  /** Percent a year on overdue invoices, charged per day (÷ 365). */
  financeChargeRateAnnual: string;
  financeChargeGraceDays: number;
  creditHold: boolean;
  creditHoldReason: string | null;
  /** Finance charge on or off (MS §30) — off by default; the rate applies only when on. */
  financeChargeEnabled: boolean;
  /** Bill-to-Bill (MS §30): each bill falls due when the next is issued, or after paymentTermsDays if sooner. */
  billToBill: boolean;
  /** The spot sales' walk-in buyer, who pays on the spot and never owes. */
  isWalkIn: boolean;
  /** Asked not to be called by the AI voice agent. */
  doNotCall?: boolean;
  /** Their WhatsApp messages are read into order suggestions (AI Orders); off, kept but not read. */
  whatsappOrders?: boolean;
  /** When they like to be called about their order, HH:MM. */
  callTime?: string | null;
  /** Their crate returns earn the driver the crate incentive; off for a customer who keeps crates. */
  crateIncentive?: boolean;
  /** Recovered from the driver per missing crate of theirs; null: the crate's replacement cost. */
  crateMissingRecovery?: string | null;
  /** Recovered from the driver per crate of theirs the driver damages; null: replacement cost. */
  crateDamageRecovery?: string | null;
  /** Printed as a QR (MORBEEZ:C:<token>) for the shop; the driver scans it at the door. */
  qrToken: string;
  /** Language for their statements and messages. Tax invoices stay in English. */
  preferredLanguage: AppLanguage;
  status: 'active' | 'archived';
  version: number;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** English, Malayalam, Kannada, Tamil. */
export type AppLanguage = 'en' | 'ml' | 'kn' | 'ta';

export interface FarmerRecord {
  id: string;
  name: string;
  contact: ContactDetails;
  /** Village or town. */
  place: string | null;
  reliabilityRating: string | null;
  status: 'active' | 'archived';
  version: number;
  createdAt: IsoDateTime;
  /** When a graded lot's payable falls due (MS §12). */
  paymentTerms: FarmerPaymentTerms;
  /** Net, Custom, and Bill-to-Bill (its backstop); null for Immediate. */
  paymentTermsDays: number | null;
}

/** Master Spec §12: Immediate, Bill-to-Bill, Net 3/7/10/15/20/30/45/60, Custom. */
export type FarmerPaymentTerms = 'immediate' | 'bill_to_bill' | 'net' | 'custom';

/** Credit terms as they stood from a date (Master Spec v3 P6, F6) — every change a new version. */
export interface CustomerTermsVersion {
  version: number;
  creditLimit: string;
  paymentTermsDays: number;
  billToBill: boolean;
  financeChargeEnabled: boolean;
  financeChargeRateAnnual: string;
  financeChargeGraceDays: number;
  creditHold: boolean;
  creditHoldReason: string | null;
  source: 'initial' | 'created' | 'terms' | 'write_off';
  effectiveFrom: IsoDateTime;
  changedBy: string | null;
}

export interface ProductRecord {
  id: string;
  name: string;
  category: string | null;
  baseUom: 'kg' | 'g' | 'crate' | 'bag' | 'dozen' | 'unit' | 'piece';
  /** An optional reference only — orders are priced from the last actual price. */
  basePrice: string | null;
  /** live_bird: by kg of live weight; egg: by piece or tray. */
  kind: 'standard' | 'live_bird' | 'egg';
  /** Eggs: pieces to a tray. */
  packSize: number | null;
  /** Shrinkage (live birds) or breakage (eggs) accepted, %; null = the business default. */
  lossTolerancePct: string | null;
  /** What one unit weighs (kg), for a product not sold by weight — its KG share of trip costs (Master Spec v3 P5). */
  unitWeightKg?: string | null;
  /** Its own loss bands for the driver's quality incentive; null: the company's. */
  qualityBands?: { upToPct: number; payoutPct: number }[] | null;
  status: 'active' | 'archived';
  version: number;
}

export interface VehicleRecord {
  id: string;
  registrationNumber: string;
  capacityKg: string;
  fuelType: 'diesel' | 'petrol' | 'cng' | 'electric';
  acquisitionCost: string | null;
  acquisitionDate: IsoDate | null;
  status: 'active' | 'maintenance' | 'disposed';
  version: number;
}

export interface EmployeeRecord {
  id: string;
  userId: string | null;
  name: string;
  roleType: 'driver' | 'warehouse' | 'procurement' | 'finance' | 'other';
  status: 'active' | 'archived';
  /** Highest delegation level the owner allows (1–4); null: not eligible. */
  delegationLevel: number | null;
  /** Authorized at that level on every trip, with no per-trip approval. */
  standingDelegation: boolean;
  version: number;
}

// Request bodies.
export interface CreateCustomerBody {
  name: string;
  contact?: ContactDetails;
  creditLimit?: number;
  paymentTermsDays?: number;
  preferredLanguage?: AppLanguage;
  place?: string | null;
  address?: string | null;
  routeId?: string | null;
  landmark?: string | null;
  /** Finance charge on what's overdue — off unless switched on, and only with an annual rate. */
  financeChargeEnabled?: boolean;
  financeChargeRateAnnual?: number;
  financeChargeGraceDays?: number;
  /** AI calls off: never called by the AI voice agent. */
  doNotCall?: boolean;
  /** Their WhatsApp messages are read into order suggestions (AI Orders); off, kept but not read. */
  whatsappOrders?: boolean;
  /** When they like to be called about their order, HH:MM. */
  callTime?: string | null;
  /** Where the shop is (GPS) — both or neither; it becomes the customer's map pin. */
  latitude?: number | null;
  longitude?: number | null;
}

export interface UpdateCustomerBody {
  version: number;
  name?: string;
  contact?: ContactDetails;
  preferredLanguage?: AppLanguage;
  place?: string | null;
  address?: string | null;
  routeId?: string | null;
  /** Never called by the AI voice agent. */
  doNotCall?: boolean;
  /** Their WhatsApp messages are read into order suggestions (AI Orders); off, kept but not read. */
  whatsappOrders?: boolean;
  /** When they like to be called about their order, HH:MM. */
  callTime?: string | null;
  crateIncentive?: boolean;
  /** Per crate; null: the crate's replacement cost. */
  crateMissingRecovery?: number | null;
  crateDamageRecovery?: number | null;
  landmark?: string | null;
  /** Both move the shop's map pin; both null take it away; left out, it stays. */
  latitude?: number | null;
  longitude?: number | null;
}

export interface UpdateCreditTermsBody {
  version: number;
  creditLimit?: number;
  paymentTermsDays?: number;
  financeChargeRateMonthly?: number;
  financeChargeRateAnnual?: number;
  financeChargeGraceDays?: number;
  creditHold?: boolean;
  creditHoldReason?: string;
  /** Finance charge on or off (MS §30). */
  financeChargeEnabled?: boolean;
  /** Bill-to-Bill (MS §30), with paymentTermsDays as the longest a bill may wait. */
  billToBill?: boolean;
}

// ---- Customers and Farmers lists and profiles (redesign Phase 5) ----

export type CustomersFilter = 'all' | 'active' | 'credit' | 'overdue';

/** Money figures are null for someone without finance:read. */
export interface CustomerCard {
  id: string;
  name: string;
  place: string | null;
  phone: string | null;
  routeId: string | null;
  routeName: string | null;
  status: 'active' | 'archived';
  creditHold: boolean;
  totalSales: string | null;
  outstanding: string | null;
  overdue: string | null;
  oldestOverdueDays: number | null;
  /** 0–5: 5 × the share of invoices paid on time, less a point per 15 days the oldest is overdue. */
  score: number | null;
  creditRisk: boolean | null;
}

export interface CustomersBoard {
  filter: CustomersFilter;
  counts: { all: number; active: number; credit: number | null; overdue: number | null };
  total: number;
  page: number;
  pageSize: number;
  items: CustomerCard[];
}

export interface CustomerProfile {
  customer: CustomerRecord;
  routeName: string | null;
  pin: { latitude: string; longitude: string } | null;
  orders: {
    count: number;
    avgOrderValue: string | null;
    lastOrderAt: IsoDateTime | null;
    recent: { id: string; number: number; day: IsoDate; status: string; total: string }[];
  } | null;
  money: {
    totalSales: string;
    salesLast30Days: string;
    salesPrevious30Days: string;
    outstanding: string;
    overdue: string;
    oldestOverdueDays: number | null;
    onAccount: string;
    openOrderValue: string;
    creditLimit: string;
    available: string;
    settledInvoices: number;
    avgPaymentDays: number | null;
    onTimePct: number | null;
    score: number | null;
    creditRisk: boolean;
    revenue: string;
    costOfGoods: string;
    grossMargin: string;
    grossMarginPct: number | null;
    topProducts: { name: string; uom: string; quantity: string; revenue: string }[];
    /** What they owed when they came onto Morbeez (OB-…, entered once), and what of it is still owed. */
    openingBalance?: { invoiceNumber: string; amount: string; outstanding: string; asOf: IsoDate; dueDate: IsoDate } | null;
  } | null;
}

/** GET finance/customers/:id/statement. */
export interface CustomerStatementLine {
  at: IsoDateTime;
  kind: 'invoice' | 'finance_charge' | 'payment' | 'payment_reversal' | 'credit_note' | 'write_off';
  reference: string;
  description: string;
  debit: string;
  credit: string;
  balance: string;
}

export interface CustomerStatement {
  customerId: string;
  customerName: string;
  currency: string;
  from: IsoDate;
  to: IsoDate;
  openingBalance: string;
  closingBalance: string;
  lines: CustomerStatementLine[];
}

export type FarmersFilter = 'all' | 'active' | 'pending';

export interface FarmerCard {
  id: string;
  name: string;
  place: string | null;
  phone: string | null;
  routeName: string | null;
  status: 'active' | 'archived';
  mainProduct: string | null;
  totalPurchases: string | null;
  owed: string | null;
  advance: string | null;
  lastPickupAt: IsoDateTime | null;
}

export interface FarmersBoard {
  filter: FarmersFilter;
  place: string | null;
  counts: { all: number; active: number; pending: number | null };
  places: { place: string; farmers: number }[];
  total: number;
  page: number;
  pageSize: number;
  items: FarmerCard[];
}

export interface FarmerProfile {
  farmer: FarmerRecord;
  routeName: string | null;
  pin: { latitude: string; longitude: string } | null;
  purchases: {
    count: number;
    open: number;
    lastPickupAt: IsoDateTime | null;
    recent: { id: string; number: number; day: IsoDate; status: string; kg: string; value: string }[];
    products: { name: string; uom: string; quantity: string; value: string; avgRate: string | null }[];
  } | null;
  money: {
    totalPurchases: string;
    owed: string;
    paid: string;
    advance: string;
    oldestUnpaidAt: IsoDateTime | null;
    lastPaidAt: IsoDateTime | null;
    payments: { id: string; paidAt: IsoDateTime; amount: string; method: string; reference: string | null }[];
    /** Owed past its due date, by the terms each lot accrued under (MS §12). */
    overdue: string;
    /** Average days from a lot's grading to its last payment, over lots fully paid. */
    avgPaymentDays: string | null;
    /** What was owed to them when they came onto Morbeez (entered once), and what of it is still owed. */
    openingBalance?: { amount: string; outstanding: string; asOf: IsoDate; dueDate: IsoDate } | null;
  } | null;
}
