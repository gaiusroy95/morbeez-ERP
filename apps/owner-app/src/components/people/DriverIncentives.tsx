'use client';

import { useState } from 'react';
import type { DriverIncentiveSettings, KpiKey, KpiWeights, TripIncentives } from '@morbeez/shared-types';
import { Panel, ErrorState, SkeletonLines } from '@/components/ui/Panel';
import { ActionBar, Field } from '@/components/ui/Form';
import { apiSend } from '@/lib/api/client';
import { useAction } from '@/lib/hooks/use-action';
import { useDriverIncentives } from '@/lib/hooks/use-admin';
import { formatRate } from '@/lib/format';
import { useT } from '@/lib/i18n';

type Row = { kind: string; label: string; base: string; enabled: boolean; percent: string };
/** A slab or band being edited: its edge (from %, score, or up-to loss %) and its payout %. */
type Step = { edge: string; payout: string };

const KPIS: { key: KpiKey; label: string }[] = [
  { key: 'onTime', label: 'On-time delivery' },
  { key: 'collection', label: 'Collection discipline' },
  { key: 'stops', label: 'Stops completed' },
  { key: 'crates', label: 'Crate management' },
  { key: 'quality', label: 'Product quality' },
  { key: 'data', label: 'Data accuracy' },
  { key: 'complaints', label: 'Customer complaints' },
];

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
/** Edges rising, each a number in range; payouts 0–1000. */
export function stepsValid(steps: Step[], maxEdge: number): boolean {
  if (steps.length === 0 || steps.length > 10) return false;
  return steps.every((s, i) => {
    const e = num(s.edge);
    const p = num(s.payout);
    return e >= 0 && e <= maxEdge && p >= 0 && p <= 1000 && (i === 0 || e > num(steps[i - 1].edge));
  });
}

/**
 * Slabs or bands, one row each: the edge (from or up to) and the payout.
 * Shared with a vehicle's own slabs and a product's own bands.
 */
export function StepsEditor({
  steps,
  onChange,
  edgeLabel,
  payoutLabel,
  disabled,
  name,
}: {
  steps: Step[];
  onChange: (s: Step[]) => void;
  edgeLabel: string;
  payoutLabel: string;
  disabled?: boolean;
  name: string;
}) {
  const t = useT();
  const set = (i: number, patch: Partial<Step>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="steps-editor">
      <table className="table compact">
        <thead>
          <tr>
            <th className="num">{t(edgeLabel)}</th>
            <th className="num">{t(payoutLabel)}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {steps.map((s, i) => (
            <tr key={i}>
              <td className="num">
                <input className="percent-input" aria-label={`${t(name)} ${i + 1}: ${t(edgeLabel)}`} inputMode="decimal" value={s.edge} disabled={disabled} onChange={(e) => set(i, { edge: e.target.value })} />
              </td>
              <td className="num">
                <input className="percent-input" aria-label={`${t(name)} ${i + 1}: ${t(payoutLabel)}`} inputMode="decimal" value={s.payout} disabled={disabled} onChange={(e) => set(i, { payout: e.target.value })} />
              </td>
              <td>
                {!disabled && steps.length > 1 && (
                  <button type="button" className="button button-ghost" onClick={() => onChange(steps.filter((_, j) => j !== i))}>
                    {t('Remove')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!disabled && steps.length < 10 && (
        <button type="button" className="button button-ghost" onClick={() => onChange([...steps, { edge: '', payout: '' }])}>
          {t('Add a row')}
        </button>
      )}
    </div>
  );
}

export const tiersToSteps = (xs: { fromPct: number; payoutPct: number }[]): Step[] => xs.map((x) => ({ edge: String(x.fromPct), payout: String(x.payoutPct) }));
export const bandsToSteps = (xs: { upToPct: number; payoutPct: number }[]): Step[] => xs.map((x) => ({ edge: String(x.upToPct), payout: String(x.payoutPct) }));
export const stepsToTiers = (s: Step[]) => s.map((x) => ({ fromPct: Number(x.edge), payoutPct: Number(x.payout) }));
export const stepsToBands = (s: Step[]) => s.map((x) => ({ upToPct: Number(x.edge), payoutPct: Number(x.payout) }));
export type { Step };

/**
 * Settings → Rates & rules: the drivers' incentives (driver app D7) — each
 * on or off and its percentage of its base, with the mileage target and the
 * night hours, and the V2 rules (the client, 11 Dec 2026): mileage slabs,
 * quality loss bands, the performance score's weights and bands. Worked out
 * from each trip's data when the owner closes it and kept; paid when the
 * owner settles the driver's pay.
 */
export function DriverIncentivesPanel({ canConfigure }: { canConfigure: boolean }) {
  const t = useT();
  const settings = useDriverIncentives();
  return (
    <Panel title={t('Driver incentives')}>
      {settings.isPending ? (
        <SkeletonLines lines={6} />
      ) : settings.error ? (
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
      ) : (
        <IncentivesForm key={settings.data.version} settings={settings.data} canConfigure={canConfigure} />
      )}
    </Panel>
  );
}

function IncentivesForm({ settings, canConfigure }: { settings: DriverIncentiveSettings; canConfigure: boolean }) {
  const t = useT();
  const [rows, setRows] = useState<Row[]>(settings.rules.map((r) => ({ kind: r.kind, label: r.label, base: r.base, enabled: r.enabled, percent: String(Number(r.percent)) })));
  const [target, setTarget] = useState(settings.targetKmPerLitre ? String(Number(settings.targetKmPerLitre)) : '');
  const [nightFrom, setNightFrom] = useState(settings.nightFrom);
  const [nightUntil, setNightUntil] = useState(settings.nightUntil);
  const c = settings.conditions;
  const [cond, setCond] = useState({
    minCollected: String(Number(c.minCollected)),
    minCrates: String(c.minCrates),
    km: c.dataQualityNeeds.km,
    deliveryPhotos: c.dataQualityNeeds.deliveryPhotos,
    bills: c.dataQualityNeeds.bills,
    completionOnException: c.completionOnException,
  });
  const setC = (patch: Partial<typeof cond>) => setCond({ ...cond, ...patch });
  const [mileageTiers, setMileageTiers] = useState<Step[]>(tiersToSteps(c.mileageTiers));
  const [qualityBands, setQualityBands] = useState<Step[]>(bandsToSteps(c.qualityBands));
  const [kpiPayout, setKpiPayout] = useState<Step[]>(tiersToSteps(c.kpiPayout));
  const [weights, setWeights] = useState<Record<KpiKey, string>>(Object.fromEntries(KPIS.map((k) => [k.key, String(c.kpiWeights[k.key])])) as Record<KpiKey, string>);
  const weightTotal = KPIS.reduce((s, k) => s + (Number(weights[k.key]) || 0), 0);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useAction((body: unknown) => apiSend('PUT', 'workforce/payroll/driver-incentives', body), [['workforce', 'driver-incentives']]);
  const set = (kind: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.kind === kind ? { ...r, ...patch } : r)));

  const submit = () => {
    const bad = rows.find((r) => r.enabled && !(Number(r.percent) >= 0 && Number(r.percent) <= 100 && r.percent.trim() !== ''));
    if (bad) return setProblem(t('{label}: a percentage from 0 to 100.', { label: t(bad.label) }));
    if (target.trim() && !(Number(target) > 0)) return setProblem(t('The km/l target: a number above 0.'));
    const whole = (v: string, min: number) => /^\d+$/.test(v.trim()) && Number(v) >= min;
    if (!(Number(cond.minCollected) >= 0 && cond.minCollected.trim() !== '')) return setProblem(t('Minimum collected: an amount, 0 or more.'));
    if (!whole(cond.minCrates, 1)) return setProblem(t('Crates: a whole number, at least 1.'));
    if (!stepsValid(mileageTiers, 1000)) return setProblem(t('Mileage slabs: each from a higher % than the one before.'));
    if (!stepsValid(qualityBands, 100)) return setProblem(t('Quality bands: each up to a higher loss % than the one before.'));
    if (!stepsValid(kpiPayout, 100)) return setProblem(t('Performance bands: each from a higher score than the one before.'));
    if (KPIS.some((k) => !whole(weights[k.key], 0)) || weightTotal !== 100) return setProblem(t('Performance weights: whole numbers, 100 in all.'));
    setProblem(null);
    save.mutate({
      version: settings.version,
      rules: rows.map((r) => ({ kind: r.kind, enabled: r.enabled, percent: Number(r.percent || 0) })),
      targetKmPerLitre: target.trim() ? Number(target) : null,
      nightFrom,
      nightUntil,
      conditions: {
        minCollected: Math.round(Number(cond.minCollected) * 100) / 100,
        minCrates: Number(cond.minCrates),
        dataQualityNeeds: { km: cond.km, deliveryPhotos: cond.deliveryPhotos, bills: cond.bills },
        completionOnException: cond.completionOnException,
        mileageTiers: stepsToTiers(mileageTiers),
        qualityBands: stepsToBands(qualityBands),
        kpiWeights: Object.fromEntries(KPIS.map((k) => [k.key, Number(weights[k.key])])) as KpiWeights,
        kpiPayout: stepsToTiers(kpiPayout),
      },
    });
  };

  return (
    <>
      <div className="table-wrap">
        <table className="table incentive-table">
          <thead>
            <tr>
              <th>{t('Incentive')}</th>
              <th className="num">%</th>
              <th>{t('Of')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.kind} className={r.enabled ? undefined : 'muted-row'}>
                <td>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={r.enabled} disabled={!canConfigure} onChange={(e) => set(r.kind, { enabled: e.target.checked })} /> {t(r.label)}
                  </label>
                </td>
                <td className="num">
                  <input
                    className="percent-input"
                    aria-label={t('{label} percentage', { label: t(r.label) })}
                    inputMode="decimal"
                    value={r.percent}
                    disabled={!canConfigure || !r.enabled}
                    onChange={(e) => set(r.kind, { percent: e.target.value })}
                  />
                </td>
                <td className="muted">{t(r.base)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-grid settings-form">
        <Field label="Company km/l target" hint="For a vehicle without its own target (set on the vehicle, under Vehicles).">
          {(p) => <input {...p} inputMode="decimal" value={target} disabled={!canConfigure} onChange={(e) => setTarget(e.target.value)} placeholder="8.5" />}
        </Field>
        <Field label="Night duty from">{(p) => <input {...p} type="time" value={nightFrom} disabled={!canConfigure} onChange={(e) => setNightFrom(e.target.value)} />}</Field>
        <Field label="Night duty until">{(p) => <input {...p} type="time" value={nightUntil} disabled={!canConfigure} onChange={(e) => setNightUntil(e.target.value)} />}</Field>
      </div>
      <h3 className="detail-subhead">{t('Eligibility conditions')}</h3>
      <div className="form-grid settings-form">
        <Field label="Collection: at least (₹) collected on the trip">
          {(p) => <input {...p} inputMode="decimal" value={cond.minCollected} disabled={!canConfigure} onChange={(e) => setC({ minCollected: e.target.value })} />}
        </Field>
        <Field label="Crates: at least this many brought back">
          {(p) => <input {...p} inputMode="numeric" value={cond.minCrates} disabled={!canConfigure} onChange={(e) => setC({ minCrates: e.target.value })} />}
        </Field>
        <fieldset className="checks form-wide">
          <legend>{t('Data quality: what must be recorded')}</legend>
          <label className="checkbox-row">
            <input type="checkbox" checked={cond.km} disabled={!canConfigure} onChange={(e) => setC({ km: e.target.checked })} /> {t('Opening and closing KM')}
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={cond.deliveryPhotos} disabled={!canConfigure} onChange={(e) => setC({ deliveryPhotos: e.target.checked })} /> {t('A photo of every delivery')}
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={cond.bills} disabled={!canConfigure} onChange={(e) => setC({ bills: e.target.checked })} /> {t('A bill for every expense')}
          </label>
        </fieldset>
        <label className="checkbox-row form-wide">
          <input type="checkbox" checked={cond.completionOnException} disabled={!canConfigure} onChange={(e) => setC({ completionOnException: e.target.checked })} />{' '}
          {t('Trip completion: also when you close a trip with an approved exception')}
        </label>
      </div>
      <h3 className="detail-subhead">{t('Mileage slabs')}</h3>
      <p className="muted">{t("By how much of the vehicle's km/l target it reached on a full tank: the share of the tank's fuel cost the percentage is taken on. Below the first slab, or the vehicle's minimum, nothing.")}</p>
      <StepsEditor name="Mileage slab" steps={mileageTiers} onChange={setMileageTiers} edgeLabel="From % of target" payoutLabel="Payout %" disabled={!canConfigure} />
      <h3 className="detail-subhead">{t('Quality bands')}</h3>
      <p className="muted">
        {t(
          'Loss on each product: weight lost at the scale, eggs broken, missing at the count, and rejections caused in transport or handling. Supplier or customer rejections, as you judge them on the trip, never count. A product may have its own bands.',
        )}
      </p>
      <StepsEditor name="Quality band" steps={qualityBands} onChange={setQualityBands} edgeLabel="Loss up to %" payoutLabel="Payout %" disabled={!canConfigure} />
      <h3 className="detail-subhead">{t('Performance score')}</h3>
      <div className="form-grid settings-form">
        {KPIS.map((k) => (
          <Field key={k.key} label={k.label}>
            {(p) => (
              <input {...p} inputMode="numeric" value={weights[k.key]} disabled={!canConfigure} onChange={(e) => setWeights({ ...weights, [k.key]: e.target.value })} />
            )}
          </Field>
        ))}
      </div>
      <p className={weightTotal === 100 ? 'muted' : 'form-error'} role="status">
        {t('Weights: {total} of 100', { total: String(weightTotal) })}
      </p>
      <StepsEditor name="Performance band" steps={kpiPayout} onChange={setKpiPayout} edgeLabel="From score" payoutLabel="Payout %" disabled={!canConfigure} />
      {(problem ?? save.error) ? (
        <p className="form-error" role="alert">
          {problem ?? (save.error as Error).message}
        </p>
      ) : null}
      {canConfigure && (
        <ActionBar>
          <button type="button" className="button button-primary" disabled={save.isPending} onClick={submit}>
            {t('Save incentives')}
          </button>
          {save.isSuccess && !save.isPending && <span className="muted">{t('Saved.')}</span>}
        </ActionBar>
      )}
      <p className="footnote">
        {t(
          "Worked out from each trip's data when you close it and kept; paid when you settle the driver's pay (monthly or as you choose). A change applies only to trips you close after it — closed trips never change. Each incentive is off until you switch it on.",
        )}
      </p>
    </>
  );
}

/** A trip's incentives for its driver: what you closed it with, or what it would pay now. */
export function TripIncentivesView({ data, currency }: { data: TripIncentives; currency: string }) {
  const t = useT();
  if (data.lines.length === 0) return null;
  return (
    <>
      <h3 className="detail-subhead">{t(data.final ? "Driver's incentives" : "Driver's incentives (estimate until you close the trip)")}</h3>
      <div className="table-wrap">
        <table className="table">
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.kind}>
                <td>
                  {t(l.label)}
                  <div className="cell-sub">{l.detail}</div>
                </td>
                <td className="num muted">{Number(l.percent)}%</td>
                <td className="num">{formatRate(l.amount, currency)}</td>
              </tr>
            ))}
            <tr className="total-row">
              <td colSpan={2}>{t('Total')}</td>
              <td className="num">{formatRate(data.total, currency)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}
