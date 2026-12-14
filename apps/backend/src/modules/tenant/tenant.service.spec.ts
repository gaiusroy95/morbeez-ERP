import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from './tenant.service';
import { TenantRepository } from './repositories/tenant.repository';
import { DatabaseService } from '../../infra/database/database.service';
import { UsersService } from '../users/users.service';
import { TenantRecord } from './entities/tenant.entity';
import { ConfigService } from '@nestjs/config';

const mockTenant: TenantRecord = {
  id: 'tenant-1',
  name: 'Dev Wholesaler Co.',
  plan: 'standard',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  taxRegistration: null,
  branding: {},
  trialEndsAt: null,
  subscribedUntil: null,
  operatingDayEnd: '22:00',
  ownerAwayUntil: null,
  alertCashThreshold: '500.00',
  alertCollectionThreshold: '1000.00',
  defaultShrinkageTolerancePct: '2.00',
  defaultBreakageTolerancePct: '1.00',
  weighmentPhoto: 'optional',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const fakeClient = {} as PoolClient;

describe('TenantService', () => {
  let service: TenantService;
  let db: jest.Mocked<DatabaseService>;
  let tenants: jest.Mocked<TenantRepository>;
  let users: jest.Mocked<UsersService>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        TenantService,
        {
          provide: DatabaseService,
          useValue: {
            transaction: jest.fn(),
            setTenantContext: jest.fn(),
          },
        },
        {
          provide: TenantRepository,
          useValue: {
            createWithClient: jest.fn(),
            findById: jest.fn(),
            update: jest.fn(),
            ownerLogins: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: UsersService,
          useValue: { provisionOwner: jest.fn() },
        },
        { provide: ConfigService, useValue: { get: () => '+916282873542' } },
      ],
    }).compile();

    service = module.get(TenantService);
    db = module.get(DatabaseService);
    tenants = module.get(TenantRepository);
    users = module.get(UsersService);
  });

  it('is defined', () => {
    expect(service).toBeDefined();
  });

  it('creates the tenant, then sets its RLS context, then provisions the owner — in that order', async () => {
    const callOrder: string[] = [];
    tenants.createWithClient.mockImplementation(async () => {
      callOrder.push('createTenant');
      return mockTenant;
    });
    db.setTenantContext.mockImplementation(async () => {
      callOrder.push('setTenantContext');
    });
    users.provisionOwner.mockImplementation(async () => {
      callOrder.push('provisionOwner');
      return {
        id: 'user-1',
        tenantId: mockTenant.id,
        email: null,
        phone: '+919822011111',
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });
    db.transaction.mockImplementation((work) => work(fakeClient));

    await service.createBusinessAccount('Dev Wholesaler Co.', { phone: '+919822011111' }, 'pw');

    expect(callOrder).toEqual(['createTenant', 'setTenantContext', 'provisionOwner']);
    // provisionOwner must be told the tenant that was just created, not a
    // stale or guessed id — this is the line that would catch a copy-paste
    // bug wiring the wrong tenant into the owner's row.
    expect(users.provisionOwner).toHaveBeenCalledWith(
      fakeClient,
      mockTenant.id,
      { phone: '+919822011111' },
      'pw',
    );
  });

  it('never partially succeeds: a failure provisioning the owner rolls back the tenant row too', async () => {
    tenants.createWithClient.mockResolvedValue(mockTenant);
    db.setTenantContext.mockResolvedValue(undefined);
    users.provisionOwner.mockRejectedValue(new Error('boom'));

    // DatabaseService.transaction is mocked here, but its real
    // implementation (database.service.ts) ROLLBACKs on any thrown error
    // — this test proves the service propagates the failure instead of
    // swallowing it, which is what makes that rollback actually happen in
    // production rather than committing a tenant with no usable login.
    db.transaction.mockImplementation((work) => work(fakeClient));

    await expect(
      service.createBusinessAccount('Dev Wholesaler Co.', { phone: '+919822011111' }, 'pw'),
    ).rejects.toThrow('boom');
  });

  it('a business that signs itself up starts on the 30-day trial', async () => {
    tenants.createWithClient.mockResolvedValue(mockTenant);
    users.provisionOwner.mockResolvedValue({} as never);
    db.transaction.mockImplementation((work) => work(fakeClient));

    await service.createBusinessAccount('Dev Wholesaler Co.', { phone: '+919822011111' }, 'pw');

    expect(tenants.createWithClient).toHaveBeenCalledWith(fakeClient, 'Dev Wholesaler Co.', 'INR', 'Asia/Kolkata', 30);
  });

  it('getById throws NotFound rather than returning null for an unknown tenant', async () => {
    tenants.findById.mockResolvedValue(null);

    await expect(service.getById('nonexistent')).rejects.toBeInstanceOf(NotFoundException);
  });
  describe('a business the Morbeez support team owns (SUPPORT_LOGINS)', () => {
    const ended = { ...mockTenant, trialEndsAt: new Date('2026-11-01T00:00:00Z') };

    it('has no trial: a business the support number owns is never held, whoever is signed in', async () => {
      tenants.findById.mockResolvedValue(ended);
      tenants.ownerLogins.mockResolvedValue(['+916282873542']);
      await expect(service.access('tenant-1')).resolves.toMatchObject({ state: 'unlimited', trialDaysLeft: null });
    });

    it('any other business keeps its own trial — a number one digit off does not qualify', async () => {
      tenants.findById.mockResolvedValue(ended);
      tenants.ownerLogins.mockResolvedValue(['+916282873543']);
      await expect(service.access('tenant-1')).resolves.toMatchObject({ state: 'ended' });
    });

    it('a paid business is not looked up at all', async () => {
      tenants.findById.mockResolvedValue({ ...mockTenant, subscribedUntil: new Date('2099-01-01T00:00:00Z') });
      await expect(service.access('tenant-1')).resolves.toMatchObject({ state: 'active' });
      expect(tenants.ownerLogins).not.toHaveBeenCalled();
    });
  });
});
