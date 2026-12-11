// Loaders and pay in one window (the client, 12 Dec 2026):
// - the worker role Procurement becomes Loader;
// - a loader's pay: basic pay + so much a kg above a daily target weight,
//   worked out day by day from the kilos on their work; or per kg alone;
// - Add a worker sets the pay in the same window — for a driver, basic pay
//   and the incentives on top, the company's filled in to adjust.
// Runs after the workforce suites in the modules chain.
const { API, BASE, PASSWORD, launchBrowser } = require('../lib/env');
const path = require('path');

const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ' — ' + detail : ''}`);

async function login(login) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, password: PASSWORD }) });
  return (await r.json()).accessToken;
}
function client(token) {
  const raw = async (method, p, body) => {
    const r = await fetch(`${API}${p}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const ok = async (method, p, body) => {
    const r = await raw(method, p, body);
    if (r.status >= 300) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  return { raw, get: (p) => ok('GET', p), post: (p, b = {}) => ok('POST', p, b), put: (p, b) => ok('PUT', p, b) };
}

// A past fortnight, before anything is settled.
const FROM = '2026-11-02';
const TO = '2026-11-08';

(async () => {
  const owner = client(await login('owner@dev.morbeez.local'));

  // ---- The role ----
  const oldRole = await owner.raw('POST', '/workforce/workers', { name: 'Old Role Worker', roleType: 'procurement' });
  const loader = await owner.post('/workforce/workers', { name: 'Lakshman Loader', roleType: 'loader' });
  check('Loader is a worker role; Procurement no longer is', loader.roleType === 'loader' && oldRole.status === 400, `${loader.roleType} ${oldRole.status}`);

  // ---- Basic pay + so much a kg above a daily target ----
  const lid = loader.employeeId;
  const half = await owner.raw('POST', `/workforce/workers/${lid}/pay-rates`, { payBasis: 'daily', rate: 600, unitLabel: 'kg', targetUnits: 1000, effectiveFrom: FROM });
  const onPiece = await owner.raw('POST', `/workforce/workers/${lid}/pay-rates`, { payBasis: 'piece', rate: 1, unitLabel: 'kg', targetUnits: 1000, overTargetRate: 0.5, effectiveFrom: FROM });
  check('a daily target needs its rate above it, and goes with daily, monthly or hourly pay — not per kg', half.status === 400 && onPiece.status === 400, `${half.status} ${onPiece.status}`);
  const withTarget = await owner.post(`/workforce/workers/${lid}/pay-rates`, { payBasis: 'daily', rate: 600, unitLabel: 'kg', targetUnits: 1000, overTargetRate: 0.5, effectiveFrom: FROM });
  check(
    'saved: ₹600 a day, and ₹0.50 a kg above 1,000 kg a day',
    withTarget.currentRate?.payBasis === 'daily' && withTarget.currentRate.targetUnits === '1000.000' && withTarget.currentRate.overTargetRate === '0.50' && withTarget.currentRate.unitLabel === 'kg',
    JSON.stringify(withTarget.currentRate),
  );
  // 1,400 kg in two jobs, then 800 kg, then 1,250 kg: 400 + 250 kg over on two days; the short day doesn't offset them.
  for (const [workDate, units] of [['2026-11-03', 900], ['2026-11-03', 500], ['2026-11-04', 800], ['2026-11-05', 1250]]) {
    await owner.post('/workforce/assignments', { employeeId: lid, workDate, kind: 'loading', status: 'completed', units });
  }
  let preview = (await owner.get(`/workforce/earnings?from=${FROM}&to=${TO}`)).find((p) => p.employeeId === lid);
  const basic = preview?.lines.find((l) => l.kind === 'basic');
  const over = preview?.lines.find((l) => l.kind === 'incentive' && /Above the target/.test(l.description));
  check(
    'the week: basic pay for 3 days, and 650 kg above the target paid ₹325 — day by day',
    basic?.amount === '1800.00' && over?.amount === '325.00' && over.quantity === '650.000' && /Above the target of 1000 kg a day — 650 kg over, on 2 day\(s\)/.test(over.description),
    preview?.lines.map((l) => `${l.kind}:${l.amount}:${l.description}`).join(' | '),
  );

  // ---- Per kg alone ----
  const perKg = await owner.post('/workforce/workers', { name: 'Kishore PerKg', roleType: 'loader' });
  await owner.post(`/workforce/workers/${perKg.employeeId}/pay-rates`, { payBasis: 'piece', rate: 0.8, unitLabel: 'kg', effectiveFrom: FROM });
  await owner.post('/workforce/assignments', { employeeId: perKg.employeeId, workDate: '2026-11-03', kind: 'loading', status: 'completed', units: 1200 });
  preview = (await owner.get(`/workforce/earnings?from=${FROM}&to=${TO}`)).find((p) => p.employeeId === perKg.employeeId);
  const piece = preview?.lines.find((l) => l.kind === 'basic');
  check('per kg alone: 1,200 kg at ₹0.80 = ₹960', piece?.amount === '960.00' && /1200\.000 kg/.test(piece.description), `${piece?.amount} ${piece?.description}`);

  // ---- One window, on a phone ----
  const browser = await launchBrowser();
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
    await page.goto(`${BASE}/login`);
    await page.fill('#login', 'owner@dev.morbeez.local');
    await page.fill('#password', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForURL((u) => !/\/login/.test(u.toString()));
    await page.goto(`${BASE}/workforce`);
    const out = process.env.E2E_SCREENSHOTS;
    const fits = () =>
      page.evaluate(
        () =>
          window.innerWidth === 390 &&
          document.documentElement.scrollWidth <= window.innerWidth &&
          [...document.querySelectorAll('dialog[open] input, dialog[open] select')].every((i) => i.getBoundingClientRect().right <= window.innerWidth + 1),
      );

    // A loader: basic pay + so much a kg above a daily target.
    await page.getByRole('button', { name: 'Add a worker' }).click();
    let dlg = page.locator('dialog[open]');
    const roles = (await dlg.getByLabel('Role').locator('option').allTextContents()).map((s) => s.trim());
    await dlg.getByLabel('Name').fill('Lokesh Loader');
    await dlg.getByLabel('Role').selectOption('loader');
    await dlg.getByLabel('Paid').selectOption('daily');
    await dlg.getByLabel(/Basic pay a day/).fill('650');
    await dlg.getByLabel('+ so much a kg above a daily target weight').check();
    await dlg.getByLabel('Target a day (kg)').fill('1000');
    await dlg.getByLabel(/Per kg above it/).fill('0.5');
    const loaderFits = await fits();
    if (out) await dlg.screenshot({ path: path.join(out, 'loader-add-worker.png') });
    await dlg.getByRole('button', { name: 'Add worker' }).click();
    await page.waitForFunction(() => /Lokesh Loader/.test(document.querySelector('.detail')?.textContent ?? ''));
    await page.waitForFunction(() => /a kg above 1000 kg a day/.test(document.querySelector('.detail')?.textContent ?? ''));
    const shown = (await page.locator('.detail').textContent()).replace(/\s+/g, ' ');
    check(
      'Add a worker, on a phone: Loader in place of Procurement; ₹650 a day + ₹0.50 a kg above 1,000 kg a day, in the same window',
      roles.includes('Loader') && !roles.includes('Procurement') && loaderFits && /₹650(\.00)? a day \+ ₹0\.50 a kg above 1000 kg a day/.test(shown),
      `roles=${roles.join(',')} fits=${loaderFits} ${(shown.match(/₹650[^|]{0,60}/) ?? [''])[0]}`,
    );
    if (out) await page.locator('.detail').screenshot({ path: path.join(out, 'loader-page.png') });

    // A driver: basic pay and the incentives on top — the company's filled in, adjusted for them.
    await page.goto(`${BASE}/workforce`);
    await page.getByRole('button', { name: 'Add a worker' }).click();
    dlg = page.locator('dialog[open]');
    await dlg.getByLabel('Name').fill('Dinesh Driver');
    await dlg.getByLabel('Role').selectOption('driver');
    await dlg.getByLabel(/Give them a login/).uncheck();
    await dlg.getByLabel('Paid').selectOption('monthly');
    await dlg.getByLabel(/Salary a month/).fill('16000');
    await dlg.getByLabel('Incentive rules').selectOption('custom');
    await dlg.locator('.own-incentives li').first().waitFor();
    const companyFilled = await dlg.getByLabel('Backhaul incentive percentage').inputValue();
    // Here the company has every incentive off: switched on for this driver.
    await dlg.locator('.own-incentives li', { hasText: 'Backhaul incentive' }).locator('input[type=checkbox]').check();
    await dlg.getByLabel('Backhaul incentive percentage').fill('6');
    const driverFits = await fits();
    if (out) await dlg.screenshot({ path: path.join(out, 'driver-add-worker-one-window.png') });
    await dlg.getByRole('button', { name: 'Add worker' }).click();
    await page.waitForFunction(() => /Dinesh Driver/.test(document.querySelector('.detail')?.textContent ?? ''));
    const dinesh = (await owner.get('/workforce?pageSize=100')).items.find((w) => w.name === 'Dinesh Driver');
    const dineshId = dinesh.employeeId ?? dinesh.id;
    const detail = await owner.get(`/workforce/workers/${dineshId}`);
    const rules = (await owner.get(`/workforce/workers/${dineshId}/incentives`)).rules;
    check(
      'Add a worker, on a phone, for a driver: a ₹16,000 salary and their incentives in one window — the company’s filled in, adjusted',
      detail.currentRate?.payBasis === 'monthly' && Number(detail.currentRate.rate) === 16000 && companyFilled !== '' && rules.find((r) => r.kind === 'backhaul')?.percent === '6.000' && rules.find((r) => r.kind === 'backhaul')?.enabled === true && driverFits,
      `${detail.currentRate?.payBasis} ${detail.currentRate?.rate} company=${companyFilled} fits=${driverFits}`,
    );
  } finally {
    await browser.close();
  }

  console.log(results.join('\n'));
  console.log(`\n${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed`);
  if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
})().catch((e) => {
  console.log(results.join('\n'));
  console.error('FAILED:', e.message);
  process.exit(1);
});
