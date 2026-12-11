export type CustomerStatus = 'active' | 'archived';

export interface CustomerContact {
  /** Who to ask for at the shop. */
  person?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export interface CustomerRecord {
  id: string;
  tenantId: string;
  name: string;
  contact: CustomerContact;
  /** The village or town shown under the name. */
  place: string | null;
  /** Where orders are delivered unless an order says otherwise. */
  address: string | null;
  /** How a driver finds the shop ("opposite the bus stand"). */
  landmark: string | null;
  /** The shop's front, photographed when the customer was taken down — never where it is kept. */
  shopPhoto: { uploadedAt: Date } | null;
  /** The route the customer is usually delivered on. */
  routeId: string | null;
  /** What statements, reminders and WhatsApp messages go out in; tax invoices stay English. */
  preferredLanguage: string;
  creditLimit: string; // numeric comes back from pg as a string — never coerce to JS number for money (Constitution III.2)
  paymentTermsDays: number;
  // Credit terms beyond limit and days — Customers owns the policy,
  // Finance executes it. Changed only through updateCreditTerms.
  /** Superseded by financeChargeRateAnnual; kept for older clients. */
  financeChargeRateMonthly: string;
  /** Percent a year on overdue invoices, charged per day (÷ 365); '0.00' = none. */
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
  /** Asked not to be called by the AI voice agent: AI Calling places no call to them. */
  doNotCall: boolean;
  /** Their WhatsApp messages are read into order suggestions (AI Orders); off, they're kept but not read. */
  whatsappOrders: boolean;
  /** When they like to be called about their order, HH:MM; null when it doesn't matter. */
  callTime: string | null;
  /** Their crate returns earn the driver the crate incentive (V2); off for a customer who keeps crates. */
  crateIncentive: boolean;
  /** What a crate of theirs that goes missing in the driver's care recovers from the driver; null: its replacement cost. */
  crateMissingRecovery: string | null;
  /** What a crate of theirs the driver damages recovers from the driver; null: its replacement cost. */
  crateDamageRecovery: string | null;
  /** Printed as a QR (MORBEEZ:C:<token>) for the shop; the driver scans it at the door (driver app D3). */
  qrToken: string;
  status: CustomerStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

/** Credit terms as they stood from a date (Master Spec v3 P6, F6): every change is a new version, never an overwrite. */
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
  /** What brought it: the customer was created, their terms changed, a bad debt was written off, or the terms in force when versions began. */
  source: 'initial' | 'created' | 'terms' | 'write_off';
  effectiveFrom: Date;
  /** Who changed it (their login); null for the initial version. */
  changedBy: string | null;
}
