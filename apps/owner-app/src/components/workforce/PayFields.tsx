'use client';

import type { PayRate } from '@morbeez/shared-types';
import { Field } from '@/components/ui/Form';
import { parseMoney } from '@/lib/parse';

/**
 * A worker's pay, as entered (the client, 12 Dec 2026): by the day or a
 * monthly salary — optionally with a daily target weight and so much a kg
 * above it — per kg alone, by the piece, or by the hour. Shared by Add a
 * worker and the worker's pay dialog, so pay is set in one window.
 */
export type PayChoice = 'daily' | 'monthly' | 'per_kg' | 'piece' | 'hourly';

export interface PayState {
  choice: PayChoice;
  amount: string;
  unit: string;
  withTarget: boolean;
  target: string;
  over: string;
  from: string;
}

export const PAY_CHOICES: [PayChoice, string][] = [
  ['daily', 'By the day'],
  ['monthly', 'A monthly salary'],
  ['per_kg', 'Per kg'],
  ['piece', 'By the piece (crate, bag…)'],
  ['hourly', 'By the hour'],
];

/** The form's start: from the current rate, if any; a target where it had one. */
export function payStateFrom(current: PayRate | null | undefined, today: string, fallback: PayChoice = 'daily'): PayState {
  const choice: PayChoice = !current
    ? fallback
    : current.payBasis === 'piece'
      ? current.unitLabel?.trim().toLowerCase() === 'kg'
        ? 'per_kg'
        : 'piece'
      : current.payBasis;
  return {
    choice,
    amount: '',
    unit: current?.payBasis === 'piece' && choice === 'piece' ? current.unitLabel ?? 'crate' : 'crate',
    withTarget: !!current?.targetUnits,
    target: current?.targetUnits ? String(Number(current.targetUnits)) : '',
    over: current?.overTargetRate ? String(Number(current.overTargetRate)) : '',
    from: today,
  };
}

const canTarget = (c: PayChoice) => c === 'daily' || c === 'monthly' || c === 'hourly';

/** The body for POST workforce/workers/:id/pay-rates, or what to fix. */
export function payBody(s: PayState): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const r = parseMoney(s.amount, s.choice === 'per_kg' ? 'the rate per kg' : 'the pay', true);
  if (!r.ok) return r;
  if (!s.from) return { ok: false, error: 'Choose the date it starts.' };
  if (s.choice === 'piece' && !s.unit.trim()) return { ok: false, error: 'Say what one piece is.' };
  const body: Record<string, unknown> = {
    payBasis: s.choice === 'per_kg' ? 'piece' : s.choice,
    rate: r.value,
    effectiveFrom: s.from,
  };
  if (s.choice === 'per_kg') body.unitLabel = 'kg';
  if (s.choice === 'piece') body.unitLabel = s.unit.trim();
  if (canTarget(s.choice) && s.withTarget) {
    const target = Number(s.target);
    if (!(s.target.trim() !== '' && /^\d+(\.\d{1,3})?$/.test(s.target.trim()) && target >= 0)) return { ok: false, error: 'The target: kg a day, 0 or more.' };
    const over = parseMoney(s.over, 'the rate per kg above the target', true);
    if (!over.ok) return over;
    body.unitLabel = 'kg';
    body.targetUnits = target;
    body.overTargetRate = over.value;
  }
  return { ok: true, body };
}

/** What a pay rate reads as: "₹500 a day + ₹0.50 a kg above 1000 kg a day". */
export function targetText(rate: PayRate, money: (v: string) => string): string | null {
  if (!rate.targetUnits || !rate.overTargetRate) return null;
  return `+ ${money(rate.overTargetRate)} a ${rate.unitLabel ?? 'unit'} above ${Number(rate.targetUnits)} ${rate.unitLabel ?? 'units'} a day`;
}

export function PayFields({ state, onChange, currency, optional }: { state: PayState; onChange: (s: PayState) => void; currency: string; optional?: boolean }) {
  const set = (p: Partial<PayState>) => onChange({ ...state, ...p });
  const amountLabel =
    state.choice === 'daily'
      ? 'Basic pay a day'
      : state.choice === 'monthly'
        ? 'Salary a month'
        : state.choice === 'per_kg'
          ? 'Rate per kg'
          : state.choice === 'piece'
            ? 'Rate per piece'
            : 'Rate an hour';
  return (
    <>
      <Field label="Paid">
        {(p) => (
          <select {...p} value={state.choice} onChange={(e) => set({ choice: e.target.value as PayChoice })}>
            {PAY_CHOICES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label={`${amountLabel} (${currency})${optional ? ' — optional' : ''}`}
        hint={
          state.choice === 'per_kg'
            ? 'Every kg recorded on their work that day is paid.'
            : state.choice === 'monthly'
              ? "Incentives that are a % of the day's pay use the salary ÷ the days in that month."
              : undefined
        }
      >
        {(p) => <input {...p} inputMode="decimal" value={state.amount} onChange={(e) => set({ amount: e.target.value })} />}
      </Field>
      {state.choice === 'piece' && <Field label="Per">{(p) => <input {...p} maxLength={20} value={state.unit} onChange={(e) => set({ unit: e.target.value })} />}</Field>}
      {canTarget(state.choice) && (
        <div className="field field-check form-wide">
          <input id="pay-with-target" type="checkbox" checked={state.withTarget} onChange={(e) => set({ withTarget: e.target.checked })} />
          <label htmlFor="pay-with-target">+ so much a kg above a daily target weight</label>
        </div>
      )}
      {canTarget(state.choice) && state.withTarget && (
        <>
          <Field label="Target a day (kg)" hint="Covered by the basic pay.">
            {(p) => <input {...p} inputMode="decimal" value={state.target} onChange={(e) => set({ target: e.target.value })} />}
          </Field>
          <Field label={`Per kg above it (${currency})`} hint="For each kg over the target that day.">
            {(p) => <input {...p} inputMode="decimal" value={state.over} onChange={(e) => set({ over: e.target.value })} />}
          </Field>
        </>
      )}
      <Field label="Starts on">{(p) => <input {...p} type="date" value={state.from} onChange={(e) => set({ from: e.target.value })} />}</Field>
    </>
  );
}
