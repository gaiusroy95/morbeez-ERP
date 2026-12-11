import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../infra/database/database.service';
import { AuditService } from '../../infra/audit/audit.service';
import { ObjectStorageService } from '../../infra/storage/object-storage.service';
import { placePinWithClient, removePlacePinWithClient, upsertPlacePinWithClient } from '../../common/place-pins';
import { CustomerContactDto } from './dto/customer-contact.dto';
import { CustomersRepository } from './repositories/customers.repository';
import { CustomerRecord, CustomerTermsVersion } from './entities/customer.entity';
import { PaginatedResult } from '../../common/persistence/pagination';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { UpdateCreditTermsDto } from './dto/update-credit-terms.dto';
import { RoutesService } from '../routes/routes.service';
import { CustomerInsightsRepository, CustomerFiguresRow } from './repositories/customer-insights.repository';
import { CustomerCard, CustomerProfile, CustomersBoard, CustomersFilter } from './entities/customer-insights.entity';
import { customerScore, isCreditRisk, onTimePct } from './customer-insights';
import { subtractMoney, sumMoney } from '../../common/money';

const ENTITY_TYPE = 'customer';

export const SHOP_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface ShopPhotoFile {
  buffer: Buffer;
  mimetype: string;
}

/** The file is the picture it says it is (its first bytes), not just named one. */
export function isImage(buffer: Buffer, type: string): boolean {
  if (type === 'image/jpeg') return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (type === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (type === 'image/webp') return buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP';
  return false;
}

/**
 * Where the shop is, as sent: both coordinates (the pin), both null (take the
 * pin away), or neither (leave it). One without the other, or 0, 0 — what a
 * phone reports when it has no fix — is refused.
 */
export function locationOf(dto: { latitude?: number | null; longitude?: number | null }): { latitude: number; longitude: number } | null | undefined {
  const { latitude, longitude } = dto;
  if (latitude === undefined && longitude === undefined) return undefined;
  if (latitude === null && longitude === null) return null;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    throw new BadRequestException('Give both the latitude and the longitude of the shop');
  }
  if (latitude === 0 && longitude === 0) throw new BadRequestException("0, 0 isn't the shop — use the phone's location or enter the shop's");
  return { latitude, longitude };
}

/** The contact details as kept: trimmed, blanks left out. */
/**
 * A customer's phone (the client, 11 Dec 2026: "New customer phone number
 * mandatory"): kept as typed — a landline with its STD code too — with 10
 * digits or more. Required when the owner adds a customer, and a phone a
 * customer has can be changed but not taken away; one saved before this
 * without a phone may stay so until it's given.
 */
function checkPhone(phone: string | undefined, required: boolean): void {
  if (!phone) {
    if (required) throw new BadRequestException('Enter the customer’s phone number.');
    return;
  }
  if (phone.replace(/\D/g, '').length < 10) throw new BadRequestException('That phone number looks incomplete — give all 10 digits.');
}

function contactOf(contact: CustomerContactDto | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(contact ?? {})) {
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly customers: CustomersRepository,
    private readonly audit: AuditService,
    private readonly routes: RoutesService,
    private readonly insights: CustomerInsightsRepository,
    private readonly storage: ObjectStorageService,
  ) {}

  // ---- The owner's Customers list and Customer Profile (redesign Phase 5) ----

  /**
   * The Customers list: every customer with what they've bought, what they
   * owe, their score and whether they're a credit risk — the money only for
   * someone with finance:read. Filtered (all, active, credit risk, overdue),
   * by route, and searched by name, mobile, place or route.
   */
  async board(
    tenantId: string,
    query: { filter: CustomersFilter; routeId: string | null; q: string | null; page: number; pageSize: number },
    canSeeMoney: boolean,
  ): Promise<CustomersBoard> {
    const rows = await this.db.withTenant(tenantId, (client) => this.insights.figuresWithClient(client));
    const cards = rows.map((r) => cardOf(r, canSeeMoney));
    const q = query.q?.trim().toLowerCase() ?? '';
    const digits = q.replace(/\D/g, '');
    const searched = cards.filter(
      (c) =>
        (!query.routeId || c.routeId === query.routeId) &&
        (!q ||
          c.name.toLowerCase().includes(q) ||
          (c.place ?? '').toLowerCase().includes(q) ||
          (c.routeName ?? '').toLowerCase().includes(q) ||
          (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits))),
    );
    const isCredit = (c: CustomerCard) => c.status === 'active' && c.creditRisk === true;
    const isOverdue = (c: CustomerCard) => c.status === 'active' && Number(c.overdue ?? 0) > 0;
    const counts = {
      all: searched.length,
      active: searched.filter((c) => c.status === 'active').length,
      credit: canSeeMoney ? searched.filter(isCredit).length : null,
      overdue: canSeeMoney ? searched.filter(isOverdue).length : null,
    };
    const shown = searched.filter((c) =>
      query.filter === 'active' ? c.status === 'active' : query.filter === 'credit' ? isCredit(c) : query.filter === 'overdue' ? isOverdue(c) : true,
    );
    // Overdue and at-risk customers first when filtering by money; otherwise by name.
    if (query.filter === 'overdue') shown.sort((a, b) => (b.oldestOverdueDays ?? 0) - (a.oldestOverdueDays ?? 0));
    const start = (query.page - 1) * query.pageSize;
    return {
      filter: query.filter,
      counts,
      total: shown.length,
      page: query.page,
      pageSize: query.pageSize,
      items: shown.slice(start, start + query.pageSize),
    };
  }

  /** Customer Profile: the record and where they are, their orders (orders:read), and money (finance:read). */
  async profile(tenantId: string, id: string, can: { money: boolean; orders: boolean }): Promise<CustomerProfile> {
    const customer = await this.getById(tenantId, id);
    return this.db.withTenant(tenantId, async (client) => {
      const [row] = await this.insights.figuresWithClient(client, id);
      const pin = await this.insights.pinWithClient(client, 'customer', id);
      const orders = can.orders ? await this.insights.ordersWithClient(client, id) : null;
      let money: CustomerProfile['money'] = null;
      if (can.money && row) {
        const trend = await this.insights.salesTrendWithClient(client, id);
        const margin = await this.insights.marginWithClient(client, id);
        const card = cardOf(row, true);
        const inUse = sumMoney([subtractMoney(row.outstanding, row.on_account), row.open_orders]);
        const gross = subtractMoney(margin.revenue, margin.cogs);
        money = {
          totalSales: row.sales,
          salesLast30Days: trend.last30,
          salesPrevious30Days: trend.previous30,
          outstanding: row.outstanding,
          overdue: row.overdue,
          oldestOverdueDays: row.oldest_overdue_days,
          onAccount: row.on_account,
          openOrderValue: row.open_orders,
          creditLimit: row.credit_limit,
          available: subtractMoney(row.credit_limit, inUse),
          settledInvoices: row.settled,
          avgPaymentDays: row.avg_days,
          onTimePct: onTimePct({ settled: row.settled, onTime: row.on_time }),
          score: card.score,
          creditRisk: card.creditRisk ?? false,
          revenue: margin.revenue,
          costOfGoods: margin.cogs,
          grossMargin: gross,
          grossMarginPct: Number(margin.revenue) > 0 ? Math.round((1000 * Number(gross)) / Number(margin.revenue)) / 10 : null,
          topProducts: margin.topProducts,
          openingBalance: await this.insights.openingBalanceWithClient(client, id),
        };
      }
      return {
        customer,
        routeName: row?.route_name ?? null,
        pin,
        orders: orders && {
          count: orders.count,
          avgOrderValue: orders.avg_value,
          lastOrderAt: orders.last_order_at,
          recent: orders.recent,
        },
        money,
      };
    });
  }

  list(tenantId: string, page: number, pageSize: number): Promise<PaginatedResult<CustomerRecord>> {
    return this.customers.list(tenantId, page, pageSize);
  }

  async getById(tenantId: string, id: string): Promise<CustomerRecord> {
    const customer = await this.customers.findById(tenantId, id);
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  /**
   * For another module already inside its own transaction (Finance reads
   * payment terms and finance-charge policy while issuing an invoice) —
   * the same connection, so no second pooled client is taken mid-transaction.
   */
  async getByIdWithClient(client: PoolClient, id: string): Promise<CustomerRecord> {
    const customer = await this.customers.findByIdWithClient(client, id);
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  async create(tenantId: string, actorUserId: string, dto: CreateCustomerDto): Promise<CustomerRecord> {
    // The owner adding one. A customer a driver met on the road (createWithClient, D10) comes from the
    // driver app, which asks for the phone; a request already queued on an older app is approved as sent.
    checkPhone(contactOf(dto.contact).phone, true);
    if (dto.routeId) await this.routes.assertUsable(tenantId, dto.routeId);
    return this.db.withTenant(tenantId, (client) => this.createWithClient(client, tenantId, actorUserId, dto));
  }

  /** In the caller's transaction: a customer a driver met on the road, approved (D10). Routes are checked by the caller. */
  async createWithClient(client: PoolClient, tenantId: string, actorUserId: string, dto: CreateCustomerDto): Promise<CustomerRecord> {
    const location = locationOf(dto);
    // Finance cost on or off from the start (the client, 20 Nov 2026) — on only with a rate (MS §30).
    if (dto.financeChargeEnabled && !((dto.financeChargeRateAnnual ?? 0) > 0)) {
      throw new BadRequestException('Set an annual rate to switch the finance charge on');
    }
    const annual = dto.financeChargeRateAnnual;
    const created = await this.customers.createWithClient(client, tenantId, actorUserId, {
      financeChargeEnabled: dto.financeChargeEnabled ?? false,
      financeChargeRateAnnual: annual ?? 0,
      financeChargeRateMonthly: annual === undefined ? 0 : Math.round((annual * 30 * 100) / 365) / 100,
      financeChargeGraceDays: dto.financeChargeGraceDays ?? 0,
      name: dto.name,
      contact: contactOf(dto.contact),
      creditLimit: dto.creditLimit ?? 0,
      paymentTermsDays: dto.paymentTermsDays ?? 0,
      preferredLanguage: dto.preferredLanguage,
      place: dto.place?.trim() || null,
      address: dto.address?.trim() || null,
      landmark: dto.landmark?.trim() || null,
      doNotCall: dto.doNotCall ?? false,
      whatsappOrders: dto.whatsappOrders ?? true,
      callTime: dto.callTime || null,
    });
    await this.customers.recordTermsVersionWithClient(client, created.id, 'created', actorUserId);
    // Their usual route: a stop at the end of it (Routes).
    if (dto.routeId) await this.routes.placeWithClient(client, tenantId, 'customer', created.id, dto.routeId);
    // Where the shop is: the customer's map pin, which route planning and the driver's stop read.
    if (location) await upsertPlacePinWithClient(client, tenantId, actorUserId, 'customer', created.id, location.latitude, location.longitude);
    const customer = dto.routeId ? ((await this.customers.findByIdWithClient(client, created.id)) ?? created) : created;
    await this.audit.record(client, {
      tenantId,
      actorUserId,
      action: 'create',
      entityType: ENTITY_TYPE,
      entityId: customer.id,
      after: { ...customer, location: location ?? null } as unknown as Record<string, unknown>,
    });
    return customer;
  }

  async update(
    tenantId: string,
    actorUserId: string,
    id: string,
    dto: UpdateCustomerDto,
  ): Promise<CustomerRecord> {
    if (dto.routeId) await this.routes.assertUsable(tenantId, dto.routeId);
    const location = locationOf(dto);
    return this.db.withTenant(tenantId, async (client) => {
      const before = await this.customers.findByIdWithClient(client, id);
      if (!before) throw new NotFoundException('Customer not found');
      const pinBefore = location === undefined ? undefined : await placePinWithClient(client, 'customer', id);
      if (dto.contact) checkPhone(contactOf(dto.contact).phone, Boolean(before.contact.phone?.trim()));

      // Left out: kept. Sent as null or blank: cleared.
      let after = await this.customers.updateWithClient(client, id, dto.version, {
        name: dto.name,
        contact: dto.contact && contactOf(dto.contact),
        preferredLanguage: dto.preferredLanguage,
        ...(dto.place !== undefined && { place: dto.place?.trim() || null }),
        ...(dto.address !== undefined && { address: dto.address?.trim() || null }),
        ...(dto.landmark !== undefined && { landmark: dto.landmark?.trim() || null }),
        ...(dto.doNotCall !== undefined && { doNotCall: dto.doNotCall }),
        ...(dto.whatsappOrders !== undefined && { whatsappOrders: dto.whatsappOrders }),
        ...(dto.callTime !== undefined && { callTime: dto.callTime || null }),
        ...(dto.crateIncentive !== undefined && { crateIncentive: dto.crateIncentive }),
        ...(dto.crateMissingRecovery !== undefined && { crateMissingRecovery: dto.crateMissingRecovery === null ? null : dto.crateMissingRecovery.toFixed(2) }),
        ...(dto.crateDamageRecovery !== undefined && { crateDamageRecovery: dto.crateDamageRecovery === null ? null : dto.crateDamageRecovery.toFixed(2) }),
      });
      if (dto.routeId !== undefined && dto.routeId !== before.routeId) {
        await this.routes.placeWithClient(client, tenantId, 'customer', id, dto.routeId);
        after = (await this.customers.findByIdWithClient(client, id)) ?? after;
      }
      // Both coordinates move the shop's pin; both null take it away.
      if (location) await upsertPlacePinWithClient(client, tenantId, actorUserId, 'customer', id, location.latitude, location.longitude);
      else if (location === null) await removePlacePinWithClient(client, 'customer', id);

      await this.audit.record(client, {
        tenantId,
        actorUserId,
        action: 'update',
        entityType: ENTITY_TYPE,
        entityId: id,
        before: { ...before, ...(pinBefore !== undefined && { location: pinBefore }) } as unknown as Record<string, unknown>,
        after: { ...after, ...(location !== undefined && { location }) } as unknown as Record<string, unknown>,
      });
      return after;
    });
  }

  // ---- The shop's front photo (customer onboarding) ----

  /** The photo of the shop's front, taken when the customer was taken down; a new one replaces it. */
  async setShopPhoto(tenantId: string, actorUserId: string, id: string, file: ShopPhotoFile): Promise<CustomerRecord> {
    if (!SHOP_PHOTO_TYPES.includes(file.mimetype) || !isImage(file.buffer, file.mimetype)) {
      throw new BadRequestException('The shop photo must be a JPEG, PNG or WebP picture');
    }
    await this.getById(tenantId, id);
    const extension = file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const key = `${tenantId}/customers/${id}/shop-${randomUUID()}.${extension}`;
    await this.storage.put(key, file.buffer, file.mimetype);
    return this.db.withTenant(tenantId, async (client) => {
      const after = await this.customers.setShopPhotoWithClient(client, id, key, file.mimetype);
      if (!after) throw new NotFoundException('Customer not found');
      await this.audit.record(client, {
        tenantId,
        actorUserId,
        action: 'update',
        entityType: ENTITY_TYPE,
        entityId: id,
        after: { shopPhoto: after.shopPhoto, bytes: file.buffer.length, type: file.mimetype },
      });
      return after;
    });
  }

  async shopPhoto(tenantId: string, id: string): Promise<{ body: Buffer; contentType: string }> {
    const where = await this.db.withTenant(tenantId, (client) => this.customers.shopPhotoWithClient(client, id));
    const body = where ? await this.storage.get(where.key) : null;
    if (!where || !body) throw new NotFoundException('No shop photo yet');
    return { body, contentType: where.contentType };
  }

  updateCreditTerms(
    tenantId: string,
    actorUserId: string,
    id: string,
    dto: UpdateCreditTermsDto,
  ): Promise<CustomerRecord> {
    return this.db.withTenant(tenantId, (client) => this.updateCreditTermsWithClient(client, tenantId, actorUserId, id, dto));
  }

  /** In the caller's transaction: a credit limit a driver asked for, approved (D10). */
  async updateCreditTermsWithClient(client: PoolClient, tenantId: string, actorUserId: string, id: string, dto: UpdateCreditTermsDto): Promise<CustomerRecord> {
    const before = await this.customers.findByIdWithClient(client, id);
    if (!before) throw new NotFoundException('Customer not found');

    // The annual rate is what's charged (÷ 365, client Q&A, finance); a
    // monthly rate from an older client converts at the same daily cost.
    const annual =
      dto.financeChargeRateAnnual ??
      (dto.financeChargeRateMonthly !== undefined ? Math.round((dto.financeChargeRateMonthly * 365 * 100) / 30) / 100 : undefined);
    // The terms as they will stand, checked whole (MS §30).
    const billToBill = dto.billToBill ?? before.billToBill;
    if (billToBill && (dto.paymentTermsDays ?? before.paymentTermsDays) < 1) {
      throw new BadRequestException('Bill-to-Bill needs the longest a bill may wait, in days (at least 1)');
    }
    if ((dto.financeChargeEnabled ?? before.financeChargeEnabled) && Number(annual ?? before.financeChargeRateAnnual) <= 0) {
      throw new BadRequestException('Set an annual rate to switch the finance charge on');
    }
    const after = await this.customers.updateCreditTermsWithClient(client, id, dto.version, {
      creditLimit: dto.creditLimit,
      paymentTermsDays: dto.paymentTermsDays,
      financeChargeRateAnnual: annual,
      financeChargeRateMonthly: annual === undefined ? undefined : Math.round((annual * 30 * 100) / 365) / 100,
      financeChargeGraceDays: dto.financeChargeGraceDays,
      creditHold: dto.creditHold,
      creditHoldReason: dto.creditHoldReason ?? null,
      financeChargeEnabled: dto.financeChargeEnabled,
      billToBill: dto.billToBill,
    });
    await this.customers.recordTermsVersionWithClient(client, id, 'terms', actorUserId);

    await this.audit.record(client, {
      tenantId,
      actorUserId,
      action: 'update',
      entityType: ENTITY_TYPE,
      entityId: id,
      before: before as unknown as Record<string, unknown>,
      after: after as unknown as Record<string, unknown>,
    });
    return after;
  }

  /**
   * BD.4 (called by Finance when a bad debt is written off, in its
   * transaction): the customer goes on credit hold until someone reviews
   * their terms, and the hold is a dated version of their terms.
   */
  async holdForReviewWithClient(client: PoolClient, tenantId: string, actorUserId: string, id: string, reason: string): Promise<CustomerRecord> {
    const before = await this.customers.findByIdWithClient(client, id);
    if (!before) throw new NotFoundException('Customer not found');
    const after = await this.customers.holdForReviewWithClient(client, id, reason);
    await this.customers.recordTermsVersionWithClient(client, id, 'write_off', actorUserId);
    await this.audit.record(client, {
      tenantId,
      actorUserId,
      action: 'update',
      entityType: ENTITY_TYPE,
      entityId: id,
      before: { creditHold: before.creditHold, creditHoldReason: before.creditHoldReason },
      after: { creditHold: true, creditHoldReason: reason },
    });
    return after;
  }

  /** Every version of the customer's credit terms, newest first (F6). */
  termsHistory(tenantId: string, id: string): Promise<CustomerTermsVersion[]> {
    return this.db.withTenant(tenantId, async (client) => {
      if (!(await this.customers.findByIdWithClient(client, id))) throw new NotFoundException('Customer not found');
      return this.customers.termsHistoryWithClient(client, id);
    });
  }

  archive(tenantId: string, actorUserId: string, id: string): Promise<CustomerRecord> {
    return this.setStatus(tenantId, actorUserId, id, 'archived', 'archive');
  }

  restore(tenantId: string, actorUserId: string, id: string): Promise<CustomerRecord> {
    return this.setStatus(tenantId, actorUserId, id, 'active', 'restore');
  }

  /** A lost or copied QR: a new one for the shop, and the old printout no longer matches at the door. */
  newQr(tenantId: string, actorUserId: string, id: string): Promise<CustomerRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const before = await this.customers.findByIdWithClient(client, id);
      if (!before) throw new NotFoundException('Customer not found');
      const after = await this.customers.newQrWithClient(client, id);
      if (!after) throw new NotFoundException('Customer not found');
      await this.audit.record(client, {
        tenantId,
        actorUserId,
        action: 'update',
        entityType: ENTITY_TYPE,
        entityId: id,
        before: { qrToken: before.qrToken },
        after: { qrToken: after.qrToken },
      });
      return after;
    });
  }

  private setStatus(
    tenantId: string,
    actorUserId: string,
    id: string,
    status: 'active' | 'archived',
    action: 'archive' | 'restore',
  ): Promise<CustomerRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const before = await this.customers.findByIdWithClient(client, id);
      if (!before) throw new NotFoundException('Customer not found');

      const after = await this.customers.setStatusWithClient(client, id, status);
      if (!after) throw new NotFoundException('Customer not found');

      await this.audit.record(client, {
        tenantId,
        actorUserId,
        action,
        entityType: ENTITY_TYPE,
        entityId: id,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
      return after;
    });
  }
}

function cardOf(r: CustomerFiguresRow, canSeeMoney: boolean): CustomerCard {
  const behaviour = { settled: r.settled, onTime: r.on_time, oldestOverdueDays: r.oldest_overdue_days, creditHold: r.credit_hold };
  return {
    id: r.id,
    name: r.name,
    place: r.place,
    phone: r.phone,
    routeId: r.route_id,
    routeName: r.route_name,
    status: r.status,
    creditHold: r.credit_hold,
    totalSales: canSeeMoney ? r.sales : null,
    outstanding: canSeeMoney ? r.outstanding : null,
    overdue: canSeeMoney ? r.overdue : null,
    oldestOverdueDays: canSeeMoney ? r.oldest_overdue_days : null,
    score: canSeeMoney ? customerScore(behaviour) : null,
    creditRisk: canSeeMoney
      ? isCreditRisk({
          creditHold: r.credit_hold,
          oldestOverdueDays: r.oldest_overdue_days,
          creditLimit: Number(r.credit_limit),
          outstanding: Number(r.outstanding),
          onAccount: Number(r.on_account),
          openOrders: Number(r.open_orders),
        })
      : null,
  };
}
