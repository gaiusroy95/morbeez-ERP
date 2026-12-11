import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { bandsOf, QualityLine, TripFacts } from '../../workforce/trip-incentives';

/** A trip's facts for its incentives, with who drove it, which vehicle, and the day. */
export type TripIncentiveFacts = Omit<TripFacts, 'outcome' | 'dayPay' | 'mileage' | 'vehicleTarget'> & {
  employeeId: string;
  vehicleId: string;
  workDate: string;
};

/**
 * What a trip did, read for the incentive engine (driver app D7; V2, the
 * client 11 Dec 2026): collected, backhaul rent, goods delivered, stops done,
 * crates brought back from customers whose returns earn it, new customers,
 * the hours on the road, whether its records are complete — and for quality
 * and the performance score: each product's loss, deliveries on time, cash
 * short at the close, crates lost, bills disputed. Read inside the caller's
 * transaction (at the close, after the reconciliation and the count's
 * write-off, so both are in it).
 */
@Injectable()
export class TripIncentivesRepository {
  async factsWithClient(client: PoolClient, tripId: string): Promise<TripIncentiveFacts | null> {
    const r = await client.query(
      `WITH tn AS (SELECT timezone FROM tenant.tenant WHERE id = current_tenant_id()),
       stops AS (SELECT * FROM fulfilment.trip_stop WHERE trip_id = $1),
       delivered AS (
         SELECT s.id AS stop_id, s.order_id, s.completed_at, o.customer_id, o.delivery_date, o.delivery_time FROM stops s
         JOIN commerce.customer_order o ON o.id = s.order_id
         WHERE s.stop_type = 'delivery' AND s.status = 'completed'),
       sales AS (
         SELECT d.*, COALESCE((SELECT SUM(i.amount) FROM money.invoice i WHERE i.order_id = d.order_id AND i.kind = 'sale'), 0) AS value
         FROM delivered d),
       -- A customer never delivered before this trip: their first delivery is on it.
       firsts AS (
         SELECT s.* FROM sales s WHERE NOT EXISTS (
           SELECT 1 FROM fulfilment.trip_stop s2 JOIN commerce.customer_order o2 ON o2.id = s2.order_id
           WHERE o2.customer_id = s.customer_id AND s2.stop_type = 'delivery' AND s2.status = 'completed'
             AND s2.trip_id <> $1 AND s2.completed_at < s.completed_at)),
       crate_moves AS (
         SELECT m.* FROM crates.movement m
         WHERE m.trip_id = $1 AND m.kind <> 'correction'
           AND NOT EXISTS (SELECT 1 FROM crates.movement r WHERE r.reverses_movement_id = m.id)),
       -- Brought back from a customer whose returns earn the crate incentive (their rule).
       back AS (
         SELECT m.quantity, ct.replacement_cost FROM crate_moves m
         JOIN crates.crate_type ct ON ct.id = m.crate_type_id
         JOIN trading_partners.customer cu ON cu.id = m.from_id
         WHERE m.from_kind = 'customer' AND cu.crate_incentive),
       -- Per product: what the vehicle carried, and what was lost of it on the way.
       carried AS (
         SELECT m.product_id, m.quantity AS handled, 0::numeric AS lost FROM stock.inventory_movement m
         WHERE m.trip_id = $1 AND m.movement_type = 'loaded'
         UNION ALL
         SELECT l.product_id, COALESCE(l.accepted_quantity, l.received_quantity), 0 FROM stops s JOIN commerce.lot l ON l.pickup_id = s.pickup_id
         WHERE s.stop_type = 'pickup' AND s.status = 'completed'
         UNION ALL
         -- Missing at the close's count, written off.
         SELECT m.product_id, 0, m.quantity FROM stock.inventory_movement m
         WHERE m.trip_id = $1 AND m.movement_type = 'shrinkage'
         UNION ALL
         -- Weight lost at the customer's scale, eggs broken.
         SELECT dm.product_id, 0, dm.loss_quantity FROM fulfilment.delivery_line_measure dm JOIN stops s ON s.id = dm.trip_stop_id
         UNION ALL
         -- Rejected for damage in transport or handling: the owner's verdict, else the driver's reason.
         SELECT ol.product_id, 0, sf.ordered_quantity - sf.delivered_quantity
         FROM fulfilment.delivery_shortfall sf JOIN stops s ON s.id = sf.trip_stop_id
         JOIN commerce.customer_order_line ol ON ol.id = sf.order_line_id
         WHERE COALESCE(sf.fault = 'transport', sf.reason = 'damaged')),
       goods AS (
         SELECT ol.product_id, SUM(ol.unit_price * COALESCE(ol.delivered_quantity, ol.quantity)) AS value
         FROM delivered d JOIN commerce.customer_order_line ol ON ol.order_id = d.order_id
         GROUP BY ol.product_id),
       quality AS (
         SELECT p.name AS product, SUM(c.handled)::numeric(14,3)::text AS handled, SUM(c.lost)::numeric(14,3)::text AS lost,
                COALESCE(MAX(g.value), 0)::numeric(14,2)::text AS value, p.quality_bands AS bands
         FROM carried c JOIN trading_partners.product p ON p.id = c.product_id
         LEFT JOIN goods g ON g.product_id = c.product_id
         GROUP BY p.id, p.name, p.quality_bands)
       SELECT t.driver_employee_id, t.vehicle_id,
         COALESCE(t.planned_date, (t.started_at AT TIME ZONE tn.timezone)::date, (t.created_at AT TIME ZONE tn.timezone)::date)::text AS work_date,
         (SELECT COALESCE(SUM(cc.amount), 0) FROM money.customer_collection cc JOIN stops s ON s.id = cc.trip_stop_id)::numeric(14,2)::text AS collected,
         (SELECT COALESCE(SUM(b.amount_received), 0) FROM fulfilment.backhaul b WHERE b.trip_id = $1 AND b.status = 'completed')::numeric(14,2)::text AS backhaul_received,
         (SELECT COALESCE(SUM(value), 0) FROM sales)::numeric(14,2)::text AS delivered_value,
         (SELECT count(*) FROM delivered)::int AS deliveries,
         (SELECT count(*) FROM stops)::int AS stops,
         (SELECT count(*) FROM stops WHERE status = 'skipped')::int AS skipped_stops,
         (SELECT COALESCE(SUM(quantity), 0) FROM back)::int AS crates_back,
         (SELECT COALESCE(SUM(quantity * replacement_cost), 0) FROM back)::numeric(14,2)::text AS crates_value,
         (SELECT count(DISTINCT customer_id) FROM firsts)::int AS new_customers,
         (SELECT COALESCE(SUM(value), 0) FROM firsts)::numeric(14,2)::text AS new_customer_value,
         to_char(t.started_at AT TIME ZONE tn.timezone, 'HH24:MI') AS started_at,
         to_char(COALESCE(t.returned_at, t.completed_at) AT TIME ZONE tn.timezone, 'HH24:MI') AS ended_at,
         COALESCE((COALESCE(t.returned_at, t.completed_at) AT TIME ZONE tn.timezone)::date > (t.started_at AT TIME ZONE tn.timezone)::date, false) AS overnight,
         t.opening_km IS NOT NULL AS has_opening_km,
         t.closing_km IS NOT NULL AS has_closing_km,
         (SELECT count(*) FROM delivered d WHERE NOT EXISTS (SELECT 1 FROM fulfilment.trip_stop_photo p WHERE p.trip_stop_id = d.stop_id))::int AS deliveries_without_photo,
         (SELECT count(*) FROM fulfilment.trip_expense e WHERE e.trip_id = $1)::int AS expenses,
         (SELECT count(*) FROM fulfilment.trip_expense e WHERE e.trip_id = $1
            AND NOT EXISTS (SELECT 1 FROM fulfilment.trip_expense_photo p WHERE p.expense_id = e.id))::int AS expenses_without_bill,
         (SELECT COALESCE(json_agg(q ORDER BY q.product), '[]'::json) FROM quality q) AS quality,
         (SELECT count(*) FROM delivered WHERE delivery_time IS NOT NULL)::int AS timed_deliveries,
         (SELECT count(*) FROM delivered d, tn z WHERE d.delivery_time IS NOT NULL
            AND ((d.completed_at AT TIME ZONE z.timezone)::date < COALESCE(d.delivery_date, (d.completed_at AT TIME ZONE z.timezone)::date)
              OR ((d.completed_at AT TIME ZONE z.timezone)::date = COALESCE(d.delivery_date, (d.completed_at AT TIME ZONE z.timezone)::date)
                  AND (d.completed_at AT TIME ZONE z.timezone)::time <= d.delivery_time)))::int AS on_time_deliveries,
         -- variance = what should have come back − what did: positive is short.
         (SELECT (rc.cash_returned + rc.variance)::numeric(14,2)::text FROM fulfilment.trip_reconciliation rc WHERE rc.trip_id = $1 ORDER BY rc.reconciled_at DESC LIMIT 1) AS cash_expected,
         (SELECT GREATEST(rc.variance, 0)::numeric(14,2)::text FROM fulfilment.trip_reconciliation rc WHERE rc.trip_id = $1 ORDER BY rc.reconciled_at DESC LIMIT 1) AS cash_short,
         (SELECT COALESCE(SUM(quantity), 0) FROM crate_moves WHERE kind IN ('loaded', 'collected'))::int AS crates_handled,
         -- Lost on the trip, less what's already recovered from the driver: not penalised twice.
         (SELECT COALESCE(SUM(m.quantity), 0) FROM crate_moves m WHERE m.kind = 'lost'
            AND NOT EXISTS (SELECT 1 FROM crates.crate_loss cl WHERE cl.movement_id = m.id AND cl.recovery = 'driver'))::int AS crates_lost,
         (SELECT count(*) FROM delivered d WHERE EXISTS (
            SELECT 1 FROM money.invoice i JOIN money.invoice_dispute dp ON dp.invoice_id = i.id
            WHERE i.order_id = d.order_id AND i.kind = 'sale' AND dp.status <> 'withdrawn'))::int AS disputed_deliveries
       FROM fulfilment.trip t CROSS JOIN tn
       WHERE t.id = $1`,
      [tripId],
    );
    const x = r.rows[0];
    if (!x) return null;
    const quality: QualityLine[] = (x.quality as { product: string; handled: string; lost: string; value: string; bands: unknown }[]).map((q) => ({
      product: q.product,
      handled: q.handled,
      lost: q.lost,
      value: q.value,
      bands: bandsOf(q.bands),
    }));
    return {
      employeeId: x.driver_employee_id,
      vehicleId: x.vehicle_id,
      workDate: x.work_date,
      collected: x.collected,
      backhaulReceived: x.backhaul_received,
      deliveredValue: x.delivered_value,
      deliveries: x.deliveries,
      stops: x.stops,
      skippedStops: x.skipped_stops,
      cratesBack: x.crates_back,
      cratesValue: x.crates_value,
      newCustomers: x.new_customers,
      newCustomerValue: x.new_customer_value,
      startedAt: x.started_at,
      endedAt: x.ended_at,
      overnight: x.overnight,
      hasOpeningKm: x.has_opening_km,
      hasClosingKm: x.has_closing_km,
      deliveriesWithoutPhoto: x.deliveries_without_photo,
      expenses: x.expenses,
      expensesWithoutBill: x.expenses_without_bill,
      quality,
      timedDeliveries: x.timed_deliveries,
      onTimeDeliveries: x.on_time_deliveries,
      cashExpected: x.cash_expected,
      cashShort: x.cash_short,
      cratesHandled: x.crates_handled,
      cratesLost: x.crates_lost,
      disputedDeliveries: x.disputed_deliveries,
    };
  }
}
