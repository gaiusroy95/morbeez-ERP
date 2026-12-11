// Driver app V1, Phase D7 — the incentive engine V1.18 and the driver's
// earnings (docs/redesign/driver-app-v1-plan.md; client spec §24–§25; the
// client's answers 7 and 8). The owner switches the ten incentives on, each
// a percentage of its base, with a km/l target; nothing is paid before.
// The dev driver (on a daily wage) runs a trip: a farm, a regular shop and a
// new customer, cash collected, a backhaul paid, a full tank with its bill.
// Before the close the trip's incentives are an estimate; when the owner
// closes it they're worked out from the trip's data and kept — each with its
// base, percentage and why. My Earnings shows fixed pay and each incentive;
// the week's settlement pays them; once paid, the driver says they got it.
// The owner app shows the rules and the trip's incentives. Runs last in the
// redesign chain.
const { API, BASE, DB_URL, PASSWORD, launchBrowser } = require('../lib/env');
const { Client } = require('pg');
const path = require('path');
const { randomUUID } = require('crypto');

const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ' — ' + detail : ''}`);

async function login(login) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, password: PASSWORD }) });
  return (await r.json()).accessToken;
}
function client(token) {
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const ok = async (method, path, body, headers) => {
    const r = await call(method, path, body, headers);
    if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const upload = async (path, photoType) => {
    const form = new FormData();
    form.append('photoType', photoType);
    const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
    form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
    const r = await fetch(`${API}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
    if (r.status >= 300) throw new Error(`upload ${path} -> ${r.status}`);
    return r.json();
  };
  return { raw: call, get: (p) => ok('GET', p), post: (p, b = {}, h) => ok('POST', p, b, h), put: (p, b) => ok('PUT', p, b), patch: (p, b) => ok('PATCH', p, b), upload };
}
const message = (r) => r.body?.error?.message ?? '';
const key = () => ({ 'idempotency-key': randomUUID() });
const pct = (amount, percent) => (Math.round(Number(amount) * Number(percent)) / 100).toFixed(2);

(async () => {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  try {
    const owner = client(await login('owner@dev.morbeez.local'));
    const accountant = client(await login('accountant@dev.morbeez.local'));
    const driver = client(await login('driver@dev.morbeez.local'));
    const customers = (await owner.get('/customers?pageSize=100')).items;
    const sagar = customers.find((c) => c.name === 'Hotel Sagar');
    const ramesh = (await owner.get('/farmers?pageSize=100')).items.find((f) => f.name === 'Ramesh Patil');
    const tomato = (await owner.get('/products?pageSize=100')).items.find((p) => p.name === 'Tomato');
    const van = (await owner.get('/vehicles?pageSize=100')).items.find((v) => v.registrationNumber === 'KA01D10001');
    const raju = (await owner.get('/workforce?pageSize=100')).items.find((w) => w.name === 'Raju Driver');
    if (!van || !raju) throw new Error('run the driver-app suites first (the dev driver and the van)');
    const rajuId = raju.employeeId ?? raju.id;
    let day = await driver.get('/logistics/trips/mine/day');
    const today = day.today;
    const monday = day.weekFrom;

    // ---- The owner's rules ----
    const before = await owner.get('/workforce/payroll/driver-incentives');
    check('every incentive off until the owner switches it on — each with what it is a percentage of', before.version === 0 && before.rules.length === 10 && before.rules.every((r) => !r.enabled) && /collected/.test(before.rules[0].base), JSON.stringify(before.rules.map((r) => `${r.kind}:${r.enabled}`)));
    const c0 = before.conditions;
    check(
      'the eligibility conditions start where the client confirmed the bases',
      c0?.minCollected === '0.00' && c0.minCrates === 1 && c0.dataQualityNeeds.km && c0.dataQualityNeeds.deliveryPhotos && c0.dataQualityNeeds.bills && c0.completionOnException === false,
      JSON.stringify(c0),
    );
    check(
      "V2's slabs and bands start where the client's policy put them — mileage 80/90/100/110% of target, quality loss 1/2/3%, the KPI weights 20/15/20/10/20/10/5, the score 70/80/90",
      JSON.stringify(c0.mileageTiers) === JSON.stringify([{ fromPct: 80, payoutPct: 50 }, { fromPct: 90, payoutPct: 75 }, { fromPct: 100, payoutPct: 100 }, { fromPct: 110, payoutPct: 125 }]) &&
        JSON.stringify(c0.qualityBands) === JSON.stringify([{ upToPct: 1, payoutPct: 100 }, { upToPct: 2, payoutPct: 75 }, { upToPct: 3, payoutPct: 50 }]) &&
        JSON.stringify(c0.kpiWeights) === JSON.stringify({ onTime: 20, collection: 15, stops: 20, crates: 10, quality: 20, data: 10, complaints: 5 }) &&
        JSON.stringify(c0.kpiPayout) === JSON.stringify([{ fromPct: 70, payoutPct: 50 }, { fromPct: 80, payoutPct: 75 }, { fromPct: 90, payoutPct: 100 }]) &&
        before.rules.find((r) => r.kind === 'mileage')?.suggestedPercent === '2.000',
      JSON.stringify({ tiers: c0.mileageTiers, bands: c0.qualityBands, w: c0.kpiWeights, p: c0.kpiPayout }),
    );
    const rules = before.rules.map((r) => ({ kind: r.kind, enabled: true, percent: Number(r.suggestedPercent) }));
    // The owner's own conditions: a collection incentive only from ₹1,000 collected.
    const conditions = { minCollected: 1000, minCrates: 1, dataQualityNeeds: { km: true, deliveryPhotos: true, bills: true }, completionOnException: false };
    const noCrates = await owner.raw('PUT', '/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00', conditions: { ...conditions, minCrates: 0 } });
    check('a condition out of range is refused', noCrates.status === 400, `${noCrates.status} ${message(noCrates)}`);
    const badWeights = await owner.raw('PUT', '/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00', conditions: { ...conditions, kpiWeights: { onTime: 20, collection: 15, stops: 20, crates: 10, quality: 20, data: 10, complaints: 0 } } });
    const badSlabs = await owner.raw('PUT', '/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00', conditions: { ...conditions, mileageTiers: [{ fromPct: 90, payoutPct: 75 }, { fromPct: 80, payoutPct: 50 }] } });
    check('KPI weights must make 100, and slabs must rise', badWeights.status === 400 && badSlabs.status === 400, `${message(badWeights)} | ${message(badSlabs)}`);
    const byDriver = await driver.raw('PUT', '/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00' });
    check('a driver sets none of it', byDriver.status === 403, String(byDriver.status));
    const saved = await owner.put('/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00', conditions });
    const stale = await owner.raw('PUT', '/workforce/payroll/driver-incentives', { version: 0, rules, targetKmPerLitre: 8.5, nightFrom: '21:00', nightUntil: '05:00' });
    check('the owner switches all ten on, with a ₹1,000 collection minimum — saved once, a stale save refused', saved.version === 1 && saved.rules.every((r) => r.enabled) && saved.targetKmPerLitre === '8.50' && saved.conditions?.minCollected === '1000.00' && stale.status === 409, `${saved.version} ${JSON.stringify(saved.conditions)} ${stale.status}`);
    const percent = Object.fromEntries(saved.rules.map((r) => [r.kind, r.percent]));

    // ---- The van's own mileage target (V2: each vehicle its own) ----
    const vanDetail = await owner.get(`/fleet/vehicles/${van.id}`);
    const targetVersion = vanDetail.mileageTarget?.version ?? 0;
    const byDriverTarget = await driver.raw('PUT', `/fleet/vehicles/${van.id}/mileage-target`, { version: targetVersion, expectedKmPerLitre: 12 });
    const minAbove = await owner.raw('PUT', `/fleet/vehicles/${van.id}/mileage-target`, { version: targetVersion, expectedKmPerLitre: 12, minimumKmPerLitre: 13 });
    const vanTarget = (await owner.put(`/fleet/vehicles/${van.id}/mileage-target`, { version: targetVersion, expectedKmPerLitre: 12, minimumKmPerLitre: 9 })).mileageTarget;
    check(
      "the van's own target: 12 km/l, nothing below 9, on the company's slabs — a driver can't set it, a minimum above the target is refused",
      byDriverTarget.status === 403 && minAbove.status === 400 && vanTarget.expectedKmPerLitre === '12.00' && vanTarget.minimumKmPerLitre === '9.00' && vanTarget.tiers === null,
      `${byDriverTarget.status} ${minAbove.status} ${JSON.stringify(vanTarget)}`,
    );

    // ---- The driver's daily wage ----
    const worker = await owner.get(`/workforce/workers/${rajuId}`);
    if (!(worker.currentRate?.payBasis === 'daily' && worker.currentRate.rate === '1200.00')) {
      await owner.post(`/workforce/workers/${rajuId}/pay-rates`, { payBasis: 'daily', rate: 1200, effectiveFrom: monday });
    }

    // ---- A trip: a farm, a regular shop, a new customer ----
    const newcomer = await owner.post('/customers', { name: 'D7 Corner Mess', contact: { phone: '+919800000051' }, place: 'Hunsur', creditLimit: 100000, paymentTermsDays: 0 });
    let po = await owner.post('/procurement/purchase-orders', { farmerId: ramesh.id, lines: [{ productId: tomato.id, expectedQuantity: 30, indicativePrice: 20 }] });
    po = await owner.post(`/procurement/purchase-orders/${po.id}/confirm`, { version: po.version });
    const pickup = await owner.post(`/procurement/purchase-orders/${po.id}/pickups`, {});
    const regular = await owner.post('/orders', { customerId: sagar.id, deliveryDate: today, creditTermDays: 0, confirm: true, lines: [{ productId: tomato.id, quantity: 20, unitPrice: 30 }] });
    const first = await owner.post('/orders', { customerId: newcomer.id, deliveryDate: today, creditTermDays: 0, confirm: true, lines: [{ productId: tomato.id, quantity: 5, unitPrice: 30 }] });
    let trip = await owner.post('/logistics/trips', { vehicleId: van.id, driverEmployeeId: rajuId, plannedDate: today, pickupIds: [pickup.id], orderIds: [regular.id, first.id] });
    await owner.post(`/logistics/trips/${trip.id}/publish`, { version: trip.version });
    const opening = Math.ceil(Number(day.lastOdometerKm ?? 0)) + 10;
    // The owner filled the tank before the trip; the driver fills it again on the road.
    await owner.post('/fleet/fuel', { vehicleId: van.id, filledOn: today, litres: 40, amount: 3700, odometerKm: opening, paidFrom: 'cash_on_hand' });
    trip = await driver.post(`/logistics/trips/${trip.id}/start`, { version: trip.version, openingKm: opening });
    const base = `/logistics/trips/${trip.id}`;
    const stops = await driver.get(`${base}/stops`);
    const farm = stops.find((s) => s.stopType === 'pickup');
    const shops = stops.filter((s) => s.stopType === 'delivery');
    const backhaul = await owner.post(`${base}/backhauls`, { pickupPlace: 'Hunsur', dropPlace: 'Gundlupet Base', rent: 3000 });
    await driver.post(`${base}/backhauls/${backhaul.id}/accept`);

    await driver.post(`${base}/stops/${farm.id}/complete-pickup`, { lines: [{ productId: tomato.id, outcome: 'accepted', netQuantity: 30 }] });
    await driver.post(`${base}/start-deliveries`);
    // Hotel Sagar takes 19 of its 20 kg: one came off the vehicle damaged.
    for (const shop of shops) {
      await driver.upload(`${base}/stops/${shop.id}/photos`, 'pod');
      const short = shop.party.id === sagar.id ? { lines: [{ orderLineId: regular.lines[0].id, deliveredQuantity: 19, shortReason: 'damaged', shortNote: 'Crushed in the crate' }] } : {};
      await driver.post(`${base}/stops/${shop.id}/complete-delivery`, { recipientName: 'Manager', allUnloaded: true, qrToken: shop.party.qrToken, ...short });
    }
    const sagarStop = shops.find((s) => s.party.id === sagar.id);
    const newStop = shops.find((s) => s.party.id === newcomer.id);
    await driver.post(`${base}/stops/${sagarStop.id}/collections`, { amount: 570, method: 'cash' }, key());
    await driver.post(`${base}/stops/${newStop.id}/collections`, { amount: 150, method: 'cash' }, key());
    const fillId = randomUUID();
    await driver.post(`${base}/expenses`, { id: fillId, category: 'fuel', amount: 2775, litres: 30, ratePerLitre: 92.5, odometerKm: opening + 300, fuelType: 'diesel', fullTank: true }, key());
    await driver.upload(`${base}/expenses/${fillId}/photos`, 'bill');
    for (const step of ['pickup_reached', 'loaded', 'drop_reached', 'completed']) {
      if (step === 'loaded') await driver.upload(`${base}/backhauls/${backhaul.id}/photos`, 'load');
      if (step === 'completed') await driver.upload(`${base}/backhauls/${backhaul.id}/photos`, 'drop');
      await driver.post(`${base}/backhauls/${backhaul.id}/steps`, { step });
    }
    await driver.post(`${base}/backhauls/${backhaul.id}/payment`, { method: 'cash', amount: 3000 });
    trip = await driver.post(`${base}/closing-km`, { closingKm: opening + 320 });

    // ---- Before the close: an estimate ----
    const estimate = await driver.get(`${base}/incentives`);
    const est = Object.fromEntries(estimate.lines.map((l) => [l.kind, l]));
    check(
      'before the close the trip’s incentives are an estimate — the backhaul’s worked out already; ₹720 collected is under the owner’s ₹1,000',
      estimate.final === false && est.backhaul?.amount === pct(3000, percent.backhaul) && est.collection?.amount === '0.00' && est.collection.detail === '₹720.00 collected — less than ₹1000.00' && est.completion?.detail === 'If the owner closes the trip as a pass',
      JSON.stringify(estimate.lines.map((l) => `${l.kind}:${l.amount}`)),
    );

    // ---- One driver's own rules (the client, 12 Dec 2026) ----
    {
      const own0 = await owner.get(`/workforce/workers/${rajuId}/incentives`);
      check(
        "a driver follows the company's rules until the owner customises them — each shown beside the company's",
        own0.custom === false && own0.rules.length === 10 && own0.rules.find((r) => r.kind === 'backhaul')?.percent === percent.backhaul && own0.rules.every((r) => r.enabled === r.companyEnabled),
        JSON.stringify(own0.rules.map((r) => `${r.kind}:${r.enabled}:${r.percent}`)),
      );
      const mine = own0.rules.map((r) => ({
        kind: r.kind,
        enabled: r.kind !== 'night_duty' && r.enabled,
        percent: r.kind === 'backhaul' ? 5 : Number(r.percent),
      }));
      const byDriver = await driver.raw('PUT', `/workforce/workers/${rajuId}/incentives`, { rules: mine });
      const other = (await owner.get('/workforce?pageSize=100')).items.find((w) => w.roleType !== 'driver');
      const notDriver = other ? await owner.raw('PUT', `/workforce/workers/${other.employeeId ?? other.id}/incentives`, { rules: mine }) : { status: 'no worker' };
      const twice = await owner.raw('PUT', `/workforce/workers/${rajuId}/incentives`, { rules: [mine[0], mine[0]] });
      check("only the owner customises them, only for a driver, each incentive once", byDriver.status === 403 && notDriver.status === 400 && twice.status === 400, `${byDriver.status} ${notDriver.status} ${twice.status}`);
      const own1 = await owner.put(`/workforce/workers/${rajuId}/incentives`, { rules: mine });
      const est1 = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
      check(
        "Raju's own rules — backhaul 5%, no night duty — and his trip is worked out with them",
        own1.custom === true && own1.rules.find((r) => r.kind === 'backhaul')?.percent === '5.000' && est1.backhaul?.amount === pct(3000, 5) && !est1.night_duty,
        `${est1.backhaul?.amount} night=${est1.night_duty?.amount}`,
      );
      const own2 = await owner.put(`/workforce/workers/${rajuId}/incentives`, { rules: [] });
      const est2 = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
      check("back on the company's rules: the trip with them again", own2.custom === false && est2.backhaul?.amount === pct(3000, percent.backhaul), String(est2.backhaul?.amount));

      // The client's screen: Add a worker, the role Driver, their own rules — on a phone.
      const browser = await launchBrowser();
      try {
        const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
        await page.goto(`${BASE}/login`);
        await page.fill('#login', 'owner@dev.morbeez.local');
        await page.fill('#password', PASSWORD);
        await page.click('button[type=submit]');
        await page.waitForURL((u) => !/\/login/.test(u.toString()));
        await page.goto(`${BASE}/workforce`);
        await page.getByRole('button', { name: 'Add a worker' }).click();
        const dlg = page.locator('dialog[open]');
        await dlg.getByLabel('Name').fill('Kiran Own Rules');
        await dlg.getByLabel('Role').selectOption('driver');
        await dlg.getByLabel(/Give them a login/).uncheck();
        await dlg.getByLabel('Incentive rules').selectOption('custom');
        await dlg.locator('.own-incentives li').first().waitFor();
        const rowsShown = await dlg.locator('.own-incentives li').count();
        await dlg.getByLabel('Backhaul incentive percentage').fill('4');
        await dlg.locator('.own-incentives li', { hasText: 'Night duty' }).locator('input[type=checkbox]').uncheck();
        const fits = await page.evaluate(() => window.innerWidth === 390 && document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('dialog[open] .own-incentives .percent-input')].every((i) => i.getBoundingClientRect().right <= window.innerWidth));
        const out = process.env.E2E_SCREENSHOTS;
        if (out) await dlg.screenshot({ path: path.join(out, 'own-incentives-add-driver.png') });
        await dlg.getByRole('button', { name: 'Add worker' }).click();
        await page.waitForFunction(() => /Rules of their own/.test(document.querySelector('.detail')?.textContent ?? ''));
        const kiran = (await owner.get('/workforce?pageSize=100')).items.find((w) => w.name === 'Kiran Own Rules');
        const kiranOwn = await owner.get(`/workforce/workers/${kiran.employeeId ?? kiran.id}/incentives`);
        const shown = (await page.locator('.detail').textContent()).replace(/\s+/g, ' ');
        check(
          'Add a worker, on a phone: the role Driver, "Customise for this driver" — the ten rules, saved as theirs and shown on their page',
          rowsShown === 10 && fits && kiranOwn.custom && kiranOwn.rules.find((r) => r.kind === 'backhaul')?.percent === '4.000' &&
            kiranOwn.rules.find((r) => r.kind === 'night_duty')?.enabled === false && /Backhaul incentive: 4%/.test(shown) && /Night duty: off/.test(shown),
          `rows=${rowsShown} fits=${fits} ${shown.slice(shown.indexOf('Incentive rules'), shown.indexOf('Incentive rules') + 200)}`,
        );
        if (out) await page.locator('.detail').screenshot({ path: path.join(out, 'own-incentives-driver-page.png') });

        // Basic pay (by the day or a monthly salary) + incentives, set in one place (the client, 12 Dec 2026).
        await page.locator('.detail').getByRole('button', { name: 'Basic pay & incentives' }).click();
        const pay = page.locator('dialog[open]');
        await pay.getByLabel('Paid').selectOption('monthly');
        await pay.getByLabel('Salary a month (INR)').fill('18000');
        const startsOn = await pay.getByLabel('Starts on').inputValue();
        await pay.locator('.own-incentives li').first().waitFor();
        const rulesKept = await pay.getByLabel('Backhaul incentive percentage').inputValue();
        await pay.getByLabel('Collection incentive percentage').fill('0.5');
        const payFits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('dialog[open] .own-incentives .percent-input')].every((i) => i.getBoundingClientRect().right <= window.innerWidth));
        if (out) await pay.screenshot({ path: path.join(out, 'pay-basic-plus-incentives.png') });
        await pay.getByRole('button', { name: 'Save' }).click();
        await pay.waitFor({ state: 'detached' });
        const kiranId = kiran.employeeId ?? kiran.id;
        const kiranPay = await owner.get(`/workforce/workers/${kiranId}`);
        const kiranRules = (await owner.get(`/workforce/workers/${kiranId}/incentives`)).rules;
        check(
          'Basic pay & incentives, on a phone: a monthly salary from today, and the incentives on top changed in the same place',
          kiranPay.currentRate?.payBasis === 'monthly' && Number(kiranPay.currentRate.rate) === 18000 && startsOn === today && rulesKept === '4' &&
            kiranRules.find((r) => r.kind === 'collection')?.percent === '0.500' && kiranRules.find((r) => r.kind === 'backhaul')?.percent === '4.000' && payFits,
          `${kiranPay.currentRate?.payBasis} ${kiranPay.currentRate?.rate} from=${startsOn} kept=${rulesKept} fits=${payFits}`,
        );
      } finally {
        await browser.close();
      }
    }

    // ---- The short delivery: who caused it ----
    let detail = await owner.get(`${base}/stops`);
    const shortfall = detail.flatMap((s) => s.delivery?.shortfalls ?? [])[0];
    check(
      'the short kilo shows on the trip — damaged and not yet judged, so it counts against the driver',
      shortfall?.delivered === '19.000' && shortfall.reason === 'damaged' && shortfall.fault === null && shortfall.countsAgainstDriver === true,
      JSON.stringify(shortfall),
    );
    const est2 = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
    const driverJudges = await driver.raw('POST', `${base}/shortfalls/${shortfall.id}/fault`, { fault: 'supplier' });
    const judged = await owner.post(`${base}/shortfalls/${shortfall.id}/fault`, { fault: 'supplier' });
    detail = await owner.get(`${base}/stops`);
    const after = detail.flatMap((s) => s.delivery?.shortfalls ?? [])[0];
    const est3 = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
    check(
      "the owner judges it the supplier's — no longer the driver's loss, the quality estimate rises; the driver can't judge it",
      driverJudges.status === 403 && judged.fault === 'supplier' && after.fault === 'supplier' && after.countsAgainstDriver === false && Number(est3.quality.base) > Number(est2.quality.base),
      `${driverJudges.status} ${est2.quality.detail} → ${est3.quality.detail}`,
    );

    // ---- Handover; the owner closes it ----
    trip = await driver.get(base);
    const handover = await driver.get(`${base}/handover`);
    trip = await driver.post(`${base}/complete`, { version: trip.version, cashDeclared: Number(handover.expected) });

    // The owner, on the trip page before closing it: each short delivery and who caused it.
    {
      const browser = await launchBrowser();
      try {
        const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
        await page.goto(`${BASE}/login`);
        await page.fill('#login', 'owner@dev.morbeez.local');
        await page.fill('#password', PASSWORD);
        await page.click('button[type=submit]');
        await page.waitForURL((u) => !/\/login/.test(u.toString()));
        await page.goto(`${BASE}/logistics?open=${trip.id}`);
        await page.waitForSelector('.shortfall-faults');
        const select = page.getByLabel('Who caused it: Tomato');
        const shownFault = await select.inputValue();
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        await select.selectOption('transport');
        await page.waitForFunction(() => document.querySelector('.shortfall-faults select')?.value === 'transport');
        let s = (await owner.get(`${base}/stops`)).flatMap((x) => x.delivery?.shortfalls ?? [])[0];
        check(
          "trip page, on a phone: the short kilo with who caused it — the owner's choice saved from the page",
          shownFault === 'supplier' && s.fault === 'transport' && s.countsAgainstDriver === true && fits,
          `${shownFault} → ${s.fault} fits=${fits}`,
        );
        const out = process.env.E2E_SCREENSHOTS;
        if (out) await page.locator('.shortfall-faults').screenshot({ path: path.join(out, 'v2-trip-shortfall-fault.png') });
        await owner.post(`${base}/shortfalls/${s.id}/fault`, { fault: 'supplier' });
        s = (await owner.get(`${base}/stops`)).flatMap((x) => x.delivery?.shortfalls ?? [])[0];
        if (s.fault !== 'supplier') throw new Error('could not set the fault back');
      } finally {
        await browser.close();
      }
    }
    const closed = await owner.post(`${base}/reconcile`, { version: trip.version, cashReturned: Number(handover.expected), exceptionNote: 'Checked on the phone' });
    const kept = await driver.get(`${base}/incentives`);
    const k = Object.fromEntries(kept.lines.map((l) => [l.kind, l]));
    const passed = closed.outcome === 'pass';
    check(
      'closed: worked out from the trip and kept — each with its base and why (the collection minimum not met, nothing for it)',
      kept.final === true &&
        k.collection.base === '0.00' && k.collection.amount === '0.00' && k.collection.detail === '₹720.00 collected — less than ₹1000.00' &&
        k.backhaul.base === '3000.00' && k.backhaul.amount === pct(3000, percent.backhaul) &&
        k.new_customer.base === '150.00' && k.new_customer.detail === '1 new customer(s), first delivery ₹150.00' &&
        /^Tomato .*% loss → \d+%/.test(k.quality.detail) && /of ₹720\.00 delivered$/.test(k.quality.detail) && Number(k.quality.base) > 0,
      JSON.stringify(kept.lines.map((l) => `${l.kind}:${l.base}×${l.percent}%=${l.amount}`)),
    );
    check(
      "mileage on the van's own target: 300 km on 30 L = 10 km/l, 83.3% of its 12 km/l → the 80% slab, 50% of the tank's ₹2,775 fuel",
      k.mileage.base === '1387.50' && k.mileage.amount === pct(1387.5, percent.mileage) && /10\.00 km\/l, 83\.3% of the 12\.00 target → 50% of ₹2775\.00 fuel/.test(k.mileage.detail),
      `${k.mileage.base} ${k.mileage.detail}`,
    );
    check(
      'performance: a weighted score out of 100 — collection, stops, quality, data and complaints; no timed orders or crates, so their weight goes to the rest',
      /^Score \d+(\.\d+)?\/100 \(Collection discipline .*Stops completed .*Product quality .*Data accuracy .*Customer complaints [\d.]+\)/.test(k.performance.detail) && !/On-time|Crate management/.test(k.performance.detail),
      k.performance.detail,
    );
    const lateJudge = await owner.raw('POST', `${base}/shortfalls/${shortfall.id}/fault`, { fault: 'transport' });
    const later = (await owner.put(`/fleet/vehicles/${van.id}/mileage-target`, { version: vanTarget.version, expectedKmPerLitre: 8 })).mileageTarget;
    const keptAgain = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
    check(
      "a closed trip keeps its incentives: changing the van's target later, or judging the shortfall again, changes nothing",
      lateJudge.status === 409 && later.expectedKmPerLitre === '8.00' && keptAgain.mileage.base === k.mileage.base && keptAgain.quality.base === k.quality.base,
      `${lateJudge.status} ${keptAgain.mileage.base}`,
    );
    check(
      "on the day's ₹1,200: records complete, and the close — a pass pays it, an exception doesn't",
      k.data_quality.base === '1200.00' && k.data_quality.amount === pct(1200, percent.data_quality) && k.completion.amount === (passed ? pct(1200, percent.completion) : '0.00'),
      `${closed.outcome} dq=${k.data_quality.amount} (${k.data_quality.detail}) c=${k.completion.amount}`,
    );
    check('no crates brought back, nothing for them', k.crates.amount === '0.00' && k.crates.detail === 'No crates brought back', k.crates.detail);
    const total = kept.lines.reduce((s, l) => s + Number(l.amount), 0).toFixed(2);
    check('…and the total adds up', kept.total === total, `${kept.total} ${total}`);
    const rows = (await db.query('SELECT count(*)::int AS n FROM workforce.trip_incentive WHERE trip_id = $1', [trip.id])).rows[0].n;
    check('kept once, one row an incentive', rows === 10, String(rows));

    // ---- Crates lost on the trip, recovered from the driver (V2: each customer's own rule) ----
    let crateTypes = await owner.get('/crates/types');
    if (!crateTypes.some((x) => x.code === 'D7C')) crateTypes = await owner.post('/crates/types', { code: 'D7C', name: 'D7 crate', replacementCost: 200 });
    const D7C = crateTypes.find((x) => x.code === 'D7C').id;
    await owner.post('/crates/movements', { kind: 'purchased', lines: [{ crateTypeId: D7C, quantity: 10 }], cost: 2000, paidFrom: 'bank', reference: 'D7 crates' });
    await owner.post('/crates/movements', { kind: 'loaded', tripId: trip.id, lines: [{ crateTypeId: D7C, quantity: 10 }] });
    await owner.post(`/crates/trips/${trip.id}/stops/${newStop.id}`, { lines: [{ crateTypeId: D7C, dropped: 4, collected: 0 }] });
    const mess = await owner.get(`/customers/${newcomer.id}`);
    const messRule = await owner.patch(`/customers/${newcomer.id}`, { version: mess.version, crateMissingRecovery: 150 });
    check(
      "the customer's crate rule: a missing crate of theirs recovers ₹150 from the driver; a damaged one, the crate's replacement cost",
      messRule.crateIncentive === true && messRule.crateMissingRecovery === '150.00' && messRule.crateDamageRecovery === null,
      JSON.stringify({ i: messRule.crateIncentive, m: messRule.crateMissingRecovery, d: messRule.crateDamageRecovery }),
    );
    const noCause = await owner.raw('POST', '/crates/losses/charge', { holderKind: 'customer', holderId: newcomer.id, crateTypeId: D7C, quantity: 2, recovery: 'driver', tripId: trip.id, reason: 'Not at the shop' });
    const noTrip = await owner.raw('POST', '/crates/losses/charge', { holderKind: 'customer', holderId: newcomer.id, crateTypeId: D7C, quantity: 2, recovery: 'driver', cause: 'missing', reason: 'Not at the shop' });
    check('recovering from the driver needs the trip and the cause — missing, or damaged by the driver', noCause.status === 400 && noTrip.status === 400, `${noCause.status} ${noTrip.status}`);
    await owner.post('/crates/losses/charge', { holderKind: 'customer', holderId: newcomer.id, crateTypeId: D7C, quantity: 2, recovery: 'driver', cause: 'missing', tripId: trip.id, reason: 'Two not at the shop after checking' });
    await owner.post('/crates/losses/charge', { holderKind: 'vehicle', holderId: van.id, crateTypeId: D7C, quantity: 1, recovery: 'driver', cause: 'damaged_by_driver', tripId: trip.id, reason: 'Dropped while loading' });
    await owner.post('/crates/losses', { holderKind: 'vehicle', holderId: van.id, crateTypeId: D7C, quantity: 1, recovery: 'absorbed', cause: 'damaged_before_delivery', tripId: trip.id, reason: 'Cracked at the farm' });
    await owner.post('/crates/movements', { kind: 'unloaded', vehicleId: van.id, tripId: trip.id, lines: [{ crateTypeId: D7C, quantity: 4 }] });
    const recovered = (await db.query('SELECT amount::text, description FROM workforce.driver_recovery WHERE trip_id = $1 ORDER BY amount DESC', [trip.id])).rows;
    check(
      "two crates missing at the shop at its ₹150, one the driver broke at the ₹200 replacement cost — one damaged before delivery isn't the driver's",
      recovered.length === 2 && recovered[0].amount === '300.00' && recovered[1].amount === '200.00' && /missing on trip/.test(recovered[0].description) && /damaged on trip/.test(recovered[1].description),
      JSON.stringify(recovered),
    );
    const losses = await owner.get('/crates/losses');
    const lossList = losses.items ?? losses;
    check(
      'the crate losses say who pays: recovered from the driver by name, or written off',
      lossList.filter((l) => l.recovery === 'driver' && l.driverName === raju.name).length === 2 && lossList.some((l) => l.cause === 'damaged_before_delivery' && l.recovery === 'absorbed'),
      JSON.stringify(lossList.slice(0, 4).map((l) => `${l.recovery}:${l.cause}:${l.driverName}`)),
    );
    const kptCrates = Object.fromEntries((await driver.get(`${base}/incentives`)).lines.map((l) => [l.kind, l]));
    check('the closed trip is untouched by losses recorded after it', kptCrates.performance.base === k.performance.base && kptCrates.crates.base === k.crates.base, kptCrates.performance.detail);

    // ---- My Earnings ----
    const earnings = await driver.get('/logistics/trips/mine/earnings?period=week');
    const line = (kind) => earnings.lines.find((l) => l.kind === kind);
    check(
      "My Earnings: the week's fixed pay and each incentive — calculated, never entered",
      Number(earnings.fixedPay) >= 1200 && earnings.lines.length === 10 && Number(line('backhaul').amount) >= Number(k.backhaul.amount) && earnings.total === (Number(earnings.fixedPay) + Number(earnings.incentives)).toFixed(2) && earnings.rules.length === 10,
      JSON.stringify({ fixed: earnings.fixedPay, inc: earnings.incentives, est: earnings.estimated, total: earnings.total }),
    );
    const badPeriod = await driver.raw('GET', '/logistics/trips/mine/earnings?period=year');
    check('today, this week or this month', badPeriod.status === 400, String(badPeriod.status));
    const ownerCannot = await driver.raw('GET', '/workforce/payroll/driver-incentives');
    check("the driver doesn't read the owner's rules — only what they earned", ownerCannot.status === 403, String(ownerCannot.status));

    // ---- The week's pay ----
    const preview = (await owner.get(`/workforce/earnings?from=${monday}&to=${today}`)).find((p) => p.employeeId === rajuId);
    const paid = (preview?.lines ?? []).filter((l) => l.kind === 'incentive' && l.description.includes(trip.number));
    check(
      "the week's pay carries the trip's incentives, each by name and trip",
      paid.some((l) => l.description === `Backhaul incentive — trip ${trip.number}` && l.amount === k.backhaul.amount) && paid.length === kept.lines.filter((l) => Number(l.amount) > 0).length,
      JSON.stringify(paid.map((l) => `${l.description}:${l.amount}`)),
    );
    const crateLines = (preview?.lines ?? []).filter((l) => l.kind === 'crate_recovery');
    check(
      "the week's pay deducts the crates recovered — ₹300 and ₹200, each saying why",
      crateLines.length === 2 && crateLines.map((l) => l.amount).sort().join(',') === '-200.00,-300.00' && crateLines.every((l) => l.description.startsWith('Crate recovery — ')),
      JSON.stringify(crateLines),
    );
    const [draft] = await owner.post('/workforce/settlements', { from: monday, to: today, employeeIds: [rajuId] });
    const recLinked = (await db.query('SELECT count(*)::int AS n FROM workforce.driver_recovery WHERE trip_id = $1 AND settlement_id = $2', [trip.id, draft.id])).rows[0].n;
    check('…and the settlement takes them, so they are recovered once', recLinked === 2, String(recLinked));
    const linked = (await db.query('SELECT count(*)::int AS n FROM workforce.trip_incentive WHERE trip_id = $1 AND settlement_id = $2', [trip.id, draft.id])).rows[0].n;
    check('drafted, the settlement takes them — they can’t be paid twice', linked === 10, String(linked));
    const notYet = await driver.raw('POST', `/logistics/trips/mine/settlements/${draft.id}/received`);
    const approved = await accountant.post(`/workforce/settlements/${draft.id}/approve`, { version: draft.version });
    const mineApproved = (await driver.get('/logistics/trips/mine/settlements')).find((s) => s.id === draft.id);
    check('the driver sees it once approved, with its lines — and can’t say "received" before it’s paid', mineApproved?.status === 'approved' && mineApproved.lines.some((l) => l.description.startsWith('Backhaul incentive')) && notYet.status === 409, `${mineApproved?.status} ${notYet.status}`);
    await accountant.post(`/workforce/settlements/${draft.id}/pay`, { version: approved.version, paidFrom: 'bank', reference: 'NEFT D7' });
    const received = await driver.post(`/logistics/trips/mine/settlements/${draft.id}/received`);
    const again = await driver.post(`/logistics/trips/mine/settlements/${draft.id}/received`);
    check('paid — the driver says they got it; saying it again changes nothing', received.status === 'paid' && !!received.receivedAt && again.receivedAt === received.receivedAt, `${received.status} ${received.receivedAt}`);
    const ownerView = await owner.get(`/workforce/settlements/${draft.id}`);
    check('the owner sees it was received', !!ownerView.receivedAt, String(ownerView.receivedAt));

    // ---- The owner app ----
    const browser = await launchBrowser();
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
      await page.goto(`${BASE}/login`);
      await page.fill('#login', 'owner@dev.morbeez.local');
      await page.fill('#password', PASSWORD);
      await page.click('button[type=submit]');
      await page.waitForURL((u) => !/\/login/.test(u.toString()));
      await page.goto(`${BASE}/settings`);
      await page.getByRole('button', { name: /Rates & rules/ }).click();
      await page.waitForSelector('.incentive-table');
      const ruleRows = await page.locator('.incentive-table tbody tr').count();
      const ticked = await page.locator('.incentive-table input[type=checkbox]:checked').count();
      check('Settings → Rates & rules: the ten incentives, each on with its percentage', ruleRows === 10 && ticked === 10, `${ruleRows} ${ticked}`);
      const minimum = await page.getByLabel('Collection: at least (₹) collected on the trip').inputValue();
      check('…and the eligibility conditions, as the owner saved them', (await page.getByRole('heading', { name: 'Eligibility conditions' }).count()) === 1 && minimum === '1000', minimum);
      const out = process.env.E2E_SCREENSHOTS;
      const v2Headings = ['Mileage slabs', 'Quality bands', 'Performance score'];
      const headingsShown = [];
      for (const h of v2Headings) if ((await page.getByText(h, { exact: true }).count()) > 0) headingsShown.push(h);
      const weightTotal = (await page.getByText(/Weights: \d+ of 100/).first().textContent()) ?? '';
      check("…with V2's mileage slabs, quality bands and the performance score's weights", headingsShown.length === 3 && /Weights: 100 of 100/.test(weightTotal), `${headingsShown.join(',')} | ${weightTotal.slice(0, 120)}`);
      if (out) await page.screenshot({ path: path.join(out, 'd7-owner-incentive-rules.png'), fullPage: true });
      await page.goto(`${BASE}/vehicles`);
      await page.getByText('KA01D10001').first().click();
      await page.getByRole('button', { name: 'Edit & record' }).click();
      await page.getByRole('button', { name: 'Mileage target' }).click();
      await page.waitForSelector('dialog[open]');
      const expectedShown = await page.getByLabel('Expected km per litre').inputValue();
      check("the van's page: its own mileage target, as the owner set it last", expectedShown === '8', expectedShown);
      if (out) await page.locator('dialog[open]').screenshot({ path: path.join(out, 'v2-vehicle-mileage-target.png') });
      await page.keyboard.press('Escape');
      await page.goto(`${BASE}/logistics?open=${trip.id}`);
      await page.waitForFunction(() => document.querySelector('.detail')?.textContent.includes("Driver's incentives"));
      const shown = (await page.locator('.detail').textContent()).replace(/\s+/g, ' ');
      check("the trip shows its driver's incentives", /Backhaul incentive/.test(shown) && /Mileage incentive/.test(shown) && /₹3000\.00 backhaul rent received/.test(shown), shown.slice(0, 400));
      if (out) await page.locator('.detail').screenshot({ path: path.join(out, 'd7-owner-trip-incentives.png') });
    } finally {
      await browser.close();
    }
  } finally {
    await db.end();
  }
  console.log(results.join('\n'));
  console.log(`\n${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed`);
  if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
})().catch((e) => {
  console.log(results.join('\n'));
  console.error('FAILED:', e.message);
  process.exit(1);
});
