'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type {
  CreateCustomerBody,
  CustomerCard,
  CustomerProfile,
  CustomerRecord,
  CustomersFilter,
  CustomerTermsVersion,
  UpdateCreditTermsBody,
  UpdateCustomerBody,
} from '@morbeez/shared-types';
import { ErrorState, SkeletonLines } from '@/components/ui/Panel';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { FilterTabs } from '@/components/ui/ListControls';
import { DetailPanel, KeyValues } from '@/components/ui/DetailPanel';
import { ActionBar, Field, FormDialog } from '@/components/ui/Form';
import { AgingBar } from '@/components/finance/AgingBar';
import { CustomerPaymentDialog } from '@/components/forms/PaymentDialogs';
import { apiSend } from '@/lib/api/client';
import { KEYS, useAction } from '@/lib/hooks/use-action';
import { useCustomerCredit, useReceivables } from '@/lib/hooks/use-modules';
import { useCurrency, useTenantProfile } from '@/lib/hooks/use-lookups';
import { hasPermission, useSession } from '@/lib/hooks/use-tenant';
import { clock, formatDate, formatDateTime, formatMoney, formatQuantity } from '@/lib/format';
import {
  firstError,
  optionalText,
  parseDecimal,
  parseLocation,
  parseMoney,
  parseOptionalMoney,
  parseWholeNumber,
  type Parsed,
} from '@/lib/parse';
import { LANGS, useT, type Lang, type Translate } from '@/lib/i18n';
import { useOpenOnNew } from '@/lib/hooks/use-open-on-new';
import { SearchSelect } from '@/components/forms/SearchSelect';
import { QuickAddRoute } from '@/components/forms/QuickAdd';
import { formatOrderNumber, useRoutes } from '@/lib/hooks/use-delivery-orders';
import { useCustomerProfile, useCustomersBoard, useCustomerStatement, useCustomerTermsHistory } from '@/lib/hooks/use-parties';
import { CreateBar, DayTabs, SearchFilter, type CardTone } from '@/components/redesign/ListCards';
import { ContactActions, PartyCard, ProfileHead, StatTiles } from '@/components/redesign/Party';
import { DeliveryQrDialog } from '@/components/customers/DeliveryQr';
import { LocationField, mapsLink, ShopPhoto, ShopPhotoField, uploadShopPhoto } from '@/components/customers/Onboarding';
import {
  OpeningBalanceDialog,
  OpeningBalanceField,
  OpeningBalanceLine,
  parseOpening,
  postOpeningBalance,
  useCanPostOpening,
} from '@/components/finance/OpeningBalance';

// A customer's details and terms show in orders, finance and the dashboard too.
const CUSTOMER_EFFECTS = [KEYS.customers, KEYS.lookupCustomers, KEYS.finance, KEYS.dashboard];

function termsLabel(days: number, t: Translate, billToBill = false) {
  if (billToBill) return t('Bill-to-Bill (at most {n} days)', { n: days });
  return days === 0 ? t('On delivery') : t('{n} days', { n: days });
}

// ---- Forms ----

/** Who to ask for at the shop, and their phone. */
function WhoFields({ person, phone, onChange }: { person: string; phone: string; onChange: (patch: { person?: string; phone?: string }) => void }) {
  return (
    <>
      <Field label="Contact person (optional)" hint="Who to ask for at the shop">
        {(props) => <input {...props} maxLength={120} value={person} onChange={(e) => onChange({ person: e.target.value })} />}
      </Field>
      <Field label="Phone (optional)">
        {(props) => <input {...props} type="tel" maxLength={20} value={phone} onChange={(e) => onChange({ phone: e.target.value })} />}
      </Field>
    </>
  );
}

/** Finance cost on overdue bills, on or off from the start (the client, 20 Nov 2026) — on only with a rate. */
function FinanceCostFields({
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
function ShopFields({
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

function EmailNotesFields({ email, notes, onChange }: { email: string; notes: string; onChange: (patch: { email?: string; notes?: string }) => void }) {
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
function RouteField({ routeId, onChange, onAddRoute }: { routeId: string; onChange: (routeId: string) => void; onAddRoute: (typed: string) => void }) {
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
function OrderContactFields({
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
function PlaceFields({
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
function LanguageField({ value, onChange }: { value: Lang; onChange: (language: Lang) => void }) {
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

function languageName(code: string): string {
  const found = LANGS.find((l) => l.code === code);
  return found ? (found.code === 'en' ? found.name : `${found.name} (${found.english})`) : code;
}

function checkEmail(email: string): Parsed<string | undefined> {
  const value = optionalText(email);
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { ok: false, error: 'That email address looks incomplete.' };
  return { ok: true, value };
}

function checkName(name: string): Parsed<string> {
  const value = name.trim();
  return value.length >= 2 ? { ok: true, value } : { ok: false, error: 'Enter the customer’s name (at least 2 characters).' };
}

function NewCustomerDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (c: CustomerRecord) => void }) {
  const t = useT();
  const currency = useCurrency();
  const queries = useQueryClient();
  const [form, setForm] = useState({
    name: '',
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
    const email = checkEmail(form.email);
    const location = parseLocation(form.location);
    const limit = parseMoney(form.creditLimit, 'the credit limit');
    const terms = parseWholeNumber(form.terms, 'payment terms', 0, 180);
    const rate = form.charge ? parseDecimal(form.rate, 'the finance charge rate', { decimals: 2, positive: true, max: 60 }) : ({ ok: true, value: 0 } as const);
    const grace = form.charge ? parseWholeNumber(form.grace, 'the grace period', 0, 90) : ({ ok: true, value: 0 } as const);
    const opening = canPostOpening ? parseOpening(form.opening) : ({ ok: true, value: undefined } as const);
    const error = firstError([name, email, location, limit, terms, rate, grace, opening]);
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
        phone: optionalText(form.phone),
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

/** How they give their order, as the profile shows it: "AI call · WhatsApp · call at 07:30 AM". */
/** "Earns the crate incentive · missing ₹150.00, damaged replacement cost". */
function crateRuleText(c: CustomerRecord, t: (s: string, v?: Record<string, string>) => string, currency: string): string {
  const at = (v: string | null | undefined) => (v ? formatMoney(v, currency) : t('replacement cost'));
  return [
    c.crateIncentive === false ? t('No crate incentive') : t('Earns the crate incentive'),
    t('missing {missing}, damaged {damaged}', { missing: at(c.crateMissingRecovery), damaged: at(c.crateDamageRecovery) }),
  ].join(' · ');
}

function orderContactText(c: CustomerRecord, t: (s: string, v?: Record<string, string>) => string): string {
  const ways = [...(c.doNotCall ? [] : [t('AI call')]), ...(c.whatsappOrders === false ? [] : [t('WhatsApp')])];
  const at = clock(c.callTime ?? null);
  return [ways.length ? ways.join(' · ') : t('No AI call or WhatsApp orders'), ...(at ? [t('call at {time}', { time: at })] : [])].join(' · ');
}

/** The pin as the location field shows it. */
function locationText(pin: { latitude: string; longitude: string } | null): string {
  return pin ? `${Number(pin.latitude)}, ${Number(pin.longitude)}` : '';
}

/**
 * The customer's crate rules for the driver (driver incentives V2, the
 * client's crate table): whether their returns earn the crate incentive, and
 * what a crate of theirs missing or damaged in the driver's care recovers
 * from the driver (blank: the crate's replacement cost).
 */
function CrateRuleFields({
  crateIncentive,
  crateMissing,
  crateDamage,
  onChange,
}: {
  crateIncentive: boolean;
  crateMissing: string;
  crateDamage: string;
  onChange: (patch: { crateIncentive?: boolean; crateMissing?: string; crateDamage?: string }) => void;
}) {
  const t = useT();
  return (
    <fieldset className="form-wide order-contact">
      <legend>{t('Crates')}</legend>
      <label className="check-row">
        <input type="checkbox" checked={crateIncentive} onChange={(e) => onChange({ crateIncentive: e.target.checked })} />
        <span>{t('Crate incentive — the driver earns it on crates brought back from them')}</span>
      </label>
      <Field label={t('Missing crate: recover from the driver (₹ per crate)')} hint={t('Blank: the crate’s replacement cost')}>
        {(props) => <input {...props} inputMode="decimal" value={crateMissing} onChange={(e) => onChange({ crateMissing: e.target.value })} />}
      </Field>
      <Field label={t('Crate damaged by the driver: recover (₹ per crate)')} hint={t('Blank: the crate’s replacement cost')}>
        {(props) => <input {...props} inputMode="decimal" value={crateDamage} onChange={(e) => onChange({ crateDamage: e.target.value })} />}
      </Field>
    </fieldset>
  );
}

function EditCustomerDialog({
  customer,
  pin,
  onClose,
}: {
  customer: CustomerRecord;
  pin: { latitude: string; longitude: string } | null;
  onClose: () => void;
}) {
  const t = useT();
  const queries = useQueryClient();
  const [form, setForm] = useState({
    name: customer.name,
    person: customer.contact.person ?? '',
    phone: customer.contact.phone ?? '',
    location: locationText(pin),
    landmark: customer.landmark ?? '',
    photo: null as File | null,
    email: customer.contact.email ?? '',
    notes: customer.contact.notes ?? '',
    language: (customer.preferredLanguage ?? 'en') as Lang,
    place: customer.place ?? '',
    address: customer.address ?? '',
    routeId: customer.routeId ?? '',
    aiCalls: !(customer.doNotCall ?? false),
    whatsappOrders: customer.whatsappOrders ?? true,
    callTime: customer.callTime ?? '',
    crateIncentive: customer.crateIncentive ?? true,
    crateMissing: customer.crateMissingRecovery ? String(Number(customer.crateMissingRecovery)) : '',
    crateDamage: customer.crateDamageRecovery ? String(Number(customer.crateDamageRecovery)) : '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [addingRoute, setAddingRoute] = useState<string | null>(null);
  // Saved, but the photo didn't go: the next tap sends only the photo (saving again would be a stale version).
  const [saved, setSaved] = useState<CustomerRecord | null>(null);
  const update = useAction(
    async (body: UpdateCustomerBody) => {
      const after = saved ?? (await apiSend<CustomerRecord>('PATCH', `customers/${customer.id}`, body));
      setSaved(after);
      if (!form.photo) return after;
      try {
        return await uploadShopPhoto(customer.id, form.photo);
      } catch (e) {
        throw new Error(t('Saved, but the shop photo didn’t go: {reason} Try again, or remove the photo.', { reason: e instanceof Error ? e.message : String(e) }));
      }
    },
    CUSTOMER_EFFECTS,
    onClose,
  );
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const close = () => {
    if (saved) for (const key of CUSTOMER_EFFECTS) void queries.invalidateQueries({ queryKey: key });
    onClose();
  };

  const submit = () => {
    const name = checkName(form.name);
    const email = checkEmail(form.email);
    const location = parseLocation(form.location);
    const missing = parseOptionalMoney(form.crateMissing, t('the missing-crate recovery'));
    const damage = parseOptionalMoney(form.crateDamage, t('the damaged-crate recovery'));
    const error = firstError([name, email, location, missing, damage]);
    if (error) return setProblem(error);
    setProblem(null);
    const at = (location as { value: { latitude: number; longitude: number } | null }).value;
    // The pin only when it changed: moved, or emptied to take it away.
    const moved = (at ? `${at.latitude}, ${at.longitude}` : '') !== locationText(pin);
    update.mutate({
      version: customer.version,
      name: (name as { value: string }).value,
      contact: {
        person: optionalText(form.person),
        phone: optionalText(form.phone),
        email: (email as { value: string | undefined }).value,
        notes: optionalText(form.notes),
      },
      preferredLanguage: form.language,
      place: optionalText(form.place) ?? null,
      address: optionalText(form.address) ?? null,
      routeId: form.routeId || null,
      doNotCall: !form.aiCalls,
      whatsappOrders: form.whatsappOrders,
      callTime: form.callTime || null,
      crateIncentive: form.crateIncentive,
      crateMissingRecovery: (missing as { value: number | undefined }).value || null,
      crateDamageRecovery: (damage as { value: number | undefined }).value || null,
      landmark: optionalText(form.landmark) ?? null,
      ...(moved && (at ? { latitude: at.latitude, longitude: at.longitude } : { latitude: null, longitude: null })),
    });
  };

  return (
    <>
      <FormDialog
      title={t('Edit {name}', { name: customer.name })}
      submitLabel={saved ? t('Send the photo again') : t('Save')}
      pending={update.isPending}
      error={problem ?? update.error}
      onClose={close}
      onSubmit={submit}
    >
      <Field label={t('Name')} wide>
        {(props) => <input {...props} value={form.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <WhoFields person={form.person} phone={form.phone} onChange={set} />
      <RouteField routeId={form.routeId} onChange={(routeId) => set({ routeId })} onAddRoute={setAddingRoute} />
      <ShopFields customer={customer} location={form.location} landmark={form.landmark} photo={form.photo} onChange={set} />
      <PlaceFields place={form.place} address={form.address} onChange={set} />
      <OrderContactFields aiCalls={form.aiCalls} whatsappOrders={form.whatsappOrders} callTime={form.callTime} onChange={set} />
      <CrateRuleFields crateIncentive={form.crateIncentive} crateMissing={form.crateMissing} crateDamage={form.crateDamage} onChange={set} />
      <EmailNotesFields email={form.email} notes={form.notes} onChange={set} />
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

function CreditTermsDialog({ customer, onClose }: { customer: CustomerRecord; onClose: () => void }) {
  const t = useT();
  const currency = useCurrency();
  const [form, setForm] = useState({
    limit: customer.creditLimit,
    terms: String(customer.paymentTermsDays),
    rate: customer.financeChargeRateAnnual,
    grace: String(customer.financeChargeGraceDays),
    charge: customer.financeChargeEnabled,
    billToBill: customer.billToBill,
    hold: customer.creditHold,
    reason: customer.creditHoldReason ?? '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const save = useAction(
    (body: UpdateCreditTermsBody) => apiSend<CustomerRecord>('POST', `customers/${customer.id}/credit-terms`, body),
    CUSTOMER_EFFECTS,
    onClose,
  );
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });

  const submit = () => {
    const limit = parseMoney(form.limit, 'the credit limit');
    const terms = parseWholeNumber(form.terms, form.billToBill ? 'the longest a bill may wait' : 'payment terms', form.billToBill ? 1 : 0, 180);
    const rate = parseDecimal(form.rate, 'the finance charge rate', { decimals: 2, max: 60 });
    const grace = parseWholeNumber(form.grace, 'the grace period', 0, 90);
    const reason: Parsed<string | undefined> =
      form.hold && form.reason.trim().length < 3
        ? { ok: false, error: 'Say why the customer is on hold (at least 3 characters).' }
        : { ok: true, value: form.hold ? form.reason.trim() : undefined };
    const error = firstError([limit, terms, rate, grace, reason]);
    if (error) return setProblem(error);
    if (form.charge && !((rate as { value: number }).value > 0)) return setProblem(t('Set an annual rate to switch the finance charge on.'));
    setProblem(null);
    save.mutate({
      version: customer.version,
      creditLimit: (limit as { value: number }).value,
      paymentTermsDays: (terms as { value: number }).value,
      financeChargeRateAnnual: (rate as { value: number }).value,
      financeChargeGraceDays: (grace as { value: number }).value,
      creditHold: form.hold,
      creditHoldReason: (reason as { value: string | undefined }).value,
      financeChargeEnabled: form.charge,
      billToBill: form.billToBill,
    });
  };

  return (
    <FormDialog
      title={`Credit terms — ${customer.name}`}
      description={
        <p>{t('New terms apply going forward: invoices already issued keep the due date they were issued with.')}</p>
      }
      submitLabel={t('Save terms')}
      pending={save.isPending}
      error={problem ?? save.error}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={`Credit limit (${currency})`}>
        {(props) => <input {...props} inputMode="decimal" value={form.limit} onChange={(e) => set({ limit: e.target.value })} />}
      </Field>
      <div className="field field-check form-wide">
        <input id="bill-to-bill" type="checkbox" checked={form.billToBill} onChange={(e) => set({ billToBill: e.target.checked })} />
        <label htmlFor="bill-to-bill">{t('Bill-to-Bill — each bill falls due when the next one is issued')}</label>
      </div>
      <Field
        label={form.billToBill ? t('Longest a bill may wait (days)') : t('Payment terms (days)')}
        hint={form.billToBill ? t('Due at the next bill, or after this many days if that comes first') : t('0 = pays on delivery')}
      >
        {(props) => <input {...props} inputMode="numeric" value={form.terms} onChange={(e) => set({ terms: e.target.value })} />}
      </Field>
      <div className="field field-check form-wide">
        <input id="finance-charge-on" type="checkbox" checked={form.charge} onChange={(e) => set({ charge: e.target.checked })} />
        <label htmlFor="finance-charge-on">{t('Finance charge on — charge interest on overdue invoices')}</label>
      </div>
      <Field label={t('Finance charge (% a year)')} hint={t("On what's overdue, per day: amount × rate × days ÷ 365. 0 for none, up to 60")}>
        {(props) => <input {...props} inputMode="decimal" value={form.rate} onChange={(e) => set({ rate: e.target.value })} />}
      </Field>
      <Field label={t('Grace before charging (days)')} hint={t('Days past due before the charge starts')}>
        {(props) => <input {...props} inputMode="numeric" value={form.grace} onChange={(e) => set({ grace: e.target.value })} />}
      </Field>
      <div className="field field-check form-wide">
        <input
          id="credit-hold"
          type="checkbox"
          checked={form.hold}
          onChange={(e) => set({ hold: e.target.checked })}
        />
        <label htmlFor="credit-hold">{t('On credit hold — no new orders confirm until lifted')}</label>
      </div>
      {form.hold && (
        <Field label={t('Reason for the hold')} wide>
          {(props) => <input {...props} maxLength={500} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />}
        </Field>
      )}
    </FormDialog>
  );
}

// ---- Profile ----

type Tab = 'overview' | 'orders' | 'payments' | 'credit' | 'profit';
const TABS: { value: Tab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'orders', label: 'Orders' },
  { value: 'payments', label: 'Payments' },
  { value: 'credit', label: 'Credit' },
  { value: 'profit', label: 'Profit' },
];

/** The status pill on a customer's card and profile. */
function customerStatus(c: Pick<CustomerCard, 'status' | 'creditHold' | 'overdue' | 'creditRisk'>): { label: string; tone: CardTone } {
  if (c.status === 'archived') return { label: 'Archived', tone: 'muted' };
  if (c.creditHold) return { label: 'On hold', tone: 'bad' };
  if (Number(c.overdue ?? 0) > 0) return { label: 'Overdue', tone: 'bad' };
  if (c.creditRisk) return { label: 'Credit risk', tone: 'pending' };
  return { label: 'Active', tone: 'done' };
}

/** "▲ 12%" against the 30 days before; nothing when there's nothing to compare with. */
function change(last: string, previous: string): string | null {
  const p = Number(previous);
  if (p <= 0) return null;
  const pct = Math.round(((Number(last) - p) / p) * 100);
  return `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}%`;
}

function NoAccess({ what }: { what: string }) {
  const t = useT();
  return <p className="muted">{t("Your role doesn't include {what}.", { what: t(what) })}</p>;
}

/**
 * Customer Profile (client design V1.1, screen 11): who they are and
 * where, how they buy and pay, and everything the owner does with them —
 * call, WhatsApp, navigate, edit, a new order, a payment, credit terms.
 */
function CustomerProfilePanel({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const currency = useCurrency();
  const timeZone = useTenantProfile().data?.timezone ?? 'Asia/Kolkata';
  const { data: session } = useSession();
  const canSeeFinance = hasPermission(session, 'finance:read');
  const canWrite = hasPermission(session, 'customers:write');
  const canSetCredit = hasPermission(session, 'customers:credit');
  const canCollect = hasPermission(session, 'finance:collect');
  const canOrder = hasPermission(session, 'orders:write');
  const profile = useCustomerProfile(id);
  const [tab, setTab] = useState<Tab>('overview');
  const [open, setOpen] = useState<'edit' | 'credit' | 'archive' | 'payment' | 'qr' | 'opening' | null>(null);
  const canPostOpening = useCanPostOpening();
  const close = () => setOpen(null);
  const customer = profile.data?.customer;
  const archived = customer?.status === 'archived';
  const toggle = useAction(
    () => apiSend<CustomerRecord>('POST', `customers/${id}/${archived ? 'restore' : 'archive'}`),
    [...CUSTOMER_EFFECTS, ['customers', 'profile', id]],
    close,
  );

  if (profile.isPending || profile.error) {
    return (
      <DetailPanel title={t('Customer')} onClose={onClose}>
        {profile.isPending ? <SkeletonLines lines={6} /> : <ErrorState error={profile.error} onRetry={() => profile.refetch()} />}
      </DetailPanel>
    );
  }
  const { money, orders, routeName, pin } = profile.data;
  const c = profile.data.customer;
  const status = customerStatus({ status: c.status, creditHold: c.creditHold, overdue: money?.overdue ?? null, creditRisk: money?.creditRisk ?? null });
  const sub = [c.place ?? routeName, t('Since {year}', { year: new Date(c.createdAt).getFullYear() })].filter(Boolean).join(' · ');

  return (
    <DetailPanel title={c.name} onClose={onClose}>
      <ProfileHead name={c.name} sub={sub} rating={money?.score} status={status.label} tone={status.tone} />
      {c.creditHold && (
        <p className="action-note" data-tone="bad">
          <strong>{t('On credit hold')}</strong>
          {c.creditHoldReason ? ` — ${c.creditHoldReason}` : ''}. {t("Orders for this customer won't confirm until the hold is lifted.")}
        </p>
      )}
      <div className="trip-tabs">
        <FilterTabs label="Customer details" options={TABS} value={tab} onChange={(v) => setTab(v as Tab)} />
      </div>

      {tab === 'overview' && (
        <>
          <StatTiles
            items={[
              ...(money
                ? [
                    {
                      label: 'Total Sales',
                      value: (
                        <>
                          {formatMoney(money.totalSales, currency)}
                          {change(money.salesLast30Days, money.salesPrevious30Days) && (
                            <small className="stat-tile-note"> {change(money.salesLast30Days, money.salesPrevious30Days)}</small>
                          )}
                        </>
                      ),
                    },
                    { label: 'Outstanding', value: formatMoney(money.outstanding, currency), tone: Number(money.overdue) > 0 ? ('bad' as const) : undefined },
                  ]
                : []),
              { label: 'Credit Limit', value: formatMoney(c.creditLimit, currency) },
              { label: 'Payment Terms', value: termsLabel(c.paymentTermsDays, t, c.billToBill) },
              ...(money
                ? [
                    { label: 'Customer Score', value: money.score === null ? '—' : `★ ${money.score.toFixed(1)} / 5` },
                    { label: 'Avg. Payment Days', value: money.avgPaymentDays === null ? '—' : t('{n} days', { n: money.avgPaymentDays }) },
                  ]
                : []),
            ]}
          />
          <ContactActions phone={c.contact.phone} pin={pin} address={c.address ?? c.place} />
          <ShopPhoto customer={c} canEdit={canWrite && !archived} />
          <KeyValues
            items={[
              ['Contact person', c.contact.person ?? '—'],
              ['Phone', c.contact.phone ?? '—'],
              [
                'Location',
                pin ? (
                  <a href={mapsLink(pin.latitude, pin.longitude)} target="_blank" rel="noopener noreferrer">
                    {Number(pin.latitude)}, {Number(pin.longitude)}
                  </a>
                ) : (
                  '—'
                ),
              ],
              ['Landmark', c.landmark ?? '—'],
              ['Address', c.address ?? '—'],
              ['Route', routeName ?? '—'],
              ['Email', c.contact.email ?? '—'],
              ['Language', languageName(c.preferredLanguage)],
              ['Taking their order', orderContactText(c, t)],
              ['Crates', crateRuleText(c, t, currency)],
              ...(money ?([['On-time payments', money.onTimePct === null ? '—' : `${money.onTimePct}%`]] as [string, string][]) : []),
              ...(money ? ([['Opening balance', <OpeningBalanceLine key="ob" opening={money.openingBalance} currency={currency} />]] as [string, React.ReactNode][]) : []),
            ]}
          />
          {c.contact.notes && <p className="muted">{c.contact.notes}</p>}
          <ActionBar>
            {canOrder && !archived && (
              <Link className="button button-primary" href={`/orders?new=1&customer=${c.id}`}>
                {t('New Order')}
              </Link>
            )}
            {canWrite && !archived && (
              <button type="button" className="button" onClick={() => setOpen('edit')}>
                {t('Edit details')}
              </button>
            )}
            {canCollect && !archived && (
              <button type="button" className="button" onClick={() => setOpen('payment')}>
                {t('Record payment')}
              </button>
            )}
            {canSetCredit && !archived && (
              <button type="button" className="button" onClick={() => setOpen('credit')}>
                {t('Credit terms')}
              </button>
            )}
            {canPostOpening && money && !money.openingBalance && !archived && !c.isWalkIn && (
              <button type="button" className="button" onClick={() => setOpen('opening')}>
                {t('Opening balance')}
              </button>
            )}
            {!archived && !c.isWalkIn && (
              <button type="button" className="button" onClick={() => setOpen('qr')}>
                {t('Delivery QR')}
              </button>
            )}
            {canWrite && (
              <button type="button" className={archived ? 'button' : 'button button-danger'} onClick={() => setOpen('archive')}>
                {archived ? t('Restore') : t('Archive')}
              </button>
            )}
          </ActionBar>
        </>
      )}

      {tab === 'orders' &&
        (orders ? (
          <>
            <StatTiles
              items={[
                { label: 'Orders', value: String(orders.count) },
                { label: 'Avg. Order Value', value: orders.avgOrderValue ? formatMoney(orders.avgOrderValue, currency) : '—' },
                { label: 'Last order', value: orders.lastOrderAt ? formatDateTime(orders.lastOrderAt, timeZone) : '—' },
              ]}
            />
            <h3 className="detail-subhead">{t('Recent Orders')}</h3>
            {orders.recent.length === 0 ? (
              <p className="muted">{t('No orders yet.')}</p>
            ) : (
              <ul className="plain-list party-rows">
                {orders.recent.map((o) => (
                  <li key={o.id}>
                    <span>
                      <strong>{formatOrderNumber(o.number)}</strong> <span className="muted">· {formatDate(o.day)}</span>
                    </span>
                    <span className="num">{formatMoney(o.total, currency)}</span>
                    <StatusBadge status={o.status} />
                  </li>
                ))}
              </ul>
            )}
            {canOrder && !archived && (
              <ActionBar>
                <Link className="button button-primary" href={`/orders?new=1&customer=${c.id}`}>
                  {t('New Order')}
                </Link>
              </ActionBar>
            )}
          </>
        ) : (
          <NoAccess what="orders" />
        ))}

      {tab === 'payments' && (canSeeFinance ? <PaymentsTab customer={c} canCollect={canCollect && !archived} onRecord={() => setOpen('payment')} /> : <NoAccess what="finance" />)}

      {tab === 'credit' && <CreditTab customer={c} money={money} canSetCredit={canSetCredit && !archived} onChange={() => setOpen('credit')} />}

      {tab === 'profit' &&
        (money ? (
          <>
            <StatTiles
              items={[
                { label: 'Sales (before GST)', value: formatMoney(money.revenue, currency) },
                { label: 'Cost of goods', value: formatMoney(money.costOfGoods, currency) },
                { label: 'Gross margin', value: formatMoney(money.grossMargin, currency), tone: Number(money.grossMargin) < 0 ? 'bad' : undefined },
                { label: 'Margin', value: money.grossMarginPct === null ? '—' : `${money.grossMarginPct}%` },
              ]}
            />
            <h3 className="detail-subhead">{t('What they buy')}</h3>
            {money.topProducts.length === 0 ? (
              <p className="muted">{t('Nothing invoiced yet.')}</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('Product')}</th>
                      <th className="align-right">{t('Quantity')}</th>
                      <th className="align-right">{t('Sales')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.topProducts.map((p) => (
                      <tr key={p.name}>
                        <td>{p.name}</td>
                        <td className="num">{formatQuantity(p.quantity, p.uom)}</td>
                        <td className="num">{formatMoney(p.revenue, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="footnote">{t('All time. Cost of goods is the cost of the stock delivered to them, recorded at delivery.')}</p>
          </>
        ) : (
          <NoAccess what="finance" />
        ))}

      {open === 'edit' && <EditCustomerDialog customer={c} pin={pin} onClose={close} />}
      {open === 'credit' && <CreditTermsDialog customer={c} onClose={close} />}
      {open === 'payment' && <CustomerPaymentDialog customerId={c.id} customerName={c.name} currency={currency} onClose={close} />}
      {open === 'qr' && <DeliveryQrDialog customer={c} canWrite={canWrite} invalidates={[...CUSTOMER_EFFECTS, ['customers', 'profile', id]]} onClose={close} />}
      {open === 'opening' && <OpeningBalanceDialog party="customer" id={c.id} name={c.name} onClose={close} />}
      {open === 'archive' && (
        <FormDialog
          title={archived ? t('Restore {name}?', { name: c.name }) : t('Archive {name}?', { name: c.name })}
          description={
            <p>
              {archived
                ? t('They can be chosen for new orders again.')
                : t('They stop appearing when placing new orders. Their history and anything they owe stay as they are.')}
            </p>
          }
          submitLabel={archived ? 'Restore' : 'Archive'}
          tone={archived ? undefined : 'danger'}
          pending={toggle.isPending}
          error={toggle.error}
          onClose={close}
          onSubmit={() => toggle.mutate(undefined)}
        />
      )}
    </DetailPanel>
  );
}

/** Their invoices and payments for the last 90 days, with the running balance. */
function PaymentsTab({ customer, canCollect, onRecord }: { customer: CustomerRecord; canCollect: boolean; onRecord: () => void }) {
  const t = useT();
  const currency = useCurrency();
  const timeZone = useTenantProfile().data?.timezone ?? 'Asia/Kolkata';
  const statement = useCustomerStatement(customer.id, 90, true);
  if (statement.isPending) return <SkeletonLines lines={4} />;
  if (statement.error) return <ErrorState error={statement.error} onRetry={() => statement.refetch()} />;
  const s = statement.data;
  return (
    <>
      <KeyValues
        items={[
          ['Owed 90 days ago', formatMoney(s.openingBalance, currency)],
          ['Owed now', formatMoney(s.closingBalance, currency)],
        ]}
      />
      <h3 className="detail-subhead">{t('Invoices and payments, last 90 days')}</h3>
      {s.lines.length === 0 ? (
        <p className="muted">{t('Nothing in the last 90 days.')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('When')}</th>
                <th>{t('What')}</th>
                <th className="align-right">{t('Invoiced')}</th>
                <th className="align-right">{t('Paid')}</th>
                <th className="align-right">{t('Balance')}</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l, i) => (
                <tr key={`${l.reference}-${i}`}>
                  <td>{formatDateTime(l.at, timeZone)}</td>
                  <td>
                    {l.reference}
                    <span className="muted"> · {l.description}</span>
                  </td>
                  <td className="num">{Number(l.debit) > 0 ? formatMoney(l.debit, currency) : ''}</td>
                  <td className="num">{Number(l.credit) > 0 ? formatMoney(l.credit, currency) : ''}</td>
                  <td className="num">{formatMoney(l.balance, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canCollect && (
        <ActionBar>
          <button type="button" className="button button-primary" onClick={onRecord}>
            {t('Record payment')}
          </button>
        </ActionBar>
      )}
    </>
  );
}

/** Credit: the terms, what's in use, what's overdue by age, and whether they're a risk. */
function CreditTab({
  customer,
  money,
  canSetCredit,
  onChange,
}: {
  customer: CustomerRecord;
  money: CustomerProfile['money'];
  canSetCredit: boolean;
  onChange: () => void;
}) {
  const t = useT();
  const currency = useCurrency();
  const credit = useCustomerCredit(customer.id, money !== null);
  const receivables = useReceivables(money !== null);
  const receivable = receivables.data?.customers.find((r) => r.customerId === customer.id);
  return (
    <>
      <KeyValues
        items={[
          ['Credit limit', formatMoney(customer.creditLimit, currency)],
          ['Payment terms', termsLabel(customer.paymentTermsDays, t, customer.billToBill)],
          [
            'Finance charge',
            customer.financeChargeEnabled && Number(customer.financeChargeRateAnnual) > 0
              ? t("{rate}% a year (÷ 365 per day) after {days} days' grace", { rate: customer.financeChargeRateAnnual, days: customer.financeChargeGraceDays })
              : t('None'),
          ],
          ['Credit hold', customer.creditHold ? t('Yes') : t('No')],
          ...(money
            ? ([
                ['Credit available', credit.data ? formatMoney(credit.data.available, currency) : formatMoney(money.available, currency)],
                ['Confirmed, not delivered', formatMoney(money.openOrderValue, currency)],
                ['Held on account', formatMoney(money.onAccount, currency)],
              ] as [string, string][])
            : []),
        ]}
      />
      {money?.creditRisk && (
        <p className="action-note" data-tone="bad">
          <strong>{t('Credit risk')}</strong> —{' '}
          {t('on credit hold, an invoice more than 30 days overdue, or 90% or more of the credit limit in use.')}
        </p>
      )}
      {receivable && (
        <>
          <h3 className="detail-subhead">{t("What's owed, by age")}</h3>
          <AgingBar receivable={receivable} currency={currency} />
        </>
      )}
      <TermsHistory customerId={customer.id} />
      {canSetCredit && (
        <ActionBar>
          <button type="button" className="button button-primary" onClick={onChange}>
            {t('Credit terms')}
          </button>
        </ActionBar>
      )}
    </>
  );
}

/** Every version of the credit terms, newest first (Master Spec v3 P6, F6) — a change never overwrites the last. */
function TermsHistory({ customerId }: { customerId: string }) {
  const t = useT();
  const currency = useCurrency();
  const timeZone = useTenantProfile().data?.timezone ?? 'Asia/Kolkata';
  const history = useCustomerTermsHistory(customerId);
  if (history.isPending) return <SkeletonLines lines={2} />;
  if (history.error) return <ErrorState error={history.error} onRetry={() => history.refetch()} />;
  const SOURCE: Record<CustomerTermsVersion['source'], string> = {
    initial: t('Terms in force when history began'),
    created: t('Customer added'),
    terms: t('Terms changed'),
    write_off: t('Bad debt written off — held for review'),
  };
  return (
    <>
      <h3 className="detail-subhead">{t('Terms history')}</h3>
      <ul className="plain-list terms-history" aria-label={t('Terms history')}>
        {(history.data ?? []).map((v) => (
          <li key={v.version}>
            <span className="terms-history-when">
              {formatDateTime(v.effectiveFrom, timeZone)} · {SOURCE[v.source]}
              {v.changedBy ? <span className="muted"> · {v.changedBy}</span> : null}
            </span>
            <span className="terms-history-what">
              {[
                t('Limit') + ' ' + formatMoney(v.creditLimit, currency),
                termsLabel(v.paymentTermsDays, t, v.billToBill),
                t('Finance charge') + ' ' + (v.financeChargeEnabled ? t('{rate}% a year', { rate: v.financeChargeRateAnnual }) : t('Off')),
                v.creditHold ? t('Hold') + ': ' + (v.creditHoldReason ?? t('Yes')) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- The list ----

const FILTERS: { value: CustomersFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'credit', label: 'Credit risk' },
  { value: 'overdue', label: 'Overdue' },
];

/** The Customers list (client design V1.1, screen 10). */
export default function CustomersPage() {
  const t = useT();
  const [filter, setFilter] = useState<CustomersFilter>('all');
  const [routeId, setRouteId] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useOpenOnNew(() => setCreating(true));
  // ?open=<id> (from Collections' View) opens that customer's profile.
  const params = useSearchParams();
  const opening = params.get('open');
  useEffect(() => {
    if (opening) setSelected(opening);
  }, [opening]);
  const { data: session } = useSession();
  const canWrite = hasPermission(session, 'customers:write');
  const currency = useCurrency();
  const routes = useRoutes();
  const board = useCustomersBoard(filter, routeId, query);
  const counts = board.data?.counts;

  return (
    <div className="list-split">
      <div className="list-screen">
        <h1 className="page-title visually-hidden">{t('Customers')}</h1>
        {creating && (
          <NewCustomerDialog
            onClose={() => setCreating(false)}
            onCreated={(customer) => {
              setCreating(false);
              setSelected(customer.id);
            }}
          />
        )}
        <SearchFilter
          value={query}
          onChange={setQuery}
          placeholder="Search customer name, mobile…"
          filter={{
            value: routeId,
            onChange: setRouteId,
            label: 'By route',
            options: [{ value: '', label: 'All routes' }, ...(routes.data ?? []).map((r) => ({ value: r.id, label: r.name }))],
          }}
        />
        <DayTabs
          label="Which customers"
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setSelected(null);
          }}
          options={FILTERS.filter((f) => f.value === 'all' || f.value === 'active' || counts?.[f.value] !== null).map((f) => ({
            ...f,
            count: counts?.[f.value] ?? undefined,
          }))}
        />
        {board.isPending ? (
          <SkeletonLines lines={5} height={64} />
        ) : board.error ? (
          <div className="panel">
            <ErrorState error={board.error} onRetry={() => board.refetch()} />
          </div>
        ) : (
          <div className="card-list" data-updating={board.isPlaceholderData || undefined}>
            {board.data.items.length === 0 && <div className="list-empty">{query || routeId || filter !== 'all' ? t('Nothing matches.') : t('No customers yet.')}</div>}
            {board.data.items.map((c) => {
              const status = customerStatus(c);
              return (
                <PartyCard
                  key={c.id}
                  name={c.name}
                  sub={[c.place, c.routeName].filter(Boolean).join(' · ') || null}
                  amount={c.totalSales !== null ? formatMoney(c.totalSales, currency) : null}
                  amountNote={
                    Number(c.overdue ?? 0) > 0
                      ? t('{amount} overdue', { amount: formatMoney(c.overdue!, currency) })
                      : Number(c.outstanding ?? 0) > 0
                        ? t('Owes {amount}', { amount: formatMoney(c.outstanding!, currency) })
                        : null
                  }
                  amountTone={Number(c.overdue ?? 0) > 0 ? 'bad' : undefined}
                  rating={c.score}
                  status={status.label}
                  tone={status.tone}
                  selected={selected === c.id}
                  onOpen={() => setSelected(c.id)}
                />
              );
            })}
          </div>
        )}
        {canWrite && <CreateBar label="Add Customer" onClick={() => setCreating(true)} />}
      </div>
      {selected && <CustomerProfilePanel key={selected} id={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
