#!/usr/bin/env node
// Runs the end-to-end suites against a real API and owner app. The suites
// form chains: each suite builds on what the ones before it left (the
// driver's completed trips, the books closed through last month), so a chain
// always runs whole and in order, on a freshly reset database:
//
//   1. E2E_RESET_CMD  — empty database → migrations → dev seed → master data;
//      then the local Redis is emptied (rate-limit counters, reset-redis.js)
//   2. start the API  — E2E_API_CMD (as morbeez_app, so RLS applies), with
//      the chain's own settings (CHAIN_ENV) on top of the run's
//   3. the chain's suites, in order — each module's API suite, then its UI
//   4. stop the API
//
// The owner app is stateless and stays up for the whole run (E2E_WEB_CMD).
// A suite fails if it exits non-zero or prints a FAIL line.
//
//   node testing/e2e/run.js           # every chain
//   node testing/e2e/run.js finance   # just this one
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const { API, BASE } = require('./lib/env');

const CHAINS = {
  // Order is the order the modules were built in; later suites assume the
  // earlier ones' data. Add a new module's suites at the end.
  modules: [
    'owner-modules-e2e.js',
    'accounting-e2e.js', 'accounting-ui-e2e.js',
    'tax-e2e.js', 'tax-ui-e2e.js',
    'workforce-e2e.js', 'workforce-ui-e2e.js', 'loader-pay-e2e.js',
    'fleet-e2e.js', 'fleet-ui-e2e.js',
    'crates-e2e.js', 'crates-ui-e2e.js',
    'spot-e2e.js', 'spot-ui-e2e.js',
    'ai-e2e.js', 'ai-ui-e2e.js',
  ],
  // Backdates invoices and closes periods of its own — on a database of its own.
  finance: ['owner-modules-e2e.js', 'finance-e2e.js', 'redesign-home-e2e.js'],
  // Signs businesses up and ends a trial; needs nothing but the seed.
  signup: ['signup-trial-e2e.js'],
  // Driver money handover and owner trip closure; makes its own data.
  handover: ['trip-handover-e2e.js'],
  // Delegation, day-off mode, alerts and the driver PIN; makes its own data.
  delegation: ['delegation-e2e.js'],
  // Live chicken, eggs, pricing, finance charges and disputes; makes its own data.
  produce: ['chicken-eggs-finance-e2e.js'],
  // The user's language and each customer's; makes its own data.
  languages: ['languages-e2e.js'],
  // Worker details, documents and app logins by set-up link; makes its own businesses.
  staff: ['staff-access-e2e.js'],
  // Owner app redesign (docs/redesign): Home, Procurement, Delivery orders, Trips, Customers & Farmers, then the
  // driver app's stock by the kilo (D0), then Inventory, Collections, Finance and Profit, then the driver's day (D1)
  // the farmer stop (D2), delivery (D3), collections, return and handover (D4), backhaul (D5), then the owner's
  // Approvals, Reports, Settings, Profile, Workforce & Vehicles (Phase 7), then the driver's expenses, approvals,
  // trips and vehicle (D6), then the incentive engine and the driver's earnings (D7), then the driver–owner chat (D9),
  // then AI Orders, AI Pricing, AI Calling and driver phones' sync (Phase 8), then what the phone's offline queue
  // counts on from the server (D8), then the driver's requests and the FASTag (D10); runs on the seed, in this order.
  redesign: [
    'redesign-home-e2e.js',
    'redesign-procurement-e2e.js',
    'redesign-orders-e2e.js',
    'redesign-trips-e2e.js',
    'redesign-parties-e2e.js',
    'stock-by-the-kilo-e2e.js',
    'redesign-money-e2e.js',
    'driver-day-e2e.js',
    'farm-stop-e2e.js',
    'delivery-stop-e2e.js',
    'collections-return-e2e.js',
    'backhaul-e2e.js',
    'redesign-admin-e2e.js',
    'driver-records-e2e.js',
    'driver-earnings-e2e.js',
    'driver-chat-e2e.js',
    'redesign-ai-e2e.js',
    'field-hardening-e2e.js',
    'driver-requests-fastag-e2e.js',
    // Master Spec v3 P1: publish, the twelve close areas, access ending at the close, the §11 lifecycle, yesterday on Home.
    'trip-publish-e2e.js',
    // Last: one business can't see or touch the rows the suites above made.
    'tenant-isolation-e2e.js',
  ],
  // Master Spec v3 P6: credit notes, dispute settlement and catch-up, bad debts,
  // agent commission (no TDS), terms versions, farmer terms, Bill-to-Bill — and
  // the books even. A GST-registered business of its own; makes its own data.
  p6: ['finance-p6-e2e.js'],
  // Master Spec v3 P5: trip costs shared out as each trip closes (two pools),
  // the standard and variance, true cost and contribution at every level,
  // finance cost, backfill and AI Pricing. Makes its own data, on the seed.
  p5: ['costing-p5-e2e.js'],
  // Customer onboarding (the client, 20 Nov 2026): contact person, GPS
  // location as the map pin, landmark, shop front photo — API and the owner
  // app on a phone at the shop. Makes its own data, on the seed.
  onboarding: ['customer-onboarding-e2e.js', 'opening-balances-e2e.js'],
  // WhatsApp orders, Sarvam AI reading them, AI calls by Sarvam's voice agent —
  // against local stand-ins for Meta and Sarvam (CHAIN_ENV); makes its own data.
  integrations: ['integrations-e2e.js'],
};

// What a chain's API needs beyond the run's environment. The integrations
// chain points every outside service at the stand-in its suite starts on
// STANDIN (nothing leaves the machine), with test keys only.
const STANDIN = `http://127.0.0.1:${process.env.E2E_STANDIN_PORT || 3998}`;
const CHAIN_ENV = {
  integrations: {
    PUBLIC_API_URL: API,
    WHATSAPP_VERIFY_TOKEN: 'e2e-verify-token',
    WHATSAPP_APP_SECRET: 'e2e-app-secret-0123',
    WHATSAPP_ACCESS_TOKEN: 'e2e-access-token',
    WHATSAPP_API_BASE: `${STANDIN}/graph`,
    SARVAM_API_KEY: 'e2e-sarvam-key',
    SARVAM_API_BASE: `${STANDIN}/sarvam`,
    SARVAM_VOICE_API_KEY: 'e2e-sarvam-voice-key',
    SARVAM_ORG_ID: 'e2e-org',
    SARVAM_WORKSPACE_ID: 'e2e-workspace',
    SARVAM_VOICE_APP_ID: 'e2e-agent',
    SARVAM_VOICE_APP_VERSION: '3',
    SARVAM_VOICE_CONNECTION_ID: 'e2e-connection',
    SARVAM_VOICE_FROM_NUMBER: '+919800000090',
    SARVAM_VOICE_API_BASE: `${STANDIN}/sarvam-voice`,
    E2E_STANDIN_URL: STANDIN,
  },
};

const REPO = path.resolve(__dirname, '../..');
const RESET = process.env.E2E_RESET_CMD || `bash ${path.join(__dirname, 'reset-postgres.sh')}`;
const API_CMD = process.env.E2E_API_CMD || 'node apps/backend/dist/src/main.js';
const WEB_CMD = process.env.E2E_WEB_CMD || 'pnpm --filter @morbeez/owner-app exec next start -p 3001';

function sh(cmd) {
  const r = spawnSync(cmd, { cwd: REPO, shell: true, stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error(`"${cmd}" exited ${r.status}`);
}

function background(cmd, name, env = process.env) {
  const child = spawn(cmd, { cwd: REPO, shell: true, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  const tail = [];
  const keep = (d) => {
    tail.push(...d.toString().split('\n'));
    tail.splice(0, Math.max(0, tail.length - 40));
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.tail = () => `--- last output of ${name} ---\n${tail.join('\n')}`;
  return child;
}

function stop(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)]);
  else process.kill(-child.pid, 'SIGTERM');
}

async function waitFor(url, child, seconds = 90) {
  for (let i = 0; i < seconds; i++) {
    if (child.exitCode !== null) throw new Error(`${url} did not start\n${child.tail()}`);
    const ok = await fetch(url).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not answer within ${seconds}s\n${child.tail()}`);
}

function runSuite(file, env = process.env) {
  console.log(`\n== ${file}`);
  const r = spawnSync(process.execPath, [path.join(__dirname, 'suites', file)], { cwd: REPO, env, encoding: 'utf8' });
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  const failed = r.status !== 0 || /^(FAIL|FAILED)\b/m.test(r.stdout);
  const summary = r.stdout.match(/(\d+)\/(\d+) passed/);
  return { file, failed, summary: summary ? summary[0] : r.status === 0 ? 'no summary' : `exit ${r.status}` };
}

(async () => {
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((c) => !CHAINS[c]);
  if (unknown.length) throw new Error(`unknown chain(s): ${unknown.join(', ')}; known: ${Object.keys(CHAINS).join(', ')}`);
  const chains = wanted.length ? wanted : Object.keys(CHAINS);

  const web = background(WEB_CMD, 'owner app');
  const results = [];
  try {
    for (const c of chains) {
      console.log(`\n##### ${c}`);
      sh(RESET);
      sh(`node ${path.join(__dirname, 'reset-redis.js')}`);
      const env = { ...process.env, ...(CHAIN_ENV[c] ?? {}) };
      const api = background(API_CMD, 'API', env);
      try {
        await waitFor(`${API}/health`, api);
        await waitFor(`${BASE}/login`, web);
        for (const file of CHAINS[c]) results.push({ chain: c, ...runSuite(file, env) });
      } catch (err) {
        results.push({ chain: c, file: '(setup)', failed: true, summary: err.message });
      } finally {
        stop(api);
      }
    }
  } finally {
    stop(web);
  }

  console.log('\n===== summary');
  for (const r of results) console.log(`${r.failed ? 'FAIL' : 'ok  '}  ${r.chain.padEnd(8)} ${r.file.padEnd(24)} ${r.summary}`);
  process.exit(results.some((r) => r.failed) ? 1 : 0);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
