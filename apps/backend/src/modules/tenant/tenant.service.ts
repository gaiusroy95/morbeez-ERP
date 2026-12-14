import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';
import { isSupportLogin } from '../../common/support';
import { DatabaseService } from '../../infra/database/database.service';
import { TenantRepository } from './repositories/tenant.repository';
import { accessOf, TenantAccess, TenantRecord, TRIAL_DAYS } from './entities/tenant.entity';
import { isUniqueViolation, loginTaken, UsersService } from '../users/users.service';
import { LoginIdentity, PublicUser } from '../users/entities/user.entity';

export interface NewBusinessAccount {
  tenant: TenantRecord;
  owner: PublicUser;
}

@Injectable()
export class TenantService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenants: TenantRepository,
    private readonly users: UsersService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Creates the tenant row and its first Owner user in a single
   * transaction: the tenant_id doesn't exist until the first statement
   * creates it, so this can't go through withTenant() (which needs a
   * tenantId upfront) — it uses the lower-level transaction() +
   * setTenantContext() primitives instead, setting the RLS context to the
   * row it just created before the Owner-provisioning writes happen.
   * Either both succeed or neither does; there is no code path that
   * leaves a tenant with no usable login.
   */
  async createBusinessAccount(
    businessName: string,
    ownerLogin: LoginIdentity,
    ownerPassword: string,
    trialDays: number | null = TRIAL_DAYS,
  ): Promise<NewBusinessAccount> {
    try {
      return await this.db.transaction(async (client) => {
        const tenant = await this.tenants.createWithClient(
          client,
          businessName,
          'INR',
          'Asia/Kolkata',
          trialDays,
        );
        await this.db.setTenantContext(client, tenant.id);
        const owner = await this.users.provisionOwner(
          client,
          tenant.id,
          ownerLogin,
          ownerPassword,
        );
        return { tenant, owner };
      });
      // A thrown error anywhere above rolls back the whole transaction
      // (DatabaseService.transaction) — no orphaned tenant row, no manual
      // cleanup needed.
    } catch (err) {
      // The phone or email already logs in somewhere (Security Audit
      // SA-01). Saying so does confirm it has an account; signup is
      // rate-limited per IP for that reason (SA-02).
      if (isUniqueViolation(err)) throw loginTaken(err);
      throw err;
    }
  }

  // Where each business stands, for the check on every write
  // (TrialAccessInterceptor). Cached briefly: the answer changes once a
  // month, and a write shouldn't cost an extra query.
  private readonly accessCache = new Map<string, { access: TenantAccess; at: number }>();

  async access(tenantId: string): Promise<TenantAccess> {
    const hit = this.accessCache.get(tenantId);
    if (hit && Date.now() - hit.at < ACCESS_CACHE_MS) return hit.access;
    let access = accessOf(await this.getById(tenantId));
    // A business the Morbeez support team owns (SUPPORT_LOGINS — the person
    // testing Morbeez, on his own project) has no trial: everyone in it, his
    // test drivers included, can always work (the client, 14 Dec 2026). Any
    // other business keeps its own trial and subscription.
    if ((access.state === 'trial' || access.state === 'ended') && (await this.ownedBySupport(tenantId))) {
      access = { ...access, state: 'unlimited', trialDaysLeft: null };
    }
    this.accessCache.set(tenantId, { access, at: Date.now() });
    return access;
  }

  private async ownedBySupport(tenantId: string): Promise<boolean> {
    const configured = this.config.get('SUPPORT_LOGINS', { infer: true });
    const owners = await this.tenants.ownerLogins(tenantId);
    return owners.some((login) => isSupportLogin(login, configured));
  }

  /** Records that a business has paid through [until] (the team's CLI). */
  async setSubscribedUntil(tenantId: string, until: Date | null): Promise<TenantRecord> {
    const tenant = await this.tenants.setSubscribedUntil(tenantId, until);
    if (!tenant) throw new NotFoundException('Tenant not found');
    this.accessCache.delete(tenantId);
    return tenant;
  }

  async getById(tenantId: string): Promise<TenantRecord> {
    const tenant = await this.tenants.findById(tenantId);
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }

  async update(
    tenantId: string,
    fields: {
      name?: string;
      currency?: string;
      timezone?: string;
      taxRegistration?: string;
      operatingDayEnd?: string;
      alertCashThreshold?: number;
      alertCollectionThreshold?: number;
      defaultShrinkageTolerancePct?: number;
      defaultBreakageTolerancePct?: number;
      weighmentPhoto?: string;
    },
  ): Promise<TenantRecord> {
    const tenant = await this.tenants.update(tenantId, fields);
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }
}

const ACCESS_CACHE_MS = 60_000;
