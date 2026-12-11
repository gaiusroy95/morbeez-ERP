/* eslint-disable camelcase */

// Driver incentives V2 (the client, 11 Dec 2026 — "Recommended V2 policy"):
// all ten incentives stay; four are revised. Still worked out once per trip
// when the owner closes it and kept (workforce.trip_incentive), paid when the
// owner settles the driver's pay (monthly, the client's recommendation) — a
// change of setting never recalculates a closed trip.
//
// 1. Mileage, per vehicle: fleet.vehicle_mileage_target — the vehicle's own
//    expected km/l, the minimum it must reach to earn anything, and its own
//    payout slabs (none: the company's). The company's slabs and the old
//    single target (as the fallback for a vehicle without its own) live in
//    workforce.driver_incentive_settings. The base changes from "fuel saved"
//    to "the fuel on that full tank", scaled by the slab — so a percentage
//    saved for the old base would now pay far more: mileage is switched off
//    and reset to the new suggestion, for the owner to switch on again.
// 2. Crates, per customer: trading_partners.customer.crate_incentive (their
//    returns earn the crate incentive) and what a missing or driver-damaged
//    crate of theirs recovers from the driver (none: replacement cost).
//    crates.crate_loss gains recovery 'driver' (from the trip's driver, with
//    its cause) — no ledger entry until the settlement that deducts it:
//    workforce.driver_recovery, settled once (settlement_line kind
//    'crate_recovery', Cr Crate loss recoveries at approval).
// 3. Quality, per commodity: trading_partners.product.quality_bands — the
//    product's own loss bands (none: the company's). A rejection counts
//    against the driver only when caused in transport or handling: the
//    owner's verdict on the shortfall (fault), else 'damaged' does and
//    the rest don't.
// 4. Performance: a weighted score out of 100 — weights and payout bands in
//    driver_incentive_settings.conditions (no column needed).

exports.shorthands = undefined;

const tenantColumn = { type: 'uuid', notNull: true, references: { schema: 'tenant', name: 'tenant' }, onDelete: 'RESTRICT' };
const userColumn = { type: 'uuid', references: { schema: 'identity', name: 'app_user' }, onDelete: 'RESTRICT' };

const CUSTOMER = { schema: 'trading_partners', name: 'customer' };
const PRODUCT = { schema: 'trading_partners', name: 'product' };
const SHORTFALL = { schema: 'fulfilment', name: 'delivery_shortfall' };
const LOSS = { schema: 'crates', name: 'crate_loss' };
const LINE = { schema: 'workforce', name: 'settlement_line' };
const TARGET = { schema: 'fleet', name: 'vehicle_mileage_target' };
const RECOVERY = { schema: 'workforce', name: 'driver_recovery' };

const LOSS_CHECK = (withDriver) => `recovery IN ('absorbed', 'invoiced', 'deducted'${withDriver ? ", 'driver'" : ''}) AND length(btrim(reason)) >= 3 AND
CASE recovery
    WHEN 'absorbed' THEN amount = 0 AND tax_amount = 0 AND invoice_id IS NULL AND ledger_entry_id IS NULL
    WHEN 'invoiced' THEN amount > 0 AND invoice_id IS NOT NULL AND ledger_entry_id IS NOT NULL${
      withDriver ? "\n    WHEN 'driver' THEN amount > 0 AND tax_amount = 0 AND invoice_id IS NULL AND ledger_entry_id IS NULL" : ''
    }
    ELSE amount > 0 AND tax_amount = 0 AND invoice_id IS NULL AND ledger_entry_id IS NOT NULL
END`;

const LINE_KINDS = ['basic', 'incentive', 'minimum_wage_topup', 'adjustment', 'advance_recovery'];
const list = (xs) => xs.map((x) => `'${x}'`).join(', ');
const LINE_CHECK = (kinds) => `kind IN (${list(kinds)}) AND
CASE kind
    WHEN 'advance_recovery' THEN amount < 0 AND advance_id IS NOT NULL${kinds.includes('crate_recovery') ? "\n    WHEN 'crate_recovery' THEN amount < 0" : ''}
    WHEN 'adjustment' THEN amount <> 0
    ELSE amount >= 0
END`;

function isolate(pgm, qualified, table, updatable) {
  pgm.sql(`ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY`);
  pgm.sql(`ALTER TABLE ${qualified} FORCE ROW LEVEL SECURITY`);
  pgm.sql(`CREATE POLICY ${table}_tenant_isolation ON ${qualified} USING (tenant_id = current_tenant_id())`);
  pgm.sql(`GRANT SELECT, INSERT ON ${qualified} TO morbeez_app`);
  if (updatable === '*') pgm.sql(`GRANT UPDATE ON ${qualified} TO morbeez_app`);
  else if (updatable.length) pgm.sql(`GRANT UPDATE (${updatable.join(', ')}) ON ${qualified} TO morbeez_app`);
}

exports.up = (pgm) => {
  // ---- 1. Mileage per vehicle ----
  pgm.createTable(TARGET, {
    vehicle_id: { type: 'uuid', primaryKey: true, references: { schema: 'trading_partners', name: 'vehicle' }, onDelete: 'RESTRICT' },
    tenant_id: tenantColumn,
    expected_km_per_litre: { type: 'numeric(6,2)', notNull: true },
    // Below it nothing is paid, whatever the slabs say.
    minimum_km_per_litre: { type: 'numeric(6,2)' },
    // [{ fromPct, payoutPct }] ascending; null: the company's slabs.
    tiers: { type: 'jsonb' },
    version: { type: 'integer', notNull: true, default: 1 },
    updated_by: { ...userColumn, notNull: true },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint(TARGET, 'vehicle_mileage_target_valid', {
    check: `expected_km_per_litre > 0 AND (minimum_km_per_litre IS NULL OR (minimum_km_per_litre > 0 AND minimum_km_per_litre <= expected_km_per_litre))
      AND (tiers IS NULL OR jsonb_typeof(tiers) = 'array')`,
  });
  pgm.createIndex(TARGET, ['tenant_id']);
  pgm.sql(`
    CREATE TRIGGER vehicle_mileage_target_tenant BEFORE INSERT OR UPDATE OF tenant_id, vehicle_id ON fleet.vehicle_mileage_target
      FOR EACH ROW EXECUTE FUNCTION tenant.inherit_tenant_id('trading_partners.vehicle', 'vehicle_id')
  `);
  isolate(pgm, 'fleet.vehicle_mileage_target', 'vehicle_mileage_target', '*');
  // Removed, the vehicle goes back to the company's target and slabs.
  pgm.sql('GRANT DELETE ON fleet.vehicle_mileage_target TO morbeez_app');

  // The old base was fuel saved; the new one is the fuel on the tank. A
  // percentage saved for the old would overpay: off, at the new suggestion.
  // FORCE ROW LEVEL SECURITY would hide every row from a non-superuser owner, so it's lifted around the update.
  pgm.sql('ALTER TABLE workforce.driver_incentive_rule NO FORCE ROW LEVEL SECURITY');
  pgm.sql(`UPDATE workforce.driver_incentive_rule SET enabled = false, percent = 2.000 WHERE kind = 'mileage'`);
  pgm.sql('ALTER TABLE workforce.driver_incentive_rule FORCE ROW LEVEL SECURITY');

  // ---- 2. Crates per customer, and recovery from the driver ----
  pgm.addColumns(CUSTOMER, {
    crate_incentive: { type: 'boolean', notNull: true, default: true },
    crate_missing_recovery: { type: 'numeric(12,2)' },
    crate_damage_recovery: { type: 'numeric(12,2)' },
  });
  pgm.addConstraint(CUSTOMER, 'customer_crate_recovery_valid', {
    check: '(crate_missing_recovery IS NULL OR crate_missing_recovery > 0) AND (crate_damage_recovery IS NULL OR crate_damage_recovery > 0)',
  });

  pgm.addColumns(LOSS, {
    // Why the crates went: missing, damaged in the driver's care, or damaged before delivery (no driver penalty).
    cause: { type: 'text' },
  });
  pgm.dropConstraint(LOSS, 'crate_loss_valid');
  pgm.addConstraint(LOSS, 'crate_loss_valid', { check: LOSS_CHECK(true) });
  pgm.addConstraint(LOSS, 'crate_loss_cause_valid', {
    check: `(cause IS NULL OR cause IN ('missing', 'damaged_by_driver', 'damaged_before_delivery'))
      AND (recovery <> 'driver' OR cause IN ('missing', 'damaged_by_driver'))`,
  });

  pgm.createTable(RECOVERY, {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    tenant_id: tenantColumn,
    employee_id: { type: 'uuid', notNull: true, references: { schema: 'trading_partners', name: 'employee' }, onDelete: 'RESTRICT' },
    trip_id: { type: 'uuid', notNull: true, references: { schema: 'fulfilment', name: 'trip' }, onDelete: 'RESTRICT' },
    crate_loss_id: { type: 'uuid', notNull: true, unique: true, references: LOSS, onDelete: 'RESTRICT' },
    amount: { type: 'numeric(12,2)', notNull: true },
    description: { type: 'text', notNull: true },
    work_date: { type: 'date', notNull: true },
    settlement_id: { type: 'uuid', references: { schema: 'workforce', name: 'settlement' }, onDelete: 'RESTRICT' },
    created_by: { ...userColumn, notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint(RECOVERY, 'driver_recovery_valid', { check: 'amount > 0 AND length(btrim(description)) >= 3' });
  pgm.createIndex(RECOVERY, ['employee_id', 'work_date']);
  pgm.createIndex(RECOVERY, ['trip_id']);
  pgm.createIndex(RECOVERY, ['settlement_id']);
  pgm.createIndex(RECOVERY, ['tenant_id']);
  isolate(pgm, 'workforce.driver_recovery', 'driver_recovery', ['settlement_id']);

  pgm.dropConstraint(LINE, 'settlement_line_valid');
  pgm.addConstraint(LINE, 'settlement_line_valid', { check: LINE_CHECK([...LINE_KINDS, 'crate_recovery']) });

  // ---- 3. Quality per commodity, and the owner's verdict on a rejection ----
  pgm.addColumns(PRODUCT, {
    // [{ upToPct, payoutPct }] ascending; null: the company's bands.
    quality_bands: { type: 'jsonb' },
  });
  pgm.addConstraint(PRODUCT, 'product_quality_bands_valid', { check: "quality_bands IS NULL OR jsonb_typeof(quality_bands) = 'array'" });

  pgm.addColumns(SHORTFALL, {
    // transport: caused in transport or handling (counts against the driver); supplier; customer. Null: not judged yet.
    fault: { type: 'text' },
    fault_set_by: userColumn,
    fault_set_at: { type: 'timestamptz' },
  });
  pgm.addConstraint(SHORTFALL, 'delivery_shortfall_fault_valid', {
    check: "(fault IS NULL OR fault IN ('transport', 'supplier', 'customer')) AND (fault IS NULL) = (fault_set_at IS NULL)",
  });
  pgm.createIndex(SHORTFALL, ['fault_set_by']);
  pgm.sql('GRANT UPDATE (fault, fault_set_by, fault_set_at) ON fulfilment.delivery_shortfall TO morbeez_app');
};

exports.down = (pgm) => {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM crates.crate_loss WHERE recovery = 'driver') THEN
        RAISE EXCEPTION 'Crates have been recovered from drivers — this migration cannot be undone';
      END IF;
    END $$
  `);
  pgm.sql('REVOKE UPDATE (fault, fault_set_by, fault_set_at) ON fulfilment.delivery_shortfall FROM morbeez_app');
  pgm.dropIndex(SHORTFALL, ['fault_set_by']);
  pgm.dropConstraint(SHORTFALL, 'delivery_shortfall_fault_valid');
  pgm.dropColumns(SHORTFALL, ['fault', 'fault_set_by', 'fault_set_at']);

  pgm.dropConstraint(PRODUCT, 'product_quality_bands_valid');
  pgm.dropColumns(PRODUCT, ['quality_bands']);

  pgm.dropConstraint(LINE, 'settlement_line_valid');
  pgm.addConstraint(LINE, 'settlement_line_valid', { check: LINE_CHECK(LINE_KINDS) });
  pgm.dropTable(RECOVERY);

  pgm.dropConstraint(LOSS, 'crate_loss_cause_valid');
  pgm.dropConstraint(LOSS, 'crate_loss_valid');
  pgm.addConstraint(LOSS, 'crate_loss_valid', { check: LOSS_CHECK(false) });
  pgm.dropColumns(LOSS, ['cause']);

  pgm.dropConstraint(CUSTOMER, 'customer_crate_recovery_valid');
  pgm.dropColumns(CUSTOMER, ['crate_incentive', 'crate_missing_recovery', 'crate_damage_recovery']);

  pgm.dropTable(TARGET);
};
