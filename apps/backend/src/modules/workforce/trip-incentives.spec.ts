import {
  bandFor,
  conditionsOf,
  dayPayOf,
  DEFAULT_CONDITIONS,
  fuelSaved,
  IncentiveRules,
  incentivesOf,
  INCENTIVE_KINDS,
  kpiScores,
  mileageJudged,
  payoutFor,
  performanceScore,
  TripFacts,
  wasNight,
} from './trip-incentives';

const facts = (over: Partial<TripFacts> = {}): TripFacts => ({
  outcome: 'pass',
  dayPay: '1200.00',
  collected: '152000.00',
  backhaulReceived: '3500.00',
  deliveredValue: '150000.00',
  deliveries: 5,
  stops: 8,
  skippedStops: 0,
  cratesBack: 20,
  cratesValue: '20000.00',
  newCustomers: 1,
  newCustomerValue: '10000.00',
  startedAt: '06:12',
  endedAt: '18:20',
  overnight: false,
  hasOpeningKm: true,
  hasClosingKm: true,
  deliveriesWithoutPhoto: 0,
  expenses: 3,
  expensesWithoutBill: 0,
  mileage: { km: 620, litres: '65.400', cost: '6049.50' },
  vehicleTarget: null,
  quality: [
    { product: 'Tomato', handled: '1000.000', lost: '5.000', value: '100000.00', bands: null },
    { product: 'Onion', handled: '500.000', lost: '12.500', value: '50000.00', bands: null },
  ],
  timedDeliveries: 4,
  onTimeDeliveries: 4,
  cashExpected: '50000.00',
  cashShort: '0.00',
  cratesHandled: 40,
  cratesLost: 0,
  disputedDeliveries: 0,
  ...over,
});

const PERCENT: Record<string, string> = {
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
const rules = (over: Partial<IncentiveRules> = {}): IncentiveRules => ({
  rules: INCENTIVE_KINDS.map((kind) => ({ kind, enabled: true, percent: PERCENT[kind] })),
  targetKmPerLitre: '8.50',
  nightFrom: '21:00',
  nightUntil: '05:00',
  ...over,
});
const lineOf = (f: TripFacts, kind: string, r = rules()) => incentivesOf(f, r).find((l) => l.kind === kind)!;
const amounts = (f: TripFacts, r = rules()) => Object.fromEntries(incentivesOf(f, r).map((l) => [l.kind, l.amount]));

describe('the incentive engine (driver app D7, V2)', () => {
  it('each a percentage of its base — a good day', () => {
    expect(amounts(facts())).toEqual({
      collection: '304.00', // 0.2% of 1,52,000
      backhaul: '350.00', // 10% of 3,500
      mileage: '151.24', // 9.48 km/l is 111.5% of 8.50 → 125% of ₹6,049.50 fuel = 7,561.88; 2% of it
      crates: '200.00', // 1% of 20,000
      quality: '125.00', // Tomato 0.5% loss → 100% of 1,00,000; Onion 2.5% → 50% of 50,000; 0.1% of 1,25,000
      new_customer: '200.00', // 2% of a 10,000 first delivery
      performance: '300.00', // score 96.7 → 100% of 1,50,000; 0.2% of it
      night_duty: '0.00',
      data_quality: '120.00', // 10% of the day's 1,200
      completion: '240.00', // 20% of 1,200, closed as a pass
    });
  });

  it('only what the owner switched on', () => {
    const only = rules({ rules: [{ kind: 'backhaul', enabled: true, percent: '10.000' }, { kind: 'collection', enabled: false, percent: '1.000' }] });
    expect(incentivesOf(facts(), only).map((l) => l.kind)).toEqual(['backhaul']);
    expect(incentivesOf(facts(), rules({ rules: [] }))).toEqual([]);
  });

  it('nothing earned says why', () => {
    const lines = incentivesOf(
      facts({ collected: '0.00', backhaulReceived: '0.00', cratesBack: 0, newCustomers: 0, expensesWithoutBill: 1, outcome: 'approved_exception', mileage: null, quality: [] }),
      rules(),
    );
    const why = Object.fromEntries(lines.map((l) => [l.kind, `${l.amount} ${l.detail}`]));
    expect(why).toMatchObject({
      collection: '0.00 Nothing collected',
      backhaul: '0.00 No backhaul paid',
      mileage: '0.00 No full tank on this trip — mileage is judged at the next one',
      crates: '0.00 No crates brought back',
      quality: '0.00 No goods carried to judge',
      new_customer: '0.00 No new customer',
      data_quality: '0.00 1 expense(s) without a bill',
      completion: '0.00 Closed with an exception',
    });
  });

  it('before the close, completion is what a pass would pay', () => {
    expect(amounts(facts({ outcome: null })).completion).toBe('240.00');
  });

  it('no fixed daily pay, no incentive on it', () => {
    const a = amounts(facts({ dayPay: null }));
    expect([a.data_quality, a.completion, a.night_duty]).toEqual(['0.00', '0.00', '0.00']);
  });

  it('night duty: set off before the night ends, back after it starts, or back the next day', () => {
    expect(wasNight({ startedAt: '04:30', endedAt: '14:00', overnight: false }, '21:00', '05:00')).toBe(true);
    expect(wasNight({ startedAt: '06:00', endedAt: '21:15', overnight: false }, '21:00', '05:00')).toBe(true);
    expect(wasNight({ startedAt: '19:00', endedAt: '01:30', overnight: true }, '21:00', '05:00')).toBe(true);
    expect(wasNight({ startedAt: '06:00', endedAt: '20:59', overnight: false }, '21:00', '05:00')).toBe(false);
    expect(amounts(facts({ endedAt: '22:10' })).night_duty).toBe('300.00');
  });

  it("the day's fixed pay from the pay rate", () => {
    expect(dayPayOf({ payBasis: 'daily', rate: '1200.00' }, '2026-10-30')).toBe('1200.00');
    expect(dayPayOf({ payBasis: 'monthly', rate: '31000.00' }, '2026-10-30')).toBe('1000.00');
    expect(dayPayOf({ payBasis: 'monthly', rate: '30000.00' }, '2026-02-10')).toBe('1071.43');
    expect(dayPayOf({ payBasis: 'hourly', rate: '150.00' }, '2026-10-30')).toBe('1200.00');
    expect(dayPayOf({ payBasis: 'piece', rate: '2.00' }, '2026-10-30')).toBeNull();
    expect(dayPayOf(null, '2026-10-30')).toBeNull();
  });
});

describe('mileage: slabs against the vehicle’s own target (V2)', () => {
  const tank = { km: 620, litres: '65.400', cost: '6049.50' };

  it('km/l, % of the target and the slab', () => {
    expect(mileageJudged(tank, { expected: '8.50', minimum: null, tiers: DEFAULT_CONDITIONS.mileageTiers })).toEqual({
      kmPerLitre: '9.48',
      ofTargetBp: 11152n,
      payoutPct: 125,
      belowMinimum: false,
    });
    expect(lineOf(facts(), 'mileage').detail).toBe('620 km on 65.400 L = 9.48 km/l, 111.5% of the 8.50 target → 125% of ₹6049.50 fuel');
  });

  it("the vehicle's own target over the company's", () => {
    // 9.48 against 10.00 is 94.8% → the 90% slab, 75% of the fuel: 4,537.13; 2% of it.
    const own = facts({ vehicleTarget: { expectedKmPerLitre: '10.00', minimumKmPerLitre: '9.00', tiers: null } });
    expect(lineOf(own, 'mileage')).toMatchObject({ base: '4537.13', amount: '90.74' });
    // Its own slabs: from 90%, the full fuel.
    const slabs = facts({ vehicleTarget: { expectedKmPerLitre: '10.00', minimumKmPerLitre: null, tiers: [{ fromPct: 90, payoutPct: 100 }] } });
    expect(lineOf(slabs, 'mileage')).toMatchObject({ base: '6049.50', amount: '120.99' });
  });

  it('below the minimum, or the first slab, nothing', () => {
    const low = facts({ vehicleTarget: { expectedKmPerLitre: '10.00', minimumKmPerLitre: '9.60', tiers: null } });
    expect(lineOf(low, 'mileage')).toMatchObject({ amount: '0.00', detail: '620 km on 65.400 L = 9.48 km/l, 94.8% of the 10.00 target — below the 9.60 km/l minimum' });
    const far = facts({ vehicleTarget: { expectedKmPerLitre: '13.00', minimumKmPerLitre: null, tiers: null } });
    expect(lineOf(far, 'mileage')).toMatchObject({ amount: '0.00', detail: '620 km on 65.400 L = 9.48 km/l, 72.9% of the 13.00 target — below the first slab' });
  });

  it('no target anywhere, nothing', () => {
    expect(lineOf(facts(), 'mileage', rules({ targetKmPerLitre: null }))).toMatchObject({ amount: '0.00', detail: 'No km/l target for this vehicle' });
  });

  it('slabs: the highest reached', () => {
    const tiers = DEFAULT_CONDITIONS.mileageTiers;
    expect([7999n, 8000n, 8999n, 9000n, 10000n, 10999n, 11000n].map((bp) => payoutFor(tiers, bp))).toEqual([0, 50, 50, 75, 100, 100, 125]);
  });

  it('the fuel saved against the target, at its cost (kept for reference)', () => {
    expect(fuelSaved(tank, '8.50')).toEqual({ litres: '7.541', value: '697.54' });
    expect(fuelSaved({ ...tank, km: 500 }, '8.50')).toEqual({ litres: '0.000', value: '0.00' });
    expect(fuelSaved(null, '8.50')).toBeNull();
  });
});

describe('quality: each product by its loss band (V2)', () => {
  it('the bands: up to each edge, its payout; above the last, nothing', () => {
    const bands = DEFAULT_CONDITIONS.qualityBands;
    expect([0n, 100n, 101n, 200n, 300n, 301n].map((bp) => bandFor(bands, bp))).toEqual([100, 100, 75, 75, 50, 0]);
  });

  it("each product judged by its own loss, and says so", () => {
    expect(lineOf(facts(), 'quality')).toMatchObject({
      base: '125000.00',
      amount: '125.00',
      detail: 'Tomato 0.5% loss → 100%; Onion 2.5% loss → 50% — of ₹150000.00 delivered',
    });
  });

  it("a product's own bands over the company's", () => {
    const f = facts({
      quality: [
        { product: 'Tomato', handled: '1000.000', lost: '5.000', value: '100000.00', bands: null },
        { product: 'Onion', handled: '500.000', lost: '12.500', value: '50000.00', bands: [{ upToPct: 3, payoutPct: 100 }] },
      ],
    });
    expect(lineOf(f, 'quality').amount).toBe('150.00');
  });

  it('a loss above the last band pays nothing on that product', () => {
    const f = facts({
      quality: [
        { product: 'Tomato', handled: '1000.000', lost: '5.000', value: '100000.00', bands: null },
        { product: 'Onion', handled: '500.000', lost: '20.000', value: '50000.00', bands: null },
      ],
    });
    expect(lineOf(f, 'quality')).toMatchObject({ base: '100000.00', amount: '100.00' });
  });
});

describe('performance: a weighted score out of 100 (V2)', () => {
  it('each KPI, and the score', () => {
    const scores = kpiScores(facts(), DEFAULT_CONDITIONS);
    expect(scores).toEqual({ onTime: 10000n, collection: 10000n, stops: 10000n, crates: 10000n, quality: 8333n, data: 10000n, complaints: 10000n });
    expect(performanceScore(scores, DEFAULT_CONDITIONS.kpiWeights)).toBe(9666n);
    expect(lineOf(facts(), 'performance').detail).toBe(
      'Score 96.7/100 (On-time delivery 100.0, Collection discipline 100.0, Stops completed 100.0, Crate management 100.0, Product quality 83.3, Data accuracy 100.0, Customer complaints 100.0) → 100% of ₹150000.00 delivered',
    );
  });

  it('late deliveries bring it down a band', () => {
    // On time 2 of 4: score 86.7 → 75% of 1,50,000; 0.2% of it.
    expect(lineOf(facts({ onTimeDeliveries: 2 }), 'performance')).toMatchObject({ base: '112500.00', amount: '225.00' });
  });

  it('cash short, crates lost and complaints count', () => {
    const scores = kpiScores(facts({ cashShort: '5000.00', cratesLost: 4, disputedDeliveries: 1 }), DEFAULT_CONDITIONS);
    expect([scores.collection, scores.crates, scores.complaints]).toEqual([9000n, 9000n, 8000n]);
  });

  it('a KPI with nothing to judge leaves the others its weight', () => {
    // No delivery times asked, and an estimate before the close (no cash count): 65 points of weight left.
    const f = facts({ timedDeliveries: 0, onTimeDeliveries: 0, cashExpected: null, cashShort: null });
    const scores = kpiScores(f, DEFAULT_CONDITIONS);
    expect([scores.onTime, scores.collection]).toEqual([null, null]);
    expect(performanceScore(scores, DEFAULT_CONDITIONS.kpiWeights)).toBe(9487n);
  });

  it('below the first band, nothing', () => {
    const f = facts({ onTimeDeliveries: 0, skippedStops: 8 });
    expect(lineOf(f, 'performance')).toMatchObject({ amount: '0.00' });
    expect(lineOf(f, 'performance').detail).toMatch(/^Score 56\.7\/100 .* — below the first band$/);
  });

  it("the owner's weights", () => {
    const onlyStops = { ...DEFAULT_CONDITIONS, kpiWeights: { onTime: 0, collection: 0, stops: 100, crates: 0, quality: 0, data: 0, complaints: 0 } };
    expect(performanceScore(kpiScores(facts({ skippedStops: 2 }), onlyStops), onlyStops.kpiWeights)).toBe(7500n);
  });
});

describe('the owner’s eligibility conditions (the client: customisable)', () => {
  const c = (over: Partial<ReturnType<typeof conditionsOf>> = {}) => ({ ...conditionsOf({}), ...over });

  it('start from the proposal; anything missing or malformed is the default', () => {
    expect(conditionsOf(undefined)).toEqual(DEFAULT_CONDITIONS);
    expect(conditionsOf({ minCollected: 'lots', minCrates: 0, dataQualityNeeds: { bills: false } })).toEqual({
      ...DEFAULT_CONDITIONS,
      minCrates: 1,
      dataQualityNeeds: { km: true, deliveryPhotos: true, bills: false },
    });
    // Slabs that don't rise, weights that don't make 100: the defaults.
    const bad = conditionsOf({
      mileageTiers: [{ fromPct: 100, payoutPct: 100 }, { fromPct: 90, payoutPct: 50 }],
      qualityBands: [{ upToPct: 2, payoutPct: 100 }, { upToPct: 2, payoutPct: 50 }],
      kpiWeights: { onTime: 20, collection: 15, stops: 20, crates: 10, quality: 20, data: 10, complaints: 4 },
      kpiPayout: 'all',
    });
    expect(bad).toEqual(DEFAULT_CONDITIONS);
    const good = conditionsOf({ mileageTiers: [{ fromPct: 95, payoutPct: 100 }], kpiPayout: [{ fromPct: 85, payoutPct: 100 }] });
    expect([good.mileageTiers, good.kpiPayout]).toEqual([[{ fromPct: 95, payoutPct: 100 }], [{ fromPct: 85, payoutPct: 100 }]]);
  });

  it('a minimum collection, a minimum of crates', () => {
    const r = rules({ conditions: c({ minCollected: '200000.00', minCrates: 25 }) });
    expect(amounts(facts(), r).collection).toBe('0.00');
    expect(amounts(facts(), r).crates).toBe('0.00');
    expect(amounts(facts({ collected: '250000.00', cratesBack: 25 }), r)).toMatchObject({ collection: '500.00', crates: '200.00' });
  });

  it('data quality asks only for what the owner wants recorded', () => {
    const f = facts({ expensesWithoutBill: 2 });
    expect(amounts(f).data_quality).toBe('0.00');
    const line = incentivesOf(f, rules({ conditions: c({ dataQualityNeeds: { km: true, deliveryPhotos: true, bills: false } }) })).find((l) => l.kind === 'data_quality');
    expect(line).toMatchObject({ amount: '120.00', detail: 'KM, delivery photos all recorded' });
  });

  it('trip completion may count an approved exception', () => {
    expect(amounts(facts({ outcome: 'approved_exception' })).completion).toBe('0.00');
    expect(amounts(facts({ outcome: 'approved_exception' }), rules({ conditions: c({ completionOnException: true }) })).completion).toBe('240.00');
  });
});
