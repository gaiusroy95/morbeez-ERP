// Workforce management and payroll. Money is a decimal string
// (Constitution III.2); quantities (hours, units, days) too. Mirrored in
// packages/shared-types/src/workforce.

import type { IncentiveConditions } from '../trip-incentives';

export type EmploymentType = 'permanent' | 'casual' | 'contract';
export type SkillCategory = 'unskilled' | 'semi_skilled' | 'skilled' | 'highly_skilled';
export type PayBasis = 'monthly' | 'daily' | 'hourly' | 'piece';
export type AssignmentKind = 'trip' | 'warehouse' | 'loading' | 'grading' | 'market' | 'other';
export type AssignmentStatus = 'planned' | 'completed' | 'absent' | 'cancelled';
export type IncentiveBasis = 'per_trip' | 'per_unit' | 'attendance';
export type SettlementStatus = 'draft' | 'approved' | 'paid' | 'void';
export type SettlementLineKind = 'basic' | 'incentive' | 'minimum_wage_topup' | 'adjustment' | 'advance_recovery' | 'crate_recovery';

export interface PayrollSettings {
  defaultStateCode: string | null;
  minWagePolicy: 'top_up' | 'warn';
  version: number; // 0 = never saved
}

export interface PayRate {
  id: string;
  employeeId: string;
  payBasis: PayBasis;
  rate: string;
  /** What a piece is; with a daily target, what its units are (kg). */
  unitLabel: string | null;
  /** A daily target (the client, 12 Dec 2026): so many units a day covered by the basic pay... */
  targetUnits?: string | null;
  /** ...and each unit above it that day paid this. */
  overTargetRate?: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface WorkerRow {
  employeeId: string;
  name: string;
  roleType: string;
  status: 'active' | 'archived';
  hasLogin: boolean;
  employmentType: EmploymentType;
  skillCategory: SkillCategory;
  workStateCode: string | null;
  joinedOn: string | null;
  leftOn: string | null;
  phone: string | null;
  address: string | null;
  profileVersion: number; // 0 = no profile saved yet
  currentRate: PayRate | null;
  advanceOutstanding: string;
}

export interface WorkerDetail extends WorkerRow {
  rates: PayRate[];
  documents: WorkerDocument[];
  /** The login's number, when the worker has one. */
  login: string | null;
}

export type WorkerDocumentKind = 'aadhaar' | 'driving_licence' | 'pan' | 'photo' | 'other';

/** An ID or licence scan kept with the worker; the file is fetched separately. */
export interface WorkerDocument {
  id: string;
  kind: WorkerDocumentKind;
  label: string | null;
  contentType: string;
  sizeBytes: number;
  fileName: string | null;
  uploadedAt: string;
}

export interface AssignmentRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  workDate: string;
  kind: AssignmentKind;
  status: AssignmentStatus;
  hours: string | null;
  units: string | null;
  tripId: string | null;
  notes: string | null;
  settlementId: string | null;
  settlementNumber: number | null;
  version: number;
}

export interface IncentiveRule {
  id: string;
  name: string;
  roleType: string | null;
  basis: IncentiveBasis;
  threshold: string;
  amount: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface MinimumWageRate {
  id: string;
  stateCode: string;
  skillCategory: SkillCategory;
  dailyRate: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: string | null;
}

export interface AdvanceRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  amount: string;
  recovered: string;
  outstanding: string;
  paidOn: string;
  paidFrom: 'bank' | 'cash_on_hand';
  notes: string | null;
}

export interface SettlementLine {
  kind: SettlementLineKind;
  description: string;
  quantity: string | null;
  rate: string | null;
  amount: string; // negative for deductions
  incentiveRuleId: string | null;
  advanceId: string | null;
}

export interface SettlementRecord {
  id: string;
  settlementNumber: number;
  employeeId: string;
  employeeName: string;
  periodStart: string;
  periodEnd: string;
  status: SettlementStatus;
  gross: string;
  deductions: string;
  net: string;
  warnings: string[];
  preparedBy: string;
  preparedByEmail: string | null;
  preparedAt: Date;
  approvedByEmail: string | null;
  approvedAt: Date | null;
  paidAt: Date | null;
  paidFrom: 'bank' | 'cash_on_hand' | null;
  paymentReference: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  /** The driver said they received it (driver app D7). */
  receivedAt: Date | null;
  version: number;
  lines?: SettlementLine[];
  daysWorked?: number;
}

/** One worker's pay for a period, as the draft would be — before it's saved. */
export interface EarningsPreview {
  employeeId: string;
  employeeName: string;
  periodStart: string;
  periodEnd: string;
  daysWorked: number;
  lines: SettlementLine[];
  gross: string;
  deductions: string;
  net: string;
  warnings: string[];
  assignmentIds: string[];
  /** The trips' incentives it pays (driver app D7). */
  tripIncentiveIds: string[];
  /** Crate recoveries it deducts (driver incentives V2). */
  driverRecoveryIds: string[];
  blockedBy: string | null; // why no settlement can be drafted (e.g. an overlapping one)
}

/** What a driver earned on a trip, worked out when the owner closed it (driver app D7). */
/** Crates missing or damaged in a driver's care, recovered from them (driver incentives V2): deducted at their next settlement. */
export interface DriverRecoveryRow {
  id: string;
  employeeId: string;
  tripId: string;
  tripNumber: string;
  crateLossId: string;
  amount: string;
  description: string;
  workDate: string;
  settlementId: string | null;
}

export interface TripIncentiveRow {
  id: string;
  tripId: string;
  tripNumber: string;
  employeeId: string;
  kind: string;
  base: string;
  percent: string;
  amount: string;
  /** Why it is what it is. */
  detail: string;
  workDate: string;
  settlementId: string | null;
}

/**
 * One driver's incentive rules (the client, 12 Dec 2026): their own on/off
 * and percentage in place of the company's, each shown beside the company's.
 */
export interface DriverOwnIncentives {
  employeeId: string;
  /** False: they follow the company's rules (Settings → Rates & rules). */
  custom: boolean;
  rules: { kind: string; label: string; base: string; enabled: boolean; percent: string; companyEnabled: boolean; companyPercent: string }[];
}

/** The owner's incentive rules (Settings → Rates & rules), with what each is a percentage of. */
export interface DriverIncentiveSettings {
  /** 0 until saved: every incentive off. */
  version: number;
  targetKmPerLitre: string | null;
  nightFrom: string;
  nightUntil: string;
  rules: { kind: string; label: string; base: string; enabled: boolean; percent: string; suggestedPercent: string }[];
  /** When each is earned. */
  conditions: IncentiveConditions;
}
