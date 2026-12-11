/* eslint-disable camelcase */

// Driver incentives per driver (the client, 12 Dec 2026: "when the role is
// Driver, I need to customise the incentive rules"):
//
// workforce.driver_incentive_override — for one driver, an incentive's own
// on/off and percentage in place of the company's (Settings → Rates & rules).
// A driver with no rows follows the company's rules; each kind not listed
// also follows them. The slabs, bands and weights stay the company's, the
// vehicle's and the product's. Worked out at a trip's close and kept there,
// so changing a driver's rules never rewrites a closed trip.

exports.shorthands = undefined;

const T = { schema: 'workforce', name: 'driver_incentive_override' };
const KINDS = ['collection', 'backhaul', 'mileage', 'crates', 'quality', 'new_customer', 'performance', 'night_duty', 'data_quality', 'completion'];

exports.up = (pgm) => {
  pgm.createTable(T, {
    employee_id: { type: 'uuid', primaryKey: true, references: { schema: 'trading_partners', name: 'employee' }, onDelete: 'RESTRICT' },
    kind: { type: 'text', primaryKey: true },
    tenant_id: { type: 'uuid', notNull: true, references: { schema: 'tenant', name: 'tenant' }, onDelete: 'RESTRICT' },
    enabled: { type: 'boolean', notNull: true },
    percent: { type: 'numeric(7,3)', notNull: true },
    updated_by: { type: 'uuid', notNull: true, references: { schema: 'identity', name: 'app_user' }, onDelete: 'RESTRICT' },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint(T, 'driver_incentive_override_valid', {
    check: `kind IN (${KINDS.map((k) => `'${k}'`).join(', ')}) AND percent >= 0 AND percent <= 100`,
  });
  pgm.createIndex(T, ['tenant_id']);
  pgm.createIndex(T, ['updated_by']);
  pgm.sql(`
    CREATE TRIGGER driver_incentive_override_tenant BEFORE INSERT OR UPDATE OF tenant_id, employee_id ON workforce.driver_incentive_override
      FOR EACH ROW EXECUTE FUNCTION tenant.inherit_tenant_id('trading_partners.employee', 'employee_id')
  `);
  pgm.sql('ALTER TABLE workforce.driver_incentive_override ENABLE ROW LEVEL SECURITY');
  pgm.sql('ALTER TABLE workforce.driver_incentive_override FORCE ROW LEVEL SECURITY');
  pgm.sql('CREATE POLICY driver_incentive_override_tenant_isolation ON workforce.driver_incentive_override USING (tenant_id = current_tenant_id())');
  // Saved as a whole: the driver's rows replaced, or removed to follow the company's.
  pgm.sql('GRANT SELECT, INSERT, DELETE ON workforce.driver_incentive_override TO morbeez_app');
};

exports.down = (pgm) => {
  pgm.dropTable(T);
};
