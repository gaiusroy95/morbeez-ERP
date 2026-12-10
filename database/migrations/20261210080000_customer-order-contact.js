/* eslint-disable camelcase */

// How a customer gives their order (the client, 10 Dec 2026: "Enable disable
// Ai call or whatsapp order prefer time. To which time need to call"):
//
// - AI calls on or off: trading_partners.customer.do_not_call, as it was
//   (20261110080000) — the form now shows it as a switch.
// - WhatsApp orders on or off (whatsapp_orders, on unless turned off — every
//   customer so far keeps having their messages read). Off: a message from
//   them is kept, shown on AI Orders as "WhatsApp orders are off", and not
//   read into an order suggestion (ai.inbound_message status 'whatsapp_off').
// - When to call them (call_time): AI Calling lists them in that order and
//   shows the time; no call is placed by itself.

exports.shorthands = undefined;

const CUSTOMER = { schema: 'trading_partners', name: 'customer' };
const INBOUND = { schema: 'ai', name: 'inbound_message' };

const MESSAGE_STATUSES = ['received', 'suggested', 'no_customer', 'no_order', 'not_text', 'failed'];
const READERS = ['sarvam', 'rules', 'claude'];
const list = (xs) => xs.map((x) => `'${x}'`).join(', ');

const inboundCheck = (statuses) => `channel IN ('whatsapp') AND status IN (${list(statuses)})
            AND (reader IS NULL OR reader IN (${list(READERS)}))
            AND (status = 'suggested') = (recommendation_id IS NOT NULL)
            AND length(body) <= 4096`;

exports.up = (pgm) => {
  pgm.addColumns(CUSTOMER, {
    whatsapp_orders: { type: 'boolean', notNull: true, default: true },
    call_time: { type: 'time' },
  });

  pgm.dropConstraint(INBOUND, 'inbound_message_valid');
  pgm.addConstraint(INBOUND, 'inbound_message_valid', { check: inboundCheck([...MESSAGE_STATUSES, 'whatsapp_off']) });
};

exports.down = (pgm) => {
  // A message left unread because WhatsApp orders were off reads as "not an order".
  // FORCE ROW LEVEL SECURITY would hide every row from a non-superuser owner, so it's lifted around the update.
  pgm.sql('ALTER TABLE ai.inbound_message NO FORCE ROW LEVEL SECURITY');
  pgm.sql(`UPDATE ai.inbound_message SET status = 'no_order' WHERE status = 'whatsapp_off'`);
  pgm.sql('ALTER TABLE ai.inbound_message FORCE ROW LEVEL SECURITY');
  pgm.dropConstraint(INBOUND, 'inbound_message_valid');
  pgm.addConstraint(INBOUND, 'inbound_message_valid', { check: inboundCheck(MESSAGE_STATUSES) });

  pgm.dropColumns(CUSTOMER, ['whatsapp_orders', 'call_time']);
};
