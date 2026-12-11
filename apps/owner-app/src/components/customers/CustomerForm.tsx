'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CreateCustomerBody, CustomerRecord } from '@morbeez/shared-types';
import { Field, FormDialog } from '@/components/ui/Form';
import { apiSend } from '@/lib/api/client';
import { KEYS, useAction } from '@/lib/hooks/use-action';
import { useCurrency } from '@/lib/hooks/use-lookups';
import { firstError, optionalText, parseDecimal, parseLocation, parseMoney, parseWholeNumber, type Parsed } from '@/lib/parse';
import { LANGS, useT, type Lang } from '@/lib/i18n';
import { SearchSelect } from '@/components/forms/SearchSelect';
import { QuickAddRoute } from '@/components/forms/QuickAdd';
import { useRoutes } from '@/lib/hooks/use-delivery-orders';
import { LocationField, ShopPhotoField, uploadShopPhoto } from '@/components/customers/Onboarding';
import { OpeningBalanceField, parseOpening, postOpeningBalance, useCanPostOpening } from '@/components/finance/OpeningBalance';

/**
 * The customer form's parts, and the New customer form itself — one form
 * wherever a customer is added: the Customers page and, from a delivery
 * order, "Create new customer" (the client, 11 Dec 2026: the delivery
 * order showed a different, shorter form).
 */

// A customer's details and terms show in orders, finance and the dashboard too.
export const CUSTOMER_EFFECTS = [KEYS.customers, KEYS.lookupCustomers, KEYS.finance, KEYS.dashboard];

/** Who to ask for at the shop, and their phone. */
export function WhoFields({
  person,
  phone,
  phoneRequired = true,
  onChange,
}: {
  person: string;
  phone: string;
  /** A new customer always gives one (the client, 11 Dec 2026); an older customer saved without one may stay so. */
  phoneRequired?: boolean;
  onChange: (patch: { person?: string; phone?: string }) => void;
}) {
  return (
    <>
      <Field label="Contact person (optional)" hint="Who to ask for at the shop">
        {(props) => <input {...props} maxLength={120} value={person} onChange={(e) => onChange({ person: e.target.value })} />}
      </Field>
      <Field label={phoneRequired ? 'Phone' : 'Phone (optional)'}>
        {(props) => (
          <input {...props} type="tel" maxLength={20} required={phoneRequired} value={phone} onChange={(e) => onChange({ phone: e.target.value })} />
        )}
      </Field>
    </>
  );
}

/** Finance cost on overdue bills, on or off from the start (the client, 20 Nov 2026) — on only with a rate. */
export function FinanceCostFields({
  on,
  rate,
  grace,
  onChange,
}: {
  on: boolean;
  rate: string;
  grace: string;
  onChange: (patch: { charge?: boolean; rate?: string; grace?: string }) => void;
}) {
  const t = useT();
  return (
    <>
      <label className="check-row" style={{ gridColumn: '1 / -1' }}>
        <input type="checkbox" checked={on} onChange={(e) => onChange({ charge: e.target.checked })} />
        <span>{t('Charge finance cost (interest) on overdue bills')}</span>
      </label>
      {on && (
        <>
          <Field label="Finance charge (% a year)" hint="On what's overdue, per day: amount × rate × days ÷ 365. Up to 60">
            {(props) => <input {...props} inputMode="decimal" value={rate} onChange={(e) => onChange({ rate: e.target.value })} />}
          </Field>
          <Field label="Grace before charging (days)" hint="Days past due before the charge starts">
            {(props) => <input {...props} inputMode="numeric" value={grace} onChange={(e) => onChange({ grace: e.target.value })} />}
          </Field>
        </>
      )}
    </>
  );
}

/** Where the shop is and what it looks like (the client, 20 Nov 2026): GPS, landmark, front photo. */
export function ShopFields({
  customer,
  location,
  landmark,
  photo,
  onChange,
}: {
  customer?: CustomerRecord;
  location: string;
  landmark: string;
  photo: File | null;
  onChange: (patch: { location?: string; landmark?: string; photo?: File | null }) => void;
}) {
  return (
    <>
      <LocationField value={location} onChange={(text) => onChange({ location: text })} />
      <Field label="Landmark (optional)" hint="How the driver finds the shop, e.g. opposite the bus stand" wide>
        {(props) => <input {...props} maxLength={200} value={landmark} onChange={(e) => onChange({ landmark: e.target.value })} />}
      </Field>
      <ShopPhotoField customer={customer} file={photo} onChange={(file) => onChange({ photo: file })} />
    </>
  );
}

export function EmailNotesFields({ email, notes, onChange }: { email: string; notes: string; onChange: (patch: { email?: string; notes?: string }) => void }) {
  return (
    <>
      <Field label="Email (optional)">
        {(props) => <input {...props} type="email" value={email} onChange={(e) => onChange({ email: e.target.value })} />}
      </Field>
      <Field label="Notes (optional)" wide>
        {(props) => <textarea {...props} maxLength={500} value={notes} onChange={(e) => onChange({ notes: e.target.value })} />}
      </Field>
    </>
  );
}

/**
 * Their route (the client, 10 Dec 2026: "In new customer add option to select route — dynamic select route and
 * create new route"): their orders go on the trip for this route. Pick one, or type a new name to create it.
 */
export function RouteField({ routeId, onChange, onAddRoute }: { routeId: string; onChange: (routeId: string) => void; onAddRoute: (typed: string) => void }) {
  const t = useT();
  const routes = useRoutes();
  const active = (routes.data ?? []).filter((r) => r.status === 'active' || r.id === routeId);
  return (
    <Field label={t('Route (optional)')} hint={t('Their orders go on the trip for this route. Type a new name to create one.')} wide>
      {(props) => (
        <SearchSelect
          {...props}
          value={routeId}
          onChange={onChange}
          loading={routes.isPending}
          placeholder={t('Choose a route…')}
          searchPlaceholder={t('Search routes…')}
          options={[{ value: '', label: t('No route') }, ...active.map((r) => ({ value: r.id, label: r.name }))]}
          createLabel={t('Create new route')}
          onCreate={onAddRoute}
        />
      )}
    </Field>
  );
}

/**
 * How they give their order (the client, 10 Dec 2026: "Enable disable AI call or WhatsApp order, prefer time —
 * to which time need to call"). AI calls off: the AI agent never rings them. WhatsApp orders off: their messages
 * are kept but not read into an order. Call at: AI Calling lists them in that order.
 */
export function OrderContactFields({
  aiCalls,
  whatsappOrders,
  callTime,
  onChange,
}: {
  aiCalls: boolean;
  whatsappOrders: boolean;
  callTime: string;
  onChange: (patch: { aiCalls?: boolean; whatsappOrders?: boolean; callTime?: string }) => void;
}) {
  const t = useT();
  return (
    <fieldset className="form-wide order-contact">
      <legend>{t('Taking their order')}</legend>
      <label className="check-row">
        <input type="checkbox" checked={aiCalls} onChange={(e) => onChange({ aiCalls: e.target.checked })} />
        <span>{t('AI call — the AI agent may call them for their order')}</span>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={whatsappOrders} onChange={(e) => onChange({ whatsappOrders: e.target.checked })} />
        <span>{t('WhatsApp orders — read their WhatsApp messages as orders')}</span>
      </label>
      <Field label={t('Call at (optional)')} hint={t('The time they like to be called about their order')}>
        {(props) => <input {...props} type="time" value={callTime} onChange={(e) => onChange({ callTime: e.target.value })} />}
      </Field>
    </fieldset>
  );
}

/** Where the customer is: the place shown under their name, the address orders go to. */
export function PlaceFields({
  place,
  address,
  onChange,
}: {
  place: string;
  address: string;
  onChange: (patch: { place?: string; address?: string }) => void;
}) {
  const t = useT();
  return (
    <>
      <Field label={t('Village / town (optional)')}>
        {(props) => <input {...props} maxLength={120} value={place} onChange={(e) => onChange({ place: e.target.value })} />}
      </Field>
      <Field label={t('Delivery address (optional)')} hint={t('Orders are delivered here unless the order says otherwise')} wide>
        {(props) => <input {...props} maxLength={300} value={address} onChange={(e) => onChange({ address: e.target.value })} />}
      </Field>
    </>
  );
}

/** Their statements and WhatsApp messages go out in this language; tax invoices stay in English. */
export function LanguageField({ value, onChange }: { value: Lang; onChange: (language: Lang) => void }) {
  const t = useT();
  return (
    <Field label={t('Language for statements and messages')} hint={t('Tax invoices are always in English')}>
      {(props) => (
        <select {...props} value={value} onChange={(e) => onChange(e.target.value as Lang)}>
          {LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.code === 'en' ? l.name : `${l.name} (${l.english})`}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}


export function checkEmail(email: string): Parsed<string | undefined> {
  const value = optionalText(email);
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { ok: false, error: 'That email address looks incomplete.' };
  return { ok: true, value };
}

/**
 * Their phone: needed for a new customer (the driver calls it, WhatsApp
 * orders and AI calls go to it). Whatever is typed is kept as typed — a
 * landline with its STD code too — as long as it has 10 digits or more.
 */
export function checkPhone(phone: string, required: boolean): Parsed<string | undefined> {
  const value = optionalText(phone);
  if (!value) return required ? { ok: false, error: 'Enter the customer’s phone number.' } : { ok: true, value: undefined };
  if (value.replace(/\D/g, '').length < 10) return { ok: false, error: 'That phone number looks incomplete — give all 10 digits.' };
  return { ok: true, value };
}

export function checkName(name: string): Parsed<string> {
  const value = name.trim();
  return value.length >= 2 ? { ok: true, value } : { ok: false, error: 'Enter the customer’s name (at least 2 characters).' };
}

export function NewCustomerDialog({
  initialName = '',
  onClose,
  onCreated,
}: {
  /** What was typed in a customer search before "Create new customer". */
  initialName?: string;
  onClose: () => void;
  onCreated: (c: CustomerRecord) => void;
}) {
  const t = useT();
  const currency = useCurrency();
  const queries = useQueryClient();
  const [form, setForm] = useState({
    name: initialName,
    person: '',
    phone: '',
    location: '',
    landmark: '',
    photo: null as File | null,
    email: '',
    notes: '',
    creditLimit: '0',
    terms: '0',
    language: 'en' as Lang,
    place: '',
    address: '',
    routeId: '',
    aiCalls: true,
    whatsappOrders: true,
    callTime: '',
    charge: false,
    rate: '18',
    grace: '0',
    opening: '',
  });
  const canPostOpening = useCanPostOpening();
  const [problem, setProblem] = useState<string | null>(null);
  const [addingRoute, setAddingRoute] = useState<string | null>(null);
  // Added, but a later step didn't go: the next tap does only what's left — never a second customer.
  const [added, setAdded] = useState<CustomerRecord | null>(null);
  const [openingDone, setOpeningDone] = useState(false);
  const create = useAction(
    async ({ body, opening }: { body: CreateCustomerBody; opening?: number }) => {
      const customer = added ?? (await apiSend<CustomerRecord>('POST', 'customers', body));
      setAdded(customer);
      if (opening !== undefined && !openingDone) {
        try {
          await postOpeningBalance('customer', customer.id, { amount: opening });
          setOpeningDone(true);
        } catch (e) {
          throw new Error(
            t('{name} is added, but the opening balance didn’t go: {reason} Try again, or clear it.', {
              name: customer.name,
              reason: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      }
      if (!form.photo) return customer;
      try {
        return await uploadShopPhoto(customer.id, form.photo);
      } catch (e) {
        throw new Error(
          t('{name} is added, but the shop photo didn’t go: {reason} Try again, or remove the photo.', {
            name: customer.name,
            reason: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    },
    CUSTOMER_EFFECTS,
    onCreated,
  );
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const close = () => {
    if (added) {
      for (const key of CUSTOMER_EFFECTS) void queries.invalidateQueries({ queryKey: key });
      onCreated(added);
    } else onClose();
  };

  const submit = () => {
    const name = checkName(form.name);
    const phone = checkPhone(form.phone, true);
    const email = checkEmail(form.email);
    const location = parseLocation(form.location);
    const limit = parseMoney(form.creditLimit, 'the credit limit');
    const terms = parseWholeNumber(form.terms, 'payment terms', 0, 180);
    const rate = form.charge ? parseDecimal(form.rate, 'the finance charge rate', { decimals: 2, positive: true, max: 60 }) : ({ ok: true, value: 0 } as const);
    const grace = form.charge ? parseWholeNumber(form.grace, 'the grace period', 0, 90) : ({ ok: true, value: 0 } as const);
    const opening = canPostOpening ? parseOpening(form.opening) : ({ ok: true, value: undefined } as const);
    const error = firstError([name, phone, email, location, limit, terms, rate, grace, opening]);
    if (error) return setProblem(error);
    setProblem(null);
    const at = (location as { value: { latitude: number; longitude: number } | null }).value;
    create.mutate({ opening: (opening as { value: number | undefined }).value, body: {
      ...(form.charge && {
        financeChargeEnabled: true,
        financeChargeRateAnnual: (rate as { value: number }).value,
        financeChargeGraceDays: (grace as { value: number }).value,
      }),
      name: (name as { value: string }).value,
      contact: {
        person: optionalText(form.person),
        phone: (phone as { value: string | undefined }).value,
        email: (email as { value: string | undefined }).value,
        notes: optionalText(form.notes),
      },
      creditLimit: (limit as { value: number }).value,
      paymentTermsDays: (terms as { value: number }).value,
      preferredLanguage: form.language,
      place: optionalText(form.place) ?? null,
      address: optionalText(form.address) ?? null,
      routeId: form.routeId || null,
      doNotCall: !form.aiCalls,
      whatsappOrders: form.whatsappOrders,
      callTime: form.callTime || null,
      landmark: optionalText(form.landmark) ?? null,
      ...(at && { latitude: at.latitude, longitude: at.longitude }),
    } });
  };

  return (
    <>
      <FormDialog
      title={t('New customer')}
      submitLabel={added ? t('Try again') : t('Add customer')}
      pending={create.isPending}
      error={problem ?? create.error}
      onClose={close}
      onSubmit={submit}
    >
      <Field label={t('Name')} wide>
        {(props) => <input {...props} value={form.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <WhoFields person={form.person} phone={form.phone} onChange={set} />
      <RouteField routeId={form.routeId} onChange={(routeId) => set({ routeId })} onAddRoute={setAddingRoute} />
      <ShopFields location={form.location} landmark={form.landmark} photo={form.photo} onChange={set} />
      <PlaceFields place={form.place} address={form.address} onChange={set} />
      <OrderContactFields aiCalls={form.aiCalls} whatsappOrders={form.whatsappOrders} callTime={form.callTime} onChange={set} />
      <EmailNotesFields email={form.email} notes={form.notes} onChange={set} />
      <Field label={`Credit limit (${currency})`} hint={t('0 means cash only — no confirmed orders on credit')}>
        {(props) => (
          <input {...props} inputMode="decimal" value={form.creditLimit} onChange={(e) => set({ creditLimit: e.target.value })} />
        )}
      </Field>
      <Field label={t('Payment terms (days)')} hint={t('0 = pays on delivery; up to 180')}>
        {(props) => <input {...props} inputMode="numeric" value={form.terms} onChange={(e) => set({ terms: e.target.value })} />}
      </Field>
      <FinanceCostFields on={form.charge} rate={form.rate} grace={form.grace} onChange={set} />
      {canPostOpening && <OpeningBalanceField party="customer" value={form.opening} onChange={(opening) => set({ opening })} />}
      <LanguageField value={form.language} onChange={(language) => set({ language })} />
      </FormDialog>
      {addingRoute !== null && (
        <QuickAddRoute
          initialName={addingRoute}
          onClose={() => setAddingRoute(null)}
          onAdded={(route) => {
            set({ routeId: route.id });
            setAddingRoute(null);
          }}
        />
      )}
    </>
  );
}
