/* eslint-disable camelcase */

// Loaders and their pay (the client, 12 Dec 2026):
//
// 1. "Instead of procurement, keep loader": the worker role 'procurement'
//    becomes 'loader' — existing workers and role-based incentive rules move
//    over. (Buying from farmers, the Procurement module, is untouched.)
// 2. "Basic pay + incentive (a target weight per day, thereafter per kg)":
//    a daily, monthly or hourly pay rate may carry a daily target — so many
//    units (kg) a day — and a rate for each unit above it, worked out day by
//    day from the units recorded on the worker's work that day.
//    "Per kg" alone is a piece rate with the unit kg (already possible).

exports.shorthands = undefined;

const RATE = { schema: 'workforce', name: 'pay_rate' };
const EMPLOYEE = { schema: 'trading_partners', name: 'employee' };
const EMPLOYEE_CHECK = (roles) => `role_type IN (${ROLES(roles)})`;
const RULE = { schema: 'workforce', name: 'incentive_rule' };
const ROLES = (roles) => roles.map((r) => `'${r}'`).join(', ');
const RULE_CHECK = (roles) => `basis IN ('per_trip', 'per_unit', 'attendance') AND amount > 0 AND threshold >= 0
            AND length(btrim(name)) >= 2
            AND (role_type IS NULL OR role_type IN (${ROLES(roles)}))
            AND (effective_to IS NULL OR effective_to >= effective_from)`;
const OLD_ROLES = ['driver', 'warehouse', 'procurement', 'finance', 'other'];
const NEW_ROLES = ['driver', 'warehouse', 'loader', 'finance', 'other'];

// FORCE ROW LEVEL SECURITY hides every row from a non-superuser owner, so it's lifted around each backfill.
function backfill(pgm, table, sql) {
  pgm.sql(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
  pgm.sql(sql);
  pgm.sql(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
}

exports.up = (pgm) => {
  // ---- 1. Procurement → Loader ----
  pgm.dropConstraint(EMPLOYEE, 'employee_role_type_valid');
  backfill(pgm, 'trading_partners.employee', "UPDATE trading_partners.employee SET role_type = 'loader' WHERE role_type = 'procurement'");
  pgm.addConstraint(EMPLOYEE, 'employee_role_type_valid', { check: EMPLOYEE_CHECK(NEW_ROLES) });
  pgm.dropConstraint(RULE, 'incentive_rule_valid');
  backfill(pgm, 'workforce.incentive_rule', "UPDATE workforce.incentive_rule SET role_type = 'loader' WHERE role_type = 'procurement'");
  pgm.addConstraint(RULE, 'incentive_rule_valid', { check: RULE_CHECK(NEW_ROLES) });

  // ---- 2. A daily target, and so much a unit above it ----
  pgm.addColumns(RATE, {
    // So many units a day are covered by the basic pay...
    target_units: { type: 'numeric(12,3)' },
    // ...and each unit above them that day earns this.
    over_target_rate: { type: 'numeric(12,2)' },
  });
  pgm.dropConstraint(RATE, 'pay_rate_valid');
  pgm.addConstraint(RATE, 'pay_rate_valid', {
    check: `pay_basis IN ('monthly', 'daily', 'hourly', 'piece') AND rate > 0
            AND (target_units IS NULL) = (over_target_rate IS NULL)
            AND (target_units IS NULL OR (pay_basis <> 'piece' AND target_units >= 0 AND over_target_rate > 0))
            AND (pay_basis = 'piece' OR target_units IS NOT NULL) = (unit_label IS NOT NULL)
            AND (effective_to IS NULL OR effective_to >= effective_from)`,
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint(RATE, 'pay_rate_valid');
  // A target can't be kept: its rates lose it (the basic pay stays).
  backfill(pgm, 'workforce.pay_rate', "UPDATE workforce.pay_rate SET unit_label = NULL WHERE target_units IS NOT NULL");
  pgm.dropColumns(RATE, ['target_units', 'over_target_rate']);
  pgm.addConstraint(RATE, 'pay_rate_valid', {
    check: `pay_basis IN ('monthly', 'daily', 'hourly', 'piece') AND rate > 0
            AND (pay_basis = 'piece') = (unit_label IS NOT NULL)
            AND (effective_to IS NULL OR effective_to >= effective_from)`,
  });

  pgm.dropConstraint(RULE, 'incentive_rule_valid');
  backfill(pgm, 'workforce.incentive_rule', "UPDATE workforce.incentive_rule SET role_type = 'procurement' WHERE role_type = 'loader'");
  pgm.addConstraint(RULE, 'incentive_rule_valid', { check: RULE_CHECK(OLD_ROLES) });
  pgm.dropConstraint(EMPLOYEE, 'employee_role_type_valid');
  backfill(pgm, 'trading_partners.employee', "UPDATE trading_partners.employee SET role_type = 'procurement' WHERE role_type = 'loader'");
  pgm.addConstraint(EMPLOYEE, 'employee_role_type_valid', { check: EMPLOYEE_CHECK(OLD_ROLES) });
};
