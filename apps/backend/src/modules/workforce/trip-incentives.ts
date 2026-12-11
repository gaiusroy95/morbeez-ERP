// The incentive engine V1.18 (driver app V1, D7; client spec §24–§25; the
// client's answer 7: each incentive is an owner-set percentage of its base).
// Worked out by the backend from the trip's data — never entered by the
// driver. Pure: the facts come in, each incentive's base, percentage, amount
// and why go out; unit-tested with exact figures (trip-incentives.spec.ts).
//
// The bases, as the client confirmed them (2 Nov 2026), with the four the
// client revised on 11 Dec 2026 ("Recommended V2 policy") — each one's
// eligibility conditions the owner's to change (IncentiveConditions):
//   collection   — what was collected on the trip, every method
//   backhaul     — backhaul rent received
//   mileage      — V2: the fuel on the full tank before to the full tank on
//                  this trip, scaled by the slab the vehicle's km/l reached
//                  against its own target (nothing below its minimum)
//   crates       — crates brought back from customers whose returns earn it,
//                  at replacement cost (missing or driver-damaged crates are
//                  recovered from the driver separately, once approved)
//   quality      — V2: the goods delivered, each product scaled by the band
//                  its loss reached — transit weight loss, stock missing at
//                  the count, and rejections caused in transport or handling
//   new_customer — the first delivery to a customer never delivered before
//   performance  — V2: the goods delivered, scaled by the band a weighted
//                  score out of 100 reached (on-time, collection, stops,
//                  crates, quality, data, complaints)
//   night_duty   — the day's fixed pay, when the trip was on the road at night
//   data_quality — the day's fixed pay, when the trip's records are complete
//   completion   — the day's fixed pay, when the owner closed it as a pass

import { compareMoney, fromCents, percentOfMoney, sumMoney, toCents } from '../../common/money';

export const INCENTIVE_KINDS = [
  'collection',
  'backhaul',
  'mileage',
  'crates',
  'quality',
  'new_customer',
  'performance',
  'night_duty',
  'data_quality',
  'completion',
] as const;
export type IncentiveKind = (typeof INCENTIVE_KINDS)[number];

export const INCENTIVE_LABEL: Record<IncentiveKind, string> = {
  collection: 'Collection incentive',
  backhaul: 'Backhaul incentive',
  mileage: 'Mileage incentive',
  crates: 'Crate incentive',
  quality: 'Quality incentive',
  new_customer: 'New customer incentive',
  performance: 'Performance incentive',
  night_duty: 'Night duty',
  data_quality: 'Data quality',
  completion: 'Trip completion',
};

/** What each one is a percentage of — shown beside the owner's setting. */
export const INCENTIVE_BASE: Record<IncentiveKind, string> = {
  collection: 'of what the driver collected on the trip',
  backhaul: 'of the backhaul rent received',
  mileage: "of the fuel on a full tank, by the mileage slab against the vehicle's target",
  crates: 'of the crates brought back from customers, at replacement cost',
  quality: 'of the goods delivered, by the loss band each product reached',
  new_customer: "of a new customer's first delivery",
  performance: 'of the goods delivered, by the performance score band',
  night_duty: "of the day's fixed pay, when on the road at night",
  data_quality: "of the day's fixed pay, when the trip's records are complete",
  completion: "of the day's fixed pay, when the trip closes as a pass",
};

/** What the owner's form starts from — a suggestion; nothing is paid until the owner saves. */
export const SUGGESTED_PERCENT: Record<IncentiveKind, string> = {
  collection: '0.200',
  backhaul: '10.000',
  mileage: '2.000',
  crates: '1.000',
  quality: '0.100',
  new_customer: '2.000',
  performance: '0.200',
  night_duty: '25.000',
  data_quality: '10.000',
  completion: '20.000',
};

export interface IncentiveRuleSetting {
  kind: IncentiveKind;
  enabled: boolean;
  percent: string;
}

/** A slab: from this much (% of the target, or score points) up, this % of the base is paid. */
export interface PayoutTier {
  fromPct: number;
  payoutPct: number;
}

/** A loss band: up to this loss %, this % of the goods' value is paid. */
export interface LossBand {
  upToPct: number;
  payoutPct: number;
}

export const KPI_KEYS = ['onTime', 'collection', 'stops', 'crates', 'quality', 'data', 'complaints'] as const;
export type KpiKey = (typeof KPI_KEYS)[number];
export type KpiWeights = Record<KpiKey, number>;

export const KPI_LABEL: Record<KpiKey, string> = {
  onTime: 'On-time delivery',
  collection: 'Collection discipline',
  stops: 'Stops completed',
  crates: 'Crate management',
  quality: 'Product quality',
  data: 'Data accuracy',
  complaints: 'Customer complaints',
};

/**
 * When an incentive is earned — the owner's to change (the client: "modify
 * eligibility conditions"); each starts as the proposal above.
 */
export interface IncentiveConditions {
  /** Collection: at least this much collected on the trip. */
  minCollected: string;
  /** Crates: at least this many brought back. */
  minCrates: number;
  /** Data quality: what must be recorded. */
  dataQualityNeeds: { km: boolean; deliveryPhotos: boolean; bills: boolean };
  /** Trip completion: also when the owner closes it as an approved exception. */
  completionOnException: boolean;
  /** Mileage: the company's slabs, by % of the vehicle's target reached (a vehicle may have its own). */
  mileageTiers: PayoutTier[];
  /** Quality: the company's loss bands (a product may have its own). */
  qualityBands: LossBand[];
  /** Performance: each KPI's weight, out of 100 in all. */
  kpiWeights: KpiWeights;
  /** Performance: the score's slabs. */
  kpiPayout: PayoutTier[];
}

export const DEFAULT_CONDITIONS: IncentiveConditions = {
  minCollected: '0.00',
  minCrates: 1,
  dataQualityNeeds: { km: true, deliveryPhotos: true, bills: true },
  completionOnException: false,
  mileageTiers: [
    { fromPct: 80, payoutPct: 50 },
    { fromPct: 90, payoutPct: 75 },
    { fromPct: 100, payoutPct: 100 },
    { fromPct: 110, payoutPct: 125 },
  ],
  qualityBands: [
    { upToPct: 1, payoutPct: 100 },
    { upToPct: 2, payoutPct: 75 },
    { upToPct: 3, payoutPct: 50 },
  ],
  kpiWeights: { onTime: 20, collection: 15, stops: 20, crates: 10, quality: 20, data: 10, complaints: 5 },
  kpiPayout: [
    { fromPct: 70, payoutPct: 50 },
    { fromPct: 80, payoutPct: 75 },
    { fromPct: 90, payoutPct: 100 },
  ],
};

const isPct = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

/** Slabs as saved: well-formed, strictly rising, at most 10 — else null. */
export function tiersOf(saved: unknown): PayoutTier[] | null {
  if (!Array.isArray(saved) || saved.length === 0 || saved.length > 10) return null;
  const out: PayoutTier[] = [];
  for (const t of saved as Record<string, unknown>[]) {
    if (!t || !isPct(t.fromPct, 1000) || !isPct(t.payoutPct, 1000)) return null;
    if (out.length && t.fromPct <= out[out.length - 1].fromPct) return null;
    out.push({ fromPct: t.fromPct, payoutPct: t.payoutPct });
  }
  return out;
}

/** Loss bands as saved: well-formed, strictly rising, at most 10 — else null. */
export function bandsOf(saved: unknown): LossBand[] | null {
  if (!Array.isArray(saved) || saved.length === 0 || saved.length > 10) return null;
  const out: LossBand[] = [];
  for (const b of saved as Record<string, unknown>[]) {
    if (!b || !isPct(b.upToPct, 100) || !isPct(b.payoutPct, 1000)) return null;
    if (out.length && b.upToPct <= out[out.length - 1].upToPct) return null;
    out.push({ upToPct: b.upToPct, payoutPct: b.payoutPct });
  }
  return out;
}

/** KPI weights as saved: every one a whole number, 100 in all — else null. */
export function weightsOf(saved: unknown): KpiWeights | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Record<string, unknown>;
  const out = {} as KpiWeights;
  for (const k of KPI_KEYS) {
    const v = s[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100) return null;
    out[k] = v;
  }
  return KPI_KEYS.reduce((sum, k) => sum + out[k], 0) === 100 ? out : null;
}

/** The owner's saved conditions over the defaults: anything missing or malformed is the default. */
export function conditionsOf(saved: unknown): IncentiveConditions {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const count = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : d);
  const flag = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const needs = (s.dataQualityNeeds && typeof s.dataQualityNeeds === 'object' ? s.dataQualityNeeds : {}) as Record<string, unknown>;
  return {
    minCollected: typeof s.minCollected === 'string' && /^\d+(\.\d{1,2})?$/.test(s.minCollected) ? s.minCollected : DEFAULT_CONDITIONS.minCollected,
    minCrates: Math.max(1, count(s.minCrates, DEFAULT_CONDITIONS.minCrates)),
    dataQualityNeeds: {
      km: flag(needs.km, true),
      deliveryPhotos: flag(needs.deliveryPhotos, true),
      bills: flag(needs.bills, true),
    },
    completionOnException: flag(s.completionOnException, DEFAULT_CONDITIONS.completionOnException),
    mileageTiers: tiersOf(s.mileageTiers) ?? DEFAULT_CONDITIONS.mileageTiers,
    qualityBands: bandsOf(s.qualityBands) ?? DEFAULT_CONDITIONS.qualityBands,
    kpiWeights: weightsOf(s.kpiWeights) ?? DEFAULT_CONDITIONS.kpiWeights,
    kpiPayout: tiersOf(s.kpiPayout) ?? DEFAULT_CONDITIONS.kpiPayout,
  };
}

export interface IncentiveRules {
  rules: IncentiveRuleSetting[];
  /** The company's km/l target: for a vehicle without its own. */
  targetKmPerLitre: string | null;
  /** 'HH:MM': on the road at or after [nightFrom], or before [nightUntil], is night duty. */
  nightFrom: string;
  nightUntil: string;
  /** When each is earned; the defaults when not given. */
  conditions?: IncentiveConditions;
}

/** A full tank to the full tank on this trip: what the vehicle ran on it. */
export interface MileageSegment {
  km: number;
  litres: string;
  cost: string;
}

/** The vehicle's own mileage setting. */
export interface VehicleMileageTarget {
  expectedKmPerLitre: string;
  minimumKmPerLitre: string | null;
  /** Null: the company's slabs. */
  tiers: PayoutTier[] | null;
}

/** One product the trip carried, for the quality incentive. */
export interface QualityLine {
  product: string;
  /** What the vehicle carried of it: loaded plus picked up. */
  handled: string;
  /** Lost on the way: weight lost at the customer's scale, eggs broken, missing at the count, rejections caused in transport. */
  lost: string;
  /** What it was delivered for. */
  value: string;
  /** The product's own loss bands; null: the company's. */
  bands: LossBand[] | null;
}

/** What the trip did, as the backend read it. */
export interface TripFacts {
  /** pass | approved_exception once the owner closed it; null for an estimate before. */
  outcome: 'pass' | 'approved_exception' | null;
  /** The driver's fixed pay for the day; null when their pay isn't by the day (or not set). */
  dayPay: string | null;
  collected: string;
  backhaulReceived: string;
  deliveredValue: string;
  deliveries: number;
  stops: number;
  skippedStops: number;
  /** Crates brought back from customers whose returns earn the crate incentive. */
  cratesBack: number;
  cratesValue: string;
  newCustomers: number;
  newCustomerValue: string;
  /** Local 'HH:MM' when the trip set off and was back; [overnight] when it ended on a later day. */
  startedAt: string | null;
  endedAt: string | null;
  overnight: boolean;
  hasOpeningKm: boolean;
  hasClosingKm: boolean;
  deliveriesWithoutPhoto: number;
  expenses: number;
  expensesWithoutBill: number;
  mileage: MileageSegment | null;
  /** The vehicle's own target; null: the company's. */
  vehicleTarget: VehicleMileageTarget | null;
  quality: QualityLine[];
  /** Deliveries with a time asked for, and those done by it. */
  timedDeliveries: number;
  onTimeDeliveries: number;
  /** The cash the driver should have handed over, and how much of it was short; null before the close. */
  cashExpected: string | null;
  cashShort: string | null;
  /** Crates loaded and collected on the trip, and those lost from it not already recovered from the driver. */
  cratesHandled: number;
  cratesLost: number;
  /** Deliveries whose bill the customer disputed. */
  disputedDeliveries: number;
}

export interface IncentiveLine {
  kind: IncentiveKind;
  base: string;
  percent: string;
  amount: string;
  detail: string;
}

const ZERO = '0.00';
const rupees = (v: string) => `₹${v}`;
const positive = (v: string) => compareMoney(v, ZERO) > 0;

/** Litres, km/l or quantities ("65.400") to thousandths. */
const milli = (v: string) => {
  const negative = v.startsWith('-');
  const [w, f = ''] = (negative ? v.slice(1) : v).split('.');
  const n = BigInt(w || '0') * 1000n + BigInt((f + '000').slice(0, 3));
  return negative ? -n : n;
};
/** Thousandths to "12.345". */
const fromMilli = (n: bigint, places = 3) => {
  const whole = n / 1000n;
  const frac = (n % 1000n).toString().padStart(3, '0').slice(0, places);
  return places ? `${whole}.${frac}` : `${whole}`;
};
/** Hundredths of a percent (basis points) to "12.3". */
const pctText = (bp: bigint) => {
  const tenths = (bp + 5n) / 10n;
  return `${tenths / 10n}.${tenths % 10n}`;
};
/** A whole or two-place percentage as a rate for percentOfMoney ("125.000"). */
const asRate = (pct: number) => pct.toFixed(3);

/** The slab [value] reached (in hundredths of a percent, or of a point): its payout, or 0 below the first. */
export function payoutFor(tiers: PayoutTier[], valueBp: bigint): number {
  let payout = 0;
  for (const t of tiers) if (valueBp >= BigInt(Math.round(t.fromPct * 100))) payout = t.payoutPct;
  return payout;
}

/** The band a loss (in hundredths of a percent) falls in: its payout, or 0 above the last. */
export function bandFor(bands: LossBand[], lossBp: bigint): number {
  for (const b of bands) if (lossBp <= BigInt(Math.round(b.upToPct * 100))) return b.payoutPct;
  return 0;
}

/**
 * The fuel saved against the target, at what the fuel cost: (km ÷ target −
 * litres) × cost per litre, when positive. Null without a target or a segment.
 * (V1's mileage base — kept for the fuel saved shown in the detail.)
 */
export function fuelSaved(segment: MileageSegment | null, target: string | null): { litres: string; value: string } | null {
  if (!segment || !target || segment.km <= 0) return null;
  const used = milli(segment.litres);
  const targetMilli = milli(target);
  if (used <= 0n || targetMilli <= 0n) return null;
  const expected = (BigInt(segment.km) * 1_000_000n + targetMilli / 2n) / targetMilli; // litres, thousandths
  const saved = expected - used;
  if (saved <= 0n) return { litres: '0.000', value: ZERO };
  const value = (saved * toCents(segment.cost) * 2n + used) / (2n * used); // saved × cost ÷ used, paise
  return { litres: fromMilli(saved), value: fromCents(value) };
}

/** What the vehicle did on the tank, against its target: km/l, % of the target, and the slab's payout. */
export function mileageJudged(
  segment: MileageSegment,
  target: { expected: string; minimum: string | null; tiers: PayoutTier[] },
): { kmPerLitre: string; ofTargetBp: bigint; payoutPct: number; belowMinimum: boolean } | null {
  const used = milli(segment.litres);
  const expected = milli(target.expected);
  if (segment.km <= 0 || used <= 0n || expected <= 0n) return null;
  const actual = (BigInt(segment.km) * 1_000_000n) / used; // km/l, thousandths
  const ofTargetBp = (actual * 10_000n) / expected;
  const belowMinimum = target.minimum !== null && actual < milli(target.minimum);
  return { kmPerLitre: fromMilli(actual, 2), ofTargetBp, payoutPct: belowMinimum ? 0 : payoutFor(target.tiers, ofTargetBp), belowMinimum };
}

/** Each product's loss and band, and what the quality incentive is a percentage of. */
export function qualityJudged(lines: QualityLine[], companyBands: LossBand[]): { base: string; value: string; fractionBp: bigint | null; parts: string[] } {
  const parts: string[] = [];
  const bases: string[] = [];
  let value = 0n;
  let paid = 0n; // value × min(payout, 100%), paise — for the performance score
  for (const l of lines) {
    const handled = milli(l.handled);
    if (handled <= 0n) continue;
    const lost = milli(l.lost) > 0n ? milli(l.lost) : 0n;
    const lossBp = (lost * 10_000n + handled / 2n) / handled;
    const payout = bandFor(l.bands ?? companyBands, lossBp);
    bases.push(percentOfMoney(l.value, asRate(payout)));
    value += toCents(l.value);
    paid += toCents(percentOfMoney(l.value, asRate(Math.min(payout, 100))));
    parts.push(`${l.product} ${pctText(lossBp)}% loss → ${payout}%`);
  }
  return { base: bases.length ? sumMoney(bases) : ZERO, value: fromCents(value), fractionBp: value > 0n ? (paid * 10_000n) / value : null, parts };
}

/** Each KPI's score (hundredths of a percent; null: nothing to judge it on). */
export function kpiScores(f: TripFacts, c: IncentiveConditions): Record<KpiKey, bigint | null> {
  const ratio = (good: number, all: number) => (all > 0 ? (BigInt(Math.max(0, good)) * 10_000n) / BigInt(all) : null);
  const needs = c.dataQualityNeeds;
  const checks = (needs.km ? 2 : 0) + (needs.deliveryPhotos ? f.deliveries : 0) + (needs.bills ? f.expenses : 0);
  const done =
    (needs.km ? Number(f.hasOpeningKm) + Number(f.hasClosingKm) : 0) +
    (needs.deliveryPhotos ? f.deliveries - f.deliveriesWithoutPhoto : 0) +
    (needs.bills ? f.expenses - f.expensesWithoutBill : 0);
  let collection: bigint | null = null;
  if (f.cashExpected !== null && f.cashShort !== null) {
    const expected = toCents(f.cashExpected);
    const short = toCents(f.cashShort) > 0n ? toCents(f.cashShort) : 0n;
    if (expected > 0n) collection = short >= expected ? 0n : ((expected - short) * 10_000n) / expected;
    else if (short > 0n) collection = 0n;
  }
  return {
    onTime: ratio(f.onTimeDeliveries, f.timedDeliveries),
    collection,
    stops: ratio(f.stops - f.skippedStops, f.stops),
    crates: f.cratesHandled > 0 ? ratio(f.cratesHandled - Math.min(f.cratesLost, f.cratesHandled), f.cratesHandled) : null,
    quality: qualityJudged(f.quality, c.qualityBands).fractionBp,
    data: ratio(done, checks),
    complaints: ratio(f.deliveries - f.disputedDeliveries, f.deliveries),
  };
}

/** The weighted score out of 100, in hundredths of a point; a KPI with nothing to judge it on leaves the rest to share its weight. Null: nothing to score. */
export function performanceScore(scores: Record<KpiKey, bigint | null>, weights: KpiWeights): bigint | null {
  let weight = 0n;
  let sum = 0n;
  for (const k of KPI_KEYS) {
    const s = scores[k];
    if (s === null || weights[k] <= 0) continue;
    weight += BigInt(weights[k]);
    sum += s * BigInt(weights[k]);
  }
  return weight > 0n ? sum / weight : null;
}

/** On the road at night: set off before [until], or back at or after [from], or back on a later day. */
export function wasNight(f: Pick<TripFacts, 'startedAt' | 'endedAt' | 'overnight'>, from: string, until: string): boolean {
  if (f.overnight) return true;
  if (f.startedAt && f.startedAt < until) return true;
  return !!f.endedAt && f.endedAt >= from;
}

/** The base of each incentive, and why it is what it is (or nothing). */
function baseOf(kind: IncentiveKind, f: TripFacts, r: IncentiveRules): { base: string; detail: string } {
  const c = r.conditions ?? DEFAULT_CONDITIONS;
  const dayPay = (when: boolean, yes: string, no: string) =>
    f.dayPay === null ? { base: ZERO, detail: 'No fixed daily pay to work it out from' } : when ? { base: f.dayPay, detail: yes } : { base: ZERO, detail: no };
  switch (kind) {
    case 'collection':
      if (!positive(f.collected)) return { base: ZERO, detail: 'Nothing collected' };
      return compareMoney(f.collected, c.minCollected) >= 0
        ? { base: f.collected, detail: `${rupees(f.collected)} collected` }
        : { base: ZERO, detail: `${rupees(f.collected)} collected — less than ${rupees(c.minCollected)}` };
    case 'backhaul':
      return positive(f.backhaulReceived) ? { base: f.backhaulReceived, detail: `${rupees(f.backhaulReceived)} backhaul rent received` } : { base: ZERO, detail: 'No backhaul paid' };
    case 'mileage': {
      const expected = f.vehicleTarget?.expectedKmPerLitre ?? r.targetKmPerLitre;
      if (!expected) return { base: ZERO, detail: 'No km/l target for this vehicle' };
      if (!f.mileage) return { base: ZERO, detail: 'No full tank on this trip — mileage is judged at the next one' };
      const judged = mileageJudged(f.mileage, { expected, minimum: f.vehicleTarget?.minimumKmPerLitre ?? null, tiers: f.vehicleTarget?.tiers ?? c.mileageTiers });
      if (!judged) return { base: ZERO, detail: 'No fuel recorded on this tank' };
      const run = `${f.mileage.km} km on ${f.mileage.litres} L = ${judged.kmPerLitre} km/l, ${pctText(judged.ofTargetBp)}% of the ${expected} target`;
      if (judged.belowMinimum) return { base: ZERO, detail: `${run} — below the ${f.vehicleTarget!.minimumKmPerLitre} km/l minimum` };
      if (judged.payoutPct === 0) return { base: ZERO, detail: `${run} — below the first slab` };
      return { base: percentOfMoney(f.mileage.cost, asRate(judged.payoutPct)), detail: `${run} → ${judged.payoutPct}% of ${rupees(f.mileage.cost)} fuel` };
    }
    case 'crates':
      if (f.cratesBack === 0) return { base: ZERO, detail: 'No crates brought back' };
      return f.cratesBack >= c.minCrates
        ? { base: f.cratesValue, detail: `${f.cratesBack} crate(s) brought back, worth ${rupees(f.cratesValue)}` }
        : { base: ZERO, detail: `${f.cratesBack} crate(s) brought back — fewer than ${c.minCrates}` };
    case 'quality': {
      if (f.deliveries === 0) return { base: ZERO, detail: 'No deliveries' };
      const q = qualityJudged(f.quality, c.qualityBands);
      if (q.parts.length === 0) return { base: ZERO, detail: 'No goods carried to judge' };
      return { base: q.base, detail: `${q.parts.join('; ')} — of ${rupees(q.value)} delivered` };
    }
    case 'new_customer':
      return f.newCustomers > 0
        ? { base: f.newCustomerValue, detail: `${f.newCustomers} new customer(s), first delivery ${rupees(f.newCustomerValue)}` }
        : { base: ZERO, detail: 'No new customer' };
    case 'performance': {
      if (f.stops === 0) return { base: ZERO, detail: 'No stops' };
      const scores = kpiScores(f, c);
      const score = performanceScore(scores, c.kpiWeights);
      if (score === null) return { base: ZERO, detail: 'Nothing to score' };
      const parts = KPI_KEYS.filter((k) => scores[k] !== null && c.kpiWeights[k] > 0).map((k) => `${KPI_LABEL[k]} ${pctText(scores[k]!)}`);
      const payout = payoutFor(c.kpiPayout, score);
      const head = `Score ${pctText(score)}/100 (${parts.join(', ')})`;
      if (payout === 0) return { base: ZERO, detail: `${head} — below the first band` };
      return { base: percentOfMoney(f.deliveredValue, asRate(payout)), detail: `${head} → ${payout}% of ${rupees(f.deliveredValue)} delivered` };
    }
    case 'night_duty':
      return dayPay(wasNight(f, r.nightFrom, r.nightUntil), `On the road at night (${f.startedAt ?? '—'} to ${f.endedAt ?? '—'})`, 'No night duty');
    case 'data_quality': {
      const needs = c.dataQualityNeeds;
      const gaps = [
        needs.km && (!f.hasOpeningKm || !f.hasClosingKm) ? 'KM not recorded' : null,
        needs.deliveryPhotos && f.deliveriesWithoutPhoto > 0 ? `${f.deliveriesWithoutPhoto} delivery(ies) without a photo` : null,
        needs.bills && f.expensesWithoutBill > 0 ? `${f.expensesWithoutBill} expense(s) without a bill` : null,
      ].filter((g): g is string => g !== null);
      const asked = [needs.km ? 'KM' : null, needs.deliveryPhotos ? 'delivery photos' : null, needs.bills ? 'bills' : null].filter(Boolean).join(', ');
      return dayPay(gaps.length === 0, asked ? `${asked} all recorded` : 'Nothing required', gaps.join('; '));
    }
    case 'completion':
      return f.outcome === null
        ? dayPay(true, 'If the owner closes the trip as a pass', '')
        : dayPay(f.outcome === 'pass' || c.completionOnException, f.outcome === 'pass' ? 'Closed as a pass' : 'Closed with an approved exception', 'Closed with an exception');
  }
}

/**
 * The trip's incentives under the owner's rules: one line for each one the
 * owner has switched on (an amount of nothing says why), in the rules' order.
 */
export function incentivesOf(facts: TripFacts, rules: IncentiveRules): IncentiveLine[] {
  const out: IncentiveLine[] = [];
  for (const kind of INCENTIVE_KINDS) {
    const rule = rules.rules.find((x) => x.kind === kind);
    if (!rule?.enabled) continue;
    const { base, detail } = baseOf(kind, facts, rules);
    out.push({ kind, base, percent: rule.percent, amount: percentOfMoney(base, rule.percent), detail });
  }
  return out;
}

/** The driver's fixed pay for a day, from the pay rate in force: daily as it is, monthly over the month's days, hourly for an 8-hour day. */
export function dayPayOf(rate: { payBasis: 'monthly' | 'daily' | 'hourly' | 'piece'; rate: string } | null, date: string): string | null {
  if (!rate) return null;
  switch (rate.payBasis) {
    case 'daily':
      return fromCents(toCents(rate.rate));
    case 'hourly':
      return fromCents(toCents(rate.rate) * 8n);
    case 'monthly': {
      const [y, m] = date.split('-').map(Number);
      const days = BigInt(new Date(Date.UTC(y, m, 0)).getUTCDate());
      return fromCents((toCents(rate.rate) * 2n + days) / (2n * days));
    }
    default:
      return null;
  }
}
