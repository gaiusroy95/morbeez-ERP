import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../infra/database/database.service';
import { AuditService } from '../../infra/audit/audit.service';
import { LedgerService } from '../finance/ledger.service';
import { LedgerLineInput } from '../finance/repositories/ledger.repository';
import { assertRealDate } from '../../common/period';
import { fromCents, moneyFromNumber, sumMoney, toCents } from '../../common/money';
import { PayrollRepository } from './repositories/payroll.repository';
import { computeEarnings, inForceOn, WorkDay } from './payroll-math';
import {
  bandsOf,
  conditionsOf,
  dayPayOf,
  IncentiveKind,
  IncentiveLine,
  IncentiveRules,
  INCENTIVE_BASE,
  INCENTIVE_KINDS,
  INCENTIVE_LABEL,
  SUGGESTED_PERCENT,
  tiersOf,
  weightsOf,
} from './trip-incentives';
import {
  AdvanceRecord,
  AssignmentRecord,
  DriverIncentiveSettings,
  DriverOwnIncentives,
  EarningsPreview,
  TripIncentiveRow,
  IncentiveRule,
  MinimumWageRate,
  PayrollSettings,
  SettlementRecord,
  WorkerDetail,
  WorkerRow,
} from './entities/payroll.entity';
import {
  CreateAssignmentDto,
  DraftSettlementsDto,
  DriverIncentivesDto,
  DriverOwnIncentivesDto,
  IncentiveRuleDto,
  MinimumWageDto,
  PayRateDto,
  PayrollSettingsDto,
  PaySettlementDto,
  RecordAdvanceDto,
  UpdateAssignmentDto,
  VoidSettlementDto,
  IncentiveConditionsDto,
  WorkerProfileDto,
} from './dto/payroll.dto';

const MAX_PERIOD_DAYS = 62;

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
const qty = (n: number | null | undefined, places: 2 | 3) => (n === null || n === undefined ? null : n.toFixed(places));

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** The owner's conditions as sent, each V2 slab, band or weight left out kept as saved. */
function mergedConditions(sent: IncentiveConditionsDto, saved: unknown): Record<string, unknown> {
  const was = conditionsOf(saved);
  return {
    ...sent,
    minCollected: sent.minCollected.toFixed(2),
    mileageTiers: sent.mileageTiers ?? was.mileageTiers,
    qualityBands: sent.qualityBands ?? was.qualityBands,
    kpiWeights: sent.kpiWeights ?? was.kpiWeights,
    kpiPayout: sent.kpiPayout ?? was.kpiPayout,
  };
}

/**
 * Workforce management and payroll: who works (profiles and effective-dated
 * pay rates), what they did (assignments, which are also attendance), and
 * what they're owed (earnings, incentives, the minimum-wage floor, advance
 * recovery), settled per period: drafted, approved by someone other than
 * the preparer (Constitution V.2), then paid. Approval posts the labour
 * cost to the ledger in the period worked; payment clears it (Cost
 * Allocation Engine: labour is a real expense when payroll runs).
 */
@Injectable()
export class PayrollService {
  constructor(
    private readonly db: DatabaseService,
    private readonly repo: PayrollRepository,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  private period(from: string, to: string): void {
    assertRealDate(from, 'from');
    assertRealDate(to, 'to');
    if (from > to) throw new BadRequestException('from must be on or before to');
    if (daysBetween(from, to) > MAX_PERIOD_DAYS) throw new BadRequestException(`A pay period covers at most ${MAX_PERIOD_DAYS} days`);
  }

  // ---- Settings ----

  getSettings(tenantId: string): Promise<PayrollSettings> {
    return this.db.withTenant(tenantId, (client) => this.repo.settings(client));
  }

  saveSettings(tenantId: string, userId: string, dto: PayrollSettingsDto): Promise<PayrollSettings> {
    return this.db.withTenant(tenantId, async (client) => {
      const before = await this.repo.settings(client);
      const ok = await this.repo.saveSettings(client, tenantId, userId, dto.version, {
        defaultStateCode: dto.defaultStateCode ?? null,
        minWagePolicy: dto.minWagePolicy,
      });
      if (!ok) throw new ConflictException('Payroll settings were changed by someone else — reload and try again');
      const after = await this.repo.settings(client);
      await this.audit.record(client, {
        tenantId,
        actorUserId: userId,
        action: before.version === 0 ? 'create' : 'update',
        entityType: 'payroll_settings',
        entityId: tenantId,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
      return after;
    });
  }

  // ---- Workers ----

  listWorkers(tenantId: string): Promise<WorkerRow[]> {
    return this.db.withTenant(tenantId, async (client) => this.repo.workers(client, (await this.repo.today(client)).today));
  }

  getWorker(tenantId: string, employeeId: string): Promise<WorkerDetail> {
    return this.db.withTenant(tenantId, (client) => this.workerDetail(client, employeeId));
  }

  private async workerDetail(client: PoolClient, employeeId: string): Promise<WorkerDetail> {
    const [row] = await this.repo.workers(client, (await this.repo.today(client)).today, employeeId);
    if (!row) throw new NotFoundException('Worker not found');
    return {
      ...row,
      rates: await this.repo.ratesFor(client, employeeId),
      documents: await this.repo.documents(client, employeeId),
      login: await this.repo.loginOf(client, employeeId),
    };
  }

  saveProfile(tenantId: string, userId: string, employeeId: string, dto: WorkerProfileDto): Promise<WorkerDetail> {
    if (dto.joinedOn) assertRealDate(dto.joinedOn, 'joinedOn');
    if (dto.leftOn) assertRealDate(dto.leftOn, 'leftOn');
    if (dto.joinedOn && dto.leftOn && dto.leftOn < dto.joinedOn) throw new BadRequestException('The leaving date is before the joining date');
    return this.db.withTenant(tenantId, async (client) => {
      if (!(await this.repo.employeeExists(client, employeeId))) throw new NotFoundException('Worker not found');
      const before = await this.workerDetail(client, employeeId);
      const ok = await this.repo.saveProfile(client, tenantId, employeeId, userId, dto.version, {
        employmentType: dto.employmentType,
        skillCategory: dto.skillCategory,
        workStateCode: dto.workStateCode ?? null,
        joinedOn: dto.joinedOn ?? null,
        leftOn: dto.leftOn ?? null,
        phone: clean(dto.phone),
        address: clean(dto.address),
      });
      if (!ok) throw new ConflictException("This worker's details were changed by someone else — reload and try again");
      const after = await this.workerDetail(client, employeeId);
      await this.audit.record(client, {
        tenantId,
        actorUserId: userId,
        action: before.profileVersion === 0 ? 'create' : 'update',
        entityType: 'worker_profile',
        entityId: employeeId,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
      return after;
    });
  }

  /**
   * A new rate from a date; the one open then ends the day before. Never
   * dated inside a period already settled — that pay was computed with the
   * old rate and stays explainable by it.
   */
  addRate(tenantId: string, userId: string, employeeId: string, dto: PayRateDto): Promise<WorkerDetail> {
    assertRealDate(dto.effectiveFrom, 'effectiveFrom');
    // A daily target (the client, 12 Dec 2026): so many units a day, then so much a unit above it.
    const hasTarget = dto.targetUnits !== undefined && dto.targetUnits !== null;
    const hasOver = dto.overTargetRate !== undefined && dto.overTargetRate !== null;
    if (hasTarget !== hasOver) throw new BadRequestException('A daily target needs both: the units a day, and the rate for each unit above it');
    if (hasTarget && dto.payBasis === 'piece') throw new BadRequestException('A piece rate already pays every unit — a daily target goes with daily, monthly or hourly pay');
    const unitLabel = dto.payBasis === 'piece' || hasTarget ? clean(dto.unitLabel) : null;
    if (dto.payBasis === 'piece' && !unitLabel) throw new BadRequestException('Say what one piece is — crate, bag, kg');
    if (hasTarget && !unitLabel) throw new BadRequestException('Say what the target is counted in — kg, crates');
    const targetUnits = hasTarget ? dto.targetUnits!.toFixed(3) : null;
    const overTargetRate = hasOver ? moneyFromNumber(dto.overTargetRate!) : null;
    return this.db.withTenant(tenantId, async (client) => {
      const worker = await this.repo.employeeExists(client, employeeId);
      if (!worker) throw new NotFoundException('Worker not found');
      await this.repo.lockEmployee(client, employeeId);
      const settled = await this.repo.lastSettledDay(client, employeeId);
      if (settled && dto.effectiveFrom <= settled) {
        throw new ConflictException(`Pay up to ${settled} is already settled — a new rate can start from the day after`);
      }
      const id = await this.repo.addRate(client, tenantId, userId, {
        employeeId,
        payBasis: dto.payBasis,
        rate: moneyFromNumber(dto.rate),
        unitLabel,
        targetUnits,
        overTargetRate,
        effectiveFrom: dto.effectiveFrom,
      });
      await this.audit.record(client, {
        tenantId,
        actorUserId: userId,
        action: 'create',
        entityType: 'pay_rate',
        entityId: id,
        after: { employeeId, payBasis: dto.payBasis, rate: moneyFromNumber(dto.rate), unitLabel, targetUnits, overTargetRate, effectiveFrom: dto.effectiveFrom },
      });
      return this.workerDetail(client, employeeId);
    });
  }

  // ---- Assignments ----

  listAssignments(tenantId: string, from: string, to: string, employeeId?: string): Promise<AssignmentRecord[]> {
    this.period(from, to);
    return this.db.withTenant(tenantId, (client) => this.repo.assignments(client, from, to, employeeId ?? null));
  }

  createAssignment(tenantId: string, userId: string, dto: CreateAssignmentDto): Promise<AssignmentRecord> {
    assertRealDate(dto.workDate, 'workDate');
    return this.db.withTenant(tenantId, async (client) => {
      const worker = await this.repo.employeeExists(client, dto.employeeId);
      if (!worker) throw new NotFoundException('Worker not found');
      if (worker.status !== 'active') throw new ConflictException(`${worker.name} is archived`);
      const { today } = await this.repo.today(client);
      if (dto.status !== 'planned' && dto.workDate > today) throw new BadRequestException("Work can't be recorded as done on a future date");
      await this.repo.lockEmployee(client, dto.employeeId);
      const covered = await this.repo.overlapping(client, dto.employeeId, dto.workDate, dto.workDate);
      if (covered) throw new ConflictException(`${dto.workDate} is already in settlement #${covered.settlement_number} for ${worker.name}`);
      const id = await this.repo.insertAssignment(client, tenantId, userId, {
        employeeId: dto.employeeId,
        workDate: dto.workDate,
        kind: dto.kind,
        status: dto.status,
        hours: qty(dto.hours, 2),
        units: qty(dto.units, 3),
        tripId: null,
        notes: clean(dto.notes),
      });
      const created = (await this.repo.findAssignment(client, id))!;
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'assignment', entityId: id, after: created as unknown as Record<string, unknown> });
      return created;
    });
  }

  updateAssignment(tenantId: string, userId: string, id: string, dto: UpdateAssignmentDto): Promise<AssignmentRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const before = await this.repo.findAssignment(client, id);
      if (!before) throw new NotFoundException('Assignment not found');
      if (before.settlementId) throw new ConflictException(`Already paid in settlement #${before.settlementNumber} — it can't change`);
      if (before.kind === 'trip' && dto.status !== before.status) {
        throw new ConflictException('A trip assignment follows its trip — change the trip in Logistics');
      }
      const { today } = await this.repo.today(client);
      if ((dto.status === 'completed' || dto.status === 'absent') && before.workDate > today) {
        throw new BadRequestException("Work can't be recorded as done on a future date");
      }
      const ok = await this.repo.updateAssignment(client, id, dto.version, {
        status: dto.status,
        hours: dto.hours === undefined ? before.hours : qty(dto.hours, 2),
        units: dto.units === undefined ? before.units : qty(dto.units, 3),
        notes: dto.notes === undefined ? before.notes : clean(dto.notes),
      });
      if (!ok) throw new ConflictException('This assignment was changed by someone else — reload and try again');
      const after = (await this.repo.findAssignment(client, id))!;
      await this.audit.record(client, {
        tenantId,
        actorUserId: userId,
        action: 'update',
        entityType: 'assignment',
        entityId: id,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
      return after;
    });
  }

  /**
   * Called by Logistics when a trip completes, inside its transaction: the
   * driver's day of work, with the trip's hours and its completed stops as
   * units (so a per-stop piece rate or incentive can pay on them). Once per
   * trip and driver.
   */
  async recordTripWorkWithClient(client: PoolClient, tenantId: string, userId: string, tripId: string): Promise<void> {
    const trip = await this.repo.tripWork(client, tripId);
    if (!trip) return;
    // The driver and the crew beside them (packer, loader) each worked the trip.
    const crew = [
      { employeeId: trip.driver_employee_id, role: 'driver' },
      { employeeId: trip.packer_employee_id, role: 'packer' },
      { employeeId: trip.loader_employee_id, role: 'loader' },
    ].filter((c): c is { employeeId: string; role: string } => c.employeeId !== null);
    for (const { employeeId, role } of crew) {
      if (await this.repo.tripAssignmentExists(client, tripId, employeeId)) continue;
      const id = await this.repo.insertAssignment(client, tenantId, userId, {
        employeeId,
        workDate: trip.work_date,
        kind: 'trip',
        status: 'completed',
        hours: trip.hours,
        // The driver's units are the stops; the crew's are the kilos they loaded, credited at each farm stop
        // (a loader paid per kg, or above a daily target, would otherwise count the stops as kilos).
        units: role === 'driver' ? `${trip.stops}.000` : null,
        tripId,
        notes: role === 'driver' ? null : `Trip ${role}`,
      });
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'assignment', entityId: id, after: { tripId, role, ...trip } });
    }
  }

  /**
   * Called by Logistics when a farm stop completes, inside its transaction
   * (driver app D2; the client's answer 4: the packer and loader are the
   * business's own workers on contract, paid by the quantity loaded): each
   * is credited with the kilos loaded there, as 'loading' work — once, when
   * the same person did both. A piece rate per kg pays on it. Only a trip's
   * own day of work carries its trip id (assignment_valid); the note names it.
   */
  async recordLoadingWorkWithClient(
    client: PoolClient,
    tenantId: string,
    userId: string,
    work: { tripNumber: string; workDate: string; place: string; kg: string; packerId: string | null; loaderId: string | null },
  ): Promise<void> {
    if (Number(work.kg) <= 0) return;
    const roles = new Map<string, string[]>();
    if (work.packerId) roles.set(work.packerId, ['Packed']);
    if (work.loaderId) roles.set(work.loaderId, [...(roles.get(work.loaderId) ?? []), work.loaderId === work.packerId ? 'loaded' : 'Loaded']);
    for (const [employeeId, did] of roles) {
      const notes = `${did.join(' and ')} at ${work.place}, trip ${work.tripNumber}`;
      const id = await this.repo.insertAssignment(client, tenantId, userId, {
        employeeId,
        workDate: work.workDate,
        kind: 'loading',
        status: 'completed',
        hours: null,
        units: work.kg,
        tripId: null,
        notes,
      });
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'assignment', entityId: id, after: { ...work, employeeId, notes } });
    }
  }

  // ---- Rules ----

  listIncentiveRules(tenantId: string): Promise<IncentiveRule[]> {
    return this.db.withTenant(tenantId, (client) => this.repo.incentiveRules(client));
  }

  createIncentiveRule(tenantId: string, userId: string, dto: IncentiveRuleDto): Promise<IncentiveRule[]> {
    assertRealDate(dto.effectiveFrom, 'effectiveFrom');
    if (dto.basis !== 'per_unit' && !Number.isInteger(dto.threshold)) {
      throw new BadRequestException(dto.basis === 'attendance' ? 'The attendance threshold is a whole number of days' : 'The trip threshold is a whole number of trips');
    }
    return this.db.withTenant(tenantId, async (client) => {
      const id = await this.repo.insertIncentiveRule(client, tenantId, userId, {
        name: dto.name.trim(),
        roleType: dto.roleType ?? null,
        basis: dto.basis,
        threshold: dto.threshold.toFixed(3),
        amount: moneyFromNumber(dto.amount),
        effectiveFrom: dto.effectiveFrom,
      });
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'incentive_rule', entityId: id, after: { ...dto } });
      return this.repo.incentiveRules(client);
    });
  }

  endRule(tenantId: string, userId: string, table: 'incentive_rule' | 'minimum_wage_rate', id: string, effectiveTo: string): Promise<void> {
    assertRealDate(effectiveTo, 'effectiveTo');
    return this.db.withTenant(tenantId, async (client) => {
      const ended = await this.repo.endRule(client, table, id, effectiveTo);
      if (!ended) throw new BadRequestException('Rule not found, or it would end before it starts');
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'update', entityType: table, entityId: id, after: { effectiveTo } });
    });
  }

  listMinimumWages(tenantId: string): Promise<MinimumWageRate[]> {
    return this.db.withTenant(tenantId, (client) => this.repo.minimumWages(client));
  }

  createMinimumWage(tenantId: string, userId: string, dto: MinimumWageDto): Promise<MinimumWageRate[]> {
    assertRealDate(dto.effectiveFrom, 'effectiveFrom');
    return this.db.withTenant(tenantId, async (client) => {
      try {
        const id = await this.repo.insertMinimumWage(client, tenantId, userId, {
          stateCode: dto.stateCode,
          skillCategory: dto.skillCategory,
          dailyRate: moneyFromNumber(dto.dailyRate),
          effectiveFrom: dto.effectiveFrom,
          source: clean(dto.source),
        });
        await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'minimum_wage_rate', entityId: id, after: { ...dto } });
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ConflictException(`There is already a minimum wage for that state and category from ${dto.effectiveFrom}`);
        }
        throw err;
      }
      return this.repo.minimumWages(client);
    });
  }

  // ---- Advances ----

  listAdvances(tenantId: string, employeeId?: string, openOnly = false): Promise<AdvanceRecord[]> {
    return this.db.withTenant(tenantId, (client) => this.repo.advances(client, employeeId ?? null, openOnly));
  }

  /** Dr Advances to workers / Cr bank or cash — an asset until recovered from pay. */
  recordAdvance(tenantId: string, userId: string, dto: RecordAdvanceDto): Promise<AdvanceRecord[]> {
    return this.db.withTenant(tenantId, async (client) => {
      await this.recordAdvanceWithClient(client, tenantId, userId, dto);
      return this.repo.advances(client, dto.employeeId, false);
    });
  }

  /** The advance and its posting, in the caller's transaction (a driver's request approved, D10); its id. */
  async recordAdvanceWithClient(client: PoolClient, tenantId: string, userId: string, dto: RecordAdvanceDto): Promise<string> {
    assertRealDate(dto.paidOn, 'paidOn');
    const amount = moneyFromNumber(dto.amount);
    const worker = await this.repo.employeeExists(client, dto.employeeId);
    if (!worker) throw new NotFoundException('Worker not found');
    if (worker.status !== 'active') throw new ConflictException(`${worker.name} is archived`);
    const { today, timezone } = await this.repo.today(client);
    if (dto.paidOn > today) throw new BadRequestException("An advance can't be dated in the future");
    const id = randomUUID();
    const entryId = await this.ledger.postSystemWithClient(client, {
      tenantId,
      entryType: 'worker_advance_paid',
      sourceType: 'worker_advance',
      sourceId: id,
      occurredAt: await this.instant(client, timezone, today, dto.paidOn),
      memo: `Advance to ${worker.name}${dto.notes ? ` — ${dto.notes.trim()}` : ''}`,
      createdBy: userId,
      lines: [
        { account: 'employee_advance', debit: amount },
        { account: dto.paidFrom, credit: amount },
      ],
    });
    await this.repo.insertAdvance(client, {
      id,
      tenantId,
      employeeId: dto.employeeId,
      amount,
      paidOn: dto.paidOn,
      paidFrom: dto.paidFrom,
      notes: clean(dto.notes),
      entryId,
      userId,
    });
    await this.audit.record(client, { tenantId, actorUserId: userId, action: 'create', entityType: 'worker_advance', entityId: id, after: { ...dto, amount, entryId } });
    return id;
  }

  // ---- Earnings and settlements ----

  private async earnings(
    client: PoolClient,
    worker: WorkerRow,
    from: string,
    to: string,
    extra: { adjustments: { description: string; amount: string }[]; maxAdvanceRecovery: string | null },
    shared: { settings: PayrollSettings; incentives: IncentiveRule[]; minimumWages: MinimumWageRate[] },
  ): Promise<EarningsPreview> {
    const covered = await this.repo.overlapping(client, worker.employeeId, from, to);
    const work = await this.repo.unsettledWork(client, worker.employeeId, from, to);
    const tripIncentives = await this.repo.tripIncentives(client, { employeeId: worker.employeeId, from, to, unsettled: true });
    const recoveries = await this.repo.driverRecoveries(client, { employeeId: worker.employeeId, to, unsettled: true });
    const rates = await this.repo.ratesFor(client, worker.employeeId);
    const advances = (await this.repo.advances(client, worker.employeeId, true)).map((a) => ({ id: a.id, paidOn: a.paidOn, outstanding: a.outstanding }));
    const result = computeEarnings({
      periodStart: from,
      periodEnd: to,
      roleType: worker.roleType,
      skillCategory: worker.skillCategory,
      stateCode: worker.workStateCode ?? shared.settings.defaultStateCode,
      joinedOn: worker.joinedOn,
      leftOn: worker.leftOn,
      rates,
      work: work.map<WorkDay>((a) => ({ date: a.workDate, status: a.status as WorkDay['status'], kind: a.kind, hours: a.hours, units: a.units })),
      incentiveRules: shared.incentives,
      tripIncentives: tripIncentives.map((i) => ({ label: INCENTIVE_LABEL[i.kind as IncentiveKind] ?? i.kind, tripNumber: i.tripNumber, amount: i.amount })),
      minimumWages: shared.minimumWages,
      minWagePolicy: shared.settings.minWagePolicy,
      adjustments: extra.adjustments,
      recoveries: recoveries.map((r) => ({ description: `Crate recovery — ${r.description}`, amount: r.amount })),
      advances,
      maxAdvanceRecovery: extra.maxAdvanceRecovery,
    });
    return {
      employeeId: worker.employeeId,
      employeeName: worker.name,
      periodStart: from,
      periodEnd: to,
      daysWorked: result.daysWorked,
      lines: result.lines,
      gross: result.gross,
      deductions: result.deductions,
      net: result.net,
      warnings: result.warnings,
      assignmentIds: work.map((a) => a.id),
      tripIncentiveIds: tripIncentives.map((i) => i.id),
      driverRecoveryIds: recoveries.map((r) => r.id),
      blockedBy: covered
        ? `Overlaps settlement #${covered.settlement_number} (${covered.status})`
        : rates.length === 0
          ? 'No pay rate set'
          : null,
    };
  }

  private async shared(client: PoolClient) {
    return {
      settings: await this.repo.settings(client),
      incentives: await this.repo.incentiveRules(client),
      minimumWages: await this.repo.minimumWages(client),
    };
  }

  /**
   * What one worker has earned from [from] to [to] and isn't settled yet —
   * the driver app's "earned so far" (pay settles weekly). null when there's
   * no such worker or their pay can't be worked out yet.
   */
  async earnedSoFar(tenantId: string, employeeId: string, from: string, to: string): Promise<string | null> {
    try {
      return await this.db.withTenant(tenantId, async (client) => {
        const [worker] = await this.repo.workers(client, to, employeeId);
        if (!worker) return null;
        const preview = await this.earnings(client, worker, from, to, { adjustments: [], maxAdvanceRecovery: null }, await this.shared(client));
        return preview.gross;
      });
    } catch {
      return null;
    }
  }

  /** What every active worker would be paid for a period, before anything is saved. */
  previewEarnings(tenantId: string, from: string, to: string): Promise<EarningsPreview[]> {
    this.period(from, to);
    return this.db.withTenant(tenantId, async (client) => {
      const shared = await this.shared(client);
      // Everyone active, plus anyone archived who left during the period (their last pay).
      const workers = (await this.repo.workers(client, to)).filter((w) => w.status === 'active' || (w.leftOn !== null && w.leftOn >= from));
      const out: EarningsPreview[] = [];
      for (const w of workers) out.push(await this.earnings(client, w, from, to, { adjustments: [], maxAdvanceRecovery: null }, shared));
      return out;
    });
  }

  /**
   * Drafts a settlement per worker for the period — the lines as the
   * preview computed them, saved, with the period's work linked so it can't
   * be paid twice. Adjustments only when drafting a single worker.
   */
  draftSettlements(tenantId: string, userId: string, dto: DraftSettlementsDto): Promise<SettlementRecord[]> {
    this.period(dto.from, dto.to);
    const ids = [...new Set(dto.employeeIds)];
    if (ids.length === 0) throw new BadRequestException('Choose at least one worker');
    if (dto.adjustments?.length && ids.length > 1) throw new BadRequestException('Adjustments apply to one worker at a time');
    return this.db.withTenant(tenantId, async (client) => {
      const { today } = await this.repo.today(client);
      if (dto.to > today) throw new BadRequestException("A pay period can't end in the future");
      const shared = await this.shared(client);
      const created: string[] = [];
      for (const id of ids) {
        await this.repo.lockEmployee(client, id);
        const [worker] = await this.repo.workers(client, dto.to, id);
        if (!worker) throw new NotFoundException('Worker not found');
        const preview = await this.earnings(
          client,
          worker,
          dto.from,
          dto.to,
          {
            adjustments: (dto.adjustments ?? []).map((a) => ({ description: a.description.trim(), amount: moneyFromNumber(a.amount) })),
            maxAdvanceRecovery: dto.maxAdvanceRecovery === undefined ? null : moneyFromNumber(dto.maxAdvanceRecovery),
          },
          shared,
        );
        if (preview.blockedBy) throw new ConflictException(`${worker.name}: ${preview.blockedBy}`);
        if (toCents(preview.gross) === 0n) throw new ConflictException(`${worker.name} earned nothing in this period — nothing to settle`);
        if (toCents(preview.net) < 0n) throw new BadRequestException(`${worker.name}: deductions exceed earnings`);
        const settlementId = randomUUID();
        await this.repo.insertSettlement(client, {
          id: settlementId,
          tenantId,
          number: await this.repo.nextSettlementNumber(client),
          employeeId: id,
          from: dto.from,
          to: dto.to,
          gross: preview.gross,
          deductions: preview.deductions,
          net: preview.net,
          warnings: preview.warnings,
          userId,
          lines: preview.lines,
        });
        await this.repo.linkAssignments(client, settlementId, preview.assignmentIds);
        await this.repo.linkTripIncentives(client, settlementId, preview.tripIncentiveIds);
        await this.repo.linkDriverRecoveries(client, settlementId, preview.driverRecoveryIds);
        await this.audit.record(client, {
          tenantId,
          actorUserId: userId,
          action: 'create',
          entityType: 'settlement',
          entityId: settlementId,
          after: { employeeId: id, from: dto.from, to: dto.to, gross: preview.gross, net: preview.net },
        });
        created.push(settlementId);
      }
      const out: SettlementRecord[] = [];
      for (const id of created) out.push(await this.settlementDetail(client, id));
      return out;
    });
  }

  listSettlements(tenantId: string, filter: { status?: string; employeeId?: string; from?: string; to?: string }): Promise<SettlementRecord[]> {
    return this.db.withTenant(tenantId, (client) =>
      this.repo.settlements(client, filter.status ?? null, filter.employeeId ?? null, filter.from ?? null, filter.to ?? null),
    );
  }

  getSettlement(tenantId: string, id: string): Promise<SettlementRecord> {
    return this.db.withTenant(tenantId, (client) => this.settlementDetail(client, id));
  }

  private async settlementDetail(client: PoolClient, id: string): Promise<SettlementRecord> {
    const s = await this.repo.findSettlement(client, id);
    if (!s) throw new NotFoundException('Settlement not found');
    const { approvalEntryId: _entry, ...rest } = s;
    return { ...rest, lines: await this.repo.settlementLines(client, id) };
  }

  /**
   * Approval posts the period's labour cost (Cost Allocation Engine: labour
   * is a real expense when payroll runs), dated the period's last day:
   *   Dr Salaries and wages   basic + minimum-wage top-up ± adjustments
   *   Dr Worker incentives    incentives
   *   Cr Advances to workers  recovered
   *   Cr Crate loss recoveries  crates recovered from a driver (V2)
   *   Cr Wages payable        net
   * A closed accounting period refuses it (the ledger's period lock).
   */
  approveSettlement(tenantId: string, userId: string, id: string, version: number): Promise<SettlementRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const s = await this.repo.findSettlement(client, id);
      if (!s) throw new NotFoundException('Settlement not found');
      if (s.status !== 'draft') throw new ConflictException(`Settlement #${s.settlementNumber} is ${s.status}, not a draft`);
      if (s.preparedBy === userId) throw new ForbiddenException('Someone other than the preparer has to approve a settlement');
      const lines = await this.repo.settlementLines(client, id);
      const sum = (kinds: string[]) => sumMoney(lines.filter((l) => kinds.includes(l.kind)).map((l) => l.amount));
      const wages = sum(['basic', 'minimum_wage_topup', 'adjustment']);
      const incentives = sum(['incentive']);
      const recovered = sumMoney(lines.filter((l) => l.kind === 'advance_recovery').map((l) => l.amount.replace('-', '')));
      const crates = sumMoney(lines.filter((l) => l.kind === 'crate_recovery').map((l) => l.amount.replace('-', '')));
      const { today, timezone } = await this.repo.today(client);
      const ledgerLines: LedgerLineInput[] = [
        toCents(wages) >= 0n ? { account: 'salaries_wages', debit: wages } : { account: 'salaries_wages', credit: fromCents(-toCents(wages)) },
        { account: 'incentives_expense', debit: incentives },
        { account: 'employee_advance', credit: recovered },
        { account: 'crate_recoveries', credit: crates },
        { account: 'wages_payable', credit: s.net },
      ];
      const entryId = await this.ledger.postSystemWithClient(client, {
        tenantId,
        entryType: 'payroll_accrued',
        sourceType: 'settlement',
        sourceId: id,
        occurredAt: await this.instant(client, timezone, today, s.periodEnd),
        memo: `Pay for ${s.employeeName}, ${s.periodStart} to ${s.periodEnd} (settlement #${s.settlementNumber})`,
        createdBy: userId,
        lines: ledgerLines,
      });
      const ok = await this.repo.transition(client, id, version, 'draft', {
        status: 'approved',
        approved_by: userId,
        approved_at: new Date(),
        approval_entry_id: entryId,
      });
      if (!ok) throw new ConflictException('This settlement was changed by someone else — reload and try again');
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'update', entityType: 'settlement', entityId: id, before: { status: 'draft' }, after: { status: 'approved', entryId } });
      return this.settlementDetail(client, id);
    });
  }

  /** Dr Wages payable / Cr bank or cash — the net handed over. Nothing to post when advances took it all. */
  paySettlement(tenantId: string, userId: string, id: string, dto: PaySettlementDto): Promise<SettlementRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const s = await this.repo.findSettlement(client, id);
      if (!s) throw new NotFoundException('Settlement not found');
      if (s.status !== 'approved') throw new ConflictException(`Settlement #${s.settlementNumber} is ${s.status} — only an approved one can be paid`);
      let entryId: string | null = null;
      if (toCents(s.net) > 0n) {
        entryId = await this.ledger.postSystemWithClient(client, {
          tenantId,
          entryType: 'payroll_paid',
          sourceType: 'settlement',
          sourceId: id,
          occurredAt: new Date(),
          memo: `Paid ${s.employeeName} — settlement #${s.settlementNumber}${dto.reference ? ` (${dto.reference.trim()})` : ''}`,
          createdBy: userId,
          lines: [
            { account: 'wages_payable', debit: s.net },
            { account: dto.paidFrom, credit: s.net },
          ],
        });
      }
      const ok = await this.repo.transition(client, id, dto.version, 'approved', {
        status: 'paid',
        paid_by: userId,
        paid_at: new Date(),
        paid_from: dto.paidFrom,
        payment_reference: clean(dto.reference),
        payment_entry_id: entryId,
      });
      if (!ok) throw new ConflictException('This settlement was changed by someone else — reload and try again');
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'update', entityType: 'settlement', entityId: id, before: { status: 'approved' }, after: { status: 'paid', paidFrom: dto.paidFrom, entryId } });
      return this.settlementDetail(client, id);
    });
  }

  /**
   * Voids a draft (nothing posted yet) or an approved, unpaid settlement
   * (its accrual is reversed, DE.4). Its work is released to be settled
   * again. A paid settlement can't be voided — the money has left; correct
   * it with an adjustment on the next one.
   */
  voidSettlement(tenantId: string, userId: string, id: string, dto: VoidSettlementDto): Promise<SettlementRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const s = await this.repo.findSettlement(client, id);
      if (!s) throw new NotFoundException('Settlement not found');
      if (s.status === 'paid') throw new ConflictException('A paid settlement can’t be voided — correct it with an adjustment on the next one');
      if (s.status === 'void') throw new ConflictException('Already void');
      let entryId: string | null = null;
      if (s.status === 'approved' && s.approvalEntryId) {
        const original = await client.query<{ account_code: string; debit: string; credit: string }>(
          'SELECT account_code, debit::text, credit::text FROM money.ledger_line WHERE entry_id = $1',
          [s.approvalEntryId],
        );
        entryId = await this.ledger.postManualWithClient(client, {
          tenantId,
          entryType: 'payroll_voided',
          sourceType: 'settlement',
          sourceId: id,
          reversesEntryId: s.approvalEntryId,
          occurredAt: new Date(),
          memo: `Settlement #${s.settlementNumber} voided: ${dto.reason.trim()}`,
          createdBy: userId,
          lines: original.rows.map((l) => ({ account: l.account_code, debit: l.credit, credit: l.debit })),
        });
      }
      const ok = await this.repo.transition(client, id, dto.version, s.status, {
        status: 'void',
        voided_by: userId,
        voided_at: new Date(),
        void_reason: dto.reason.trim(),
        void_entry_id: entryId,
      });
      if (!ok) throw new ConflictException('This settlement was changed by someone else — reload and try again');
      await this.repo.unlinkAssignments(client, id);
      await this.repo.unlinkTripIncentives(client, id);
      await this.repo.unlinkDriverRecoveries(client, id);
      await this.audit.record(client, { tenantId, actorUserId: userId, action: 'update', entityType: 'settlement', entityId: id, before: { status: s.status }, after: { status: 'void', reason: dto.reason.trim(), entryId } });
      return this.settlementDetail(client, id);
    });
  }

  // ---- Driver incentives (driver app D7) ----

  /** The owner's incentive rules, each with what it's a percentage of; every one off until saved. */
  getDriverIncentives(tenantId: string): Promise<DriverIncentiveSettings> {
    return this.db.withTenant(tenantId, async (client) => {
      const saved = await this.repo.driverIncentiveRules(client);
      return {
        version: saved.version,
        targetKmPerLitre: saved.targetKmPerLitre,
        nightFrom: saved.nightFrom,
        nightUntil: saved.nightUntil,
        rules: INCENTIVE_KINDS.map((kind) => {
          const rule = saved.rules.find((r) => r.kind === kind);
          return {
            kind,
            label: INCENTIVE_LABEL[kind],
            base: INCENTIVE_BASE[kind],
            enabled: rule?.enabled ?? false,
            percent: rule?.percent ?? SUGGESTED_PERCENT[kind],
            suggestedPercent: SUGGESTED_PERCENT[kind],
          };
        }),
        conditions: conditionsOf(saved.conditions),
      };
    });
  }

  saveDriverIncentives(tenantId: string, userId: string, dto: DriverIncentivesDto): Promise<DriverIncentiveSettings> {
    const kinds = new Set(dto.rules.map((r) => r.kind));
    if (kinds.size !== dto.rules.length) throw new BadRequestException('Each incentive once');
    // A vehicle may have its own target (fleet); the company's is for those without.
    if (dto.conditions) {
      const c = dto.conditions;
      if (c.mileageTiers && !tiersOf(c.mileageTiers)) throw new BadRequestException('Mileage slabs: each from a higher % than the one before');
      if (c.qualityBands && !bandsOf(c.qualityBands)) throw new BadRequestException('Quality bands: each up to a higher loss % than the one before');
      if (c.kpiPayout && !tiersOf(c.kpiPayout)) throw new BadRequestException('Performance bands: each from a higher score than the one before');
      if (c.kpiWeights && !weightsOf(c.kpiWeights)) throw new BadRequestException('Performance weights: whole numbers, 100 in all');
    }
    return this.db
      .withTenant(tenantId, async (client) => {
        const before = await this.repo.driverIncentiveRules(client);
        const ok = await this.repo.saveDriverIncentiveRules(client, tenantId, userId, dto.version, {
          targetKmPerLitre: dto.targetKmPerLitre === undefined || dto.targetKmPerLitre === null ? null : dto.targetKmPerLitre.toFixed(2),
          nightFrom: dto.nightFrom,
          nightUntil: dto.nightUntil,
          // Left out, the conditions stay as they were; so does each of V2's slabs and bands left out.
          conditions: dto.conditions ? mergedConditions(dto.conditions, before.conditions) : before.conditions,
          rules: dto.rules.map((r) => ({ kind: r.kind, enabled: r.enabled, percent: r.percent.toFixed(3) })),
        });
        if (!ok) throw new ConflictException('The incentive rules were changed by someone else — reload and try again');
        await this.audit.record(client, {
          tenantId,
          actorUserId: userId,
          action: before.version === 0 ? 'create' : 'update',
          entityType: 'driver_incentive_rules',
          entityId: tenantId,
          before: before as unknown as Record<string, unknown>,
          after: { ...dto } as unknown as Record<string, unknown>,
        });
      })
      .then(() => this.getDriverIncentives(tenantId));
  }

  /** One driver's incentive rules: their own where set, each beside the company's (the client, 12 Dec 2026). */
  getDriverOwnIncentives(tenantId: string, employeeId: string): Promise<DriverOwnIncentives> {
    return this.db.withTenant(tenantId, (client) => this.driverOwnIncentivesWithClient(client, employeeId));
  }

  private async driverOwnIncentivesWithClient(client: PoolClient, employeeId: string): Promise<DriverOwnIncentives> {
    if (!(await this.repo.employeeExists(client, employeeId))) throw new NotFoundException('Worker not found');
    const company = await this.repo.driverIncentiveRules(client);
    const own = await this.repo.driverOwnIncentiveRules(client, employeeId);
    return {
      employeeId,
      custom: own.length > 0,
      rules: INCENTIVE_KINDS.map((kind) => {
        const c = company.rules.find((r) => r.kind === kind);
        const companyEnabled = c?.enabled ?? false;
        const companyPercent = c?.percent ?? SUGGESTED_PERCENT[kind];
        const mine = own.find((r) => r.kind === kind);
        return {
          kind,
          label: INCENTIVE_LABEL[kind],
          base: INCENTIVE_BASE[kind],
          enabled: mine?.enabled ?? companyEnabled,
          percent: mine?.percent ?? companyPercent,
          companyEnabled,
          companyPercent,
        };
      }),
    };
  }

  /**
   * Saves a driver's own rules as a whole; an empty list puts them back on
   * the company's. Trips already closed keep what they were worked out with.
   */
  saveDriverOwnIncentives(tenantId: string, userId: string, employeeId: string, dto: DriverOwnIncentivesDto): Promise<DriverOwnIncentives> {
    const kinds = new Set(dto.rules.map((r) => r.kind));
    if (kinds.size !== dto.rules.length) throw new BadRequestException('Each incentive once');
    return this.db.withTenant(tenantId, async (client) => {
      const worker = await this.repo.employeeExists(client, employeeId);
      if (!worker) throw new NotFoundException('Worker not found');
      if (dto.rules.length > 0 && worker.role_type !== 'driver') throw new BadRequestException('Only a driver has incentive rules of their own');
      const before = await this.repo.driverOwnIncentiveRules(client, employeeId);
      const rules = dto.rules.map((r) => ({ kind: r.kind, enabled: r.enabled, percent: r.percent.toFixed(3) }));
      await this.repo.replaceDriverOwnIncentiveRules(client, tenantId, userId, employeeId, rules);
      await this.audit.record(client, {
        tenantId,
        actorUserId: userId,
        action: 'update',
        entityType: 'driver_incentive_override',
        entityId: employeeId,
        before: { rules: before },
        after: { rules },
      });
      return this.driverOwnIncentivesWithClient(client, employeeId);
    });
  }

  /** The rules as the engine reads them; for a driver, their own in place of the company's where set. */
  async incentiveRulesWithClient(client: PoolClient, employeeId?: string): Promise<IncentiveRules> {
    const saved = await this.repo.driverIncentiveRules(client);
    if (employeeId) {
      const own = await this.repo.driverOwnIncentiveRules(client, employeeId);
      if (own.length > 0) saved.rules = [...saved.rules.filter((r) => !own.some((o) => o.kind === r.kind)), ...own];
    }
    return {
      rules: saved.rules.filter((r): r is { kind: IncentiveKind; enabled: boolean; percent: string } => (INCENTIVE_KINDS as readonly string[]).includes(r.kind)),
      targetKmPerLitre: saved.targetKmPerLitre,
      nightFrom: saved.nightFrom,
      nightUntil: saved.nightUntil,
      conditions: conditionsOf(saved.conditions),
    };
  }

  /** The worker's fixed pay for a day, from the pay rate in force then; null when not paid by the day, month or hour. */
  async dayPayWithClient(client: PoolClient, employeeId: string, date: string): Promise<string | null> {
    return dayPayOf(inForceOn(await this.repo.ratesFor(client, employeeId), date), date);
  }

  /** A trip's incentives, worked out when the owner closes it — once; inside the close's transaction. */
  async recordTripIncentivesWithClient(
    client: PoolClient,
    tenantId: string,
    userId: string,
    trip: { id: string; employeeId: string; workDate: string },
    lines: IncentiveLine[],
  ): Promise<void> {
    await this.repo.insertTripIncentives(client, tenantId, userId, trip.id, trip.employeeId, trip.workDate, lines);
  }

  tripIncentivesWithClient(client: PoolClient, filter: { tripId?: string; employeeId?: string; from?: string; to?: string }): Promise<TripIncentiveRow[]> {
    return this.repo.tripIncentives(client, filter);
  }

  /**
   * A driver's fixed pay over days (My Earnings): what their pay rate gives
   * for the work they did, settled or not — no incentives, adjustments or
   * advances (those are the settlement's).
   */
  async fixedPay(tenantId: string, employeeId: string, from: string, to: string): Promise<string> {
    return this.db.withTenant(tenantId, async (client) => {
      const [worker] = await this.repo.workers(client, to, employeeId);
      if (!worker) return '0.00';
      const settings = await this.repo.settings(client);
      const work = await this.repo.workBetween(client, employeeId, from, to);
      const result = computeEarnings({
        periodStart: from,
        periodEnd: to,
        roleType: worker.roleType,
        skillCategory: worker.skillCategory,
        stateCode: worker.workStateCode ?? settings.defaultStateCode,
        joinedOn: worker.joinedOn,
        leftOn: worker.leftOn,
        rates: await this.repo.ratesFor(client, employeeId),
        work: work.map<WorkDay>((a) => ({ date: a.workDate, status: a.status as WorkDay['status'], kind: a.kind, hours: a.hours, units: a.units })),
        incentiveRules: [],
        minimumWages: [],
        minWagePolicy: 'warn',
        adjustments: [],
        advances: [],
        maxAdvanceRecovery: null,
      });
      return sumMoney(result.lines.filter((l) => l.kind === 'basic').map((l) => l.amount));
    });
  }

  /** A worker's own settlements, newest first, with their lines — never a draft. */
  async workerSettlements(tenantId: string, employeeId: string): Promise<SettlementRecord[]> {
    return this.db.withTenant(tenantId, async (client) => {
      const list = (await this.repo.settlements(client, null, employeeId, null, null)).filter((s) => s.status === 'approved' || s.status === 'paid');
      const out: SettlementRecord[] = [];
      for (const s of list.slice(0, 26)) out.push(await this.settlementDetail(client, s.id));
      return out;
    });
  }

  /** The driver says they received a paid settlement (driver app D7); again changes nothing. */
  acknowledgeReceipt(tenantId: string, userId: string, employeeId: string, settlementId: string): Promise<SettlementRecord> {
    return this.db.withTenant(tenantId, async (client) => {
      const s = await this.repo.findSettlement(client, settlementId);
      if (!s || s.employeeId !== employeeId) throw new NotFoundException('Settlement not found');
      if (s.status !== 'paid') throw new ConflictException(`Settlement #${s.settlementNumber} isn't paid yet`);
      const first = s.receivedAt === null;
      await this.repo.markReceived(client, settlementId, employeeId, userId);
      if (first) {
        await this.audit.record(client, { tenantId, actorUserId: userId, action: 'update', entityType: 'settlement', entityId: settlementId, before: { receivedAt: null }, after: { received: true } });
      }
      return this.settlementDetail(client, settlementId);
    });
  }

  /** Now, for today; otherwise noon on that date, tenant-local. */
  private async instant(client: PoolClient, timezone: string, today: string, date: string): Promise<Date> {
    if (date >= today) return new Date();
    const r = await client.query<{ at: Date }>(`SELECT ($1::date + time '12:00')::timestamp AT TIME ZONE $2 AS at`, [date, timezone]);
    return r.rows[0].at;
  }
}
