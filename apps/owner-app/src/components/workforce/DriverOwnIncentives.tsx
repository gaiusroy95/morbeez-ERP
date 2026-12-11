'use client';

import { useState } from 'react';
import type { DriverIncentiveSettings, DriverOwnIncentives } from '@morbeez/shared-types';
import { Field, FormDialog } from '@/components/ui/Form';
import { ErrorState, SkeletonLines } from '@/components/ui/Panel';
import { apiGet, apiSend } from '@/lib/api/client';
import { useAction } from '@/lib/hooks/use-action';
import { useQuery } from '@tanstack/react-query';

/**
 * A driver's own incentive rules (the client, 12 Dec 2026: "when the role is
 * Driver, I need to customise the incentive rules"): each incentive on or off
 * and its percentage, in place of the company's (Settings → Rates & rules).
 * The slabs, bands and weights stay the company's, the vehicle's and the
 * product's. A closed trip keeps what it was worked out with.
 */

export type OwnRuleRow = { kind: string; label: string; base: string; enabled: boolean; percent: string; companyEnabled: boolean; companyPercent: string };

export const useDriverOwnIncentives = (employeeId: string, enabled = true) =>
  useQuery({
    queryKey: ['workforce', 'worker', employeeId, 'incentives'],
    queryFn: () => apiGet<DriverOwnIncentives>(`workforce/workers/${employeeId}/incentives`),
    enabled,
  });

const pct = (v: string) => String(Number(v));
export const companyText = (r: Pick<OwnRuleRow, 'companyEnabled' | 'companyPercent'>) => (r.companyEnabled ? `Company: ${pct(r.companyPercent)}%` : 'Company: off');

/** Starting rows from the company's rules, for a new driver. */
export function rowsFromCompany(s: DriverIncentiveSettings): OwnRuleRow[] {
  return s.rules.map((r) => ({
    kind: r.kind,
    label: r.label,
    base: r.base,
    enabled: r.enabled,
    percent: String(Number(r.percent)),
    companyEnabled: r.enabled,
    companyPercent: r.percent,
  }));
}

/** Null when every row is good; else what to fix. */
export function ownRulesProblem(rows: OwnRuleRow[]): string | null {
  const bad = rows.find((r) => r.enabled && !(r.percent.trim() !== '' && /^\d+(\.\d{1,3})?$/.test(r.percent.trim()) && Number(r.percent) <= 100));
  return bad ? `${bad.label}: a percentage from 0 to 100.` : null;
}

export const ownRulesBody = (rows: OwnRuleRow[]) => ({ rules: rows.map((r) => ({ kind: r.kind, enabled: r.enabled, percent: Number(r.percent || 0) })) });

/** One row per incentive, stacked to fit a phone: on or off, its %, what it's of, and the company's beside it. */
export function OwnRulesEditor({ rows, onChange }: { rows: OwnRuleRow[]; onChange: (rows: OwnRuleRow[]) => void }) {
  const set = (kind: string, patch: Partial<OwnRuleRow>) => onChange(rows.map((r) => (r.kind === kind ? { ...r, ...patch } : r)));
  return (
    <ul className="form-wide own-incentives">
      {rows.map((r) => (
        <li key={r.kind} className={r.enabled ? undefined : 'muted-row'}>
          <label className="checkbox-row">
            <input type="checkbox" checked={r.enabled} onChange={(e) => set(r.kind, { enabled: e.target.checked })} /> {r.label}
          </label>
          <div className="own-incentive-line">
            <input
              className="percent-input"
              aria-label={`${r.label} percentage`}
              inputMode="decimal"
              value={r.percent}
              disabled={!r.enabled}
              onChange={(e) => set(r.kind, { percent: e.target.value })}
            />
            <span>% {r.base}</span>
          </div>
          <span className="incentive-base">{companyText(r)}</span>
        </li>
      ))}
    </ul>
  );
}

/** On the driver's page: which rules they're on, and the differences from the company's. */
export function DriverIncentivesSummary({ employeeId, canConfigure }: { employeeId: string; canConfigure: boolean }) {
  const own = useDriverOwnIncentives(employeeId);
  const [editing, setEditing] = useState(false);
  if (own.isPending) return <SkeletonLines lines={2} />;
  if (own.error) return <ErrorState error={own.error} onRetry={() => own.refetch()} />;
  const d = own.data;
  const differs = d.rules.filter((r) => r.enabled !== r.companyEnabled || (r.enabled && Number(r.percent) !== Number(r.companyPercent)));
  return (
    <>
      {!d.custom ? (
        <p className="footnote">Follows the company rules (Settings → Rates &amp; rules).</p>
      ) : (
        <>
          <p className="footnote">Rules of their own{differs.length === 0 ? ' — the same as the company’s for now.' : ':'}</p>
          {differs.length > 0 && (
            <ul className="own-incentive-list">
              {differs.map((r) => (
                <li key={r.kind}>
                  <strong>{r.label}</strong>: {r.enabled ? `${pct(r.percent)}%` : 'off'} <span className="muted">({companyText(r)})</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {canConfigure && (
        <button type="button" className="button" onClick={() => setEditing(true)}>
          Customise incentives
        </button>
      )}
      {editing && <OwnIncentivesDialog data={d} onClose={() => setEditing(false)} />}
    </>
  );
}

function OwnIncentivesDialog({ data, onClose }: { data: DriverOwnIncentives; onClose: () => void }) {
  const [custom, setCustom] = useState(data.custom);
  const [rows, setRows] = useState<OwnRuleRow[]>(data.rules.map((r) => ({ ...r, percent: String(Number(r.percent)) })));
  const [problem, setProblem] = useState<string | null>(null);
  const save = useAction(
    (body: unknown) => apiSend<DriverOwnIncentives>('PUT', `workforce/workers/${data.employeeId}/incentives`, body),
    [['workforce', 'worker', data.employeeId, 'incentives']],
    onClose,
  );
  return (
    <FormDialog
      title="Incentive rules for this driver"
      description={<p>Their trips are worked out with these when you close them. Trips already closed keep what they earned.</p>}
      submitLabel="Save"
      pending={save.isPending}
      error={problem ?? save.error}
      onClose={onClose}
      onSubmit={() => {
        const p = custom ? ownRulesProblem(rows) : null;
        if (p) return setProblem(p);
        setProblem(null);
        save.mutate(custom ? ownRulesBody(rows) : { rules: [] });
      }}
    >
      <IncentiveChoice custom={custom} onChange={setCustom} />
      {custom && <OwnRulesEditor rows={rows} onChange={setRows} />}
    </FormDialog>
  );
}

/** Company rules or their own. */
export function IncentiveChoice({ custom, onChange }: { custom: boolean; onChange: (custom: boolean) => void }) {
  return (
    <Field label="Incentive rules" wide hint={custom ? 'Slabs, bands and score weights stay the company’s.' : 'Set under Settings → Rates & rules.'}>
      {(p) => (
        <select {...p} value={custom ? 'custom' : 'company'} onChange={(e) => onChange(e.target.value === 'custom')}>
          <option value="company">Company rules</option>
          <option value="custom">Customise for this driver</option>
        </select>
      )}
    </Field>
  );
}
