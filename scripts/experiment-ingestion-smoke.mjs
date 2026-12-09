import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { spawnOwnedProcess } from './lib/owned-process.mjs';
import { uiSmokeNetwork } from './lib/ui-smoke-network.mjs';

// Run after npm run build. The application uses its production bundles, real
// Web Workers and native Chromium IndexedDB; no application modules are mocked.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = path.join(root, 'artifacts');
const reportPath = path.join(artifacts, 'experiment-ingestion-smoke.json');
const previewPort = Number(process.env.RESINDB_EXPERIMENT_PREVIEW_PORT ?? 4179);
const debugPort = Number(process.env.RESINDB_EXPERIMENT_DEBUG_PORT ?? 9229);
const { host, healthUrl } = uiSmokeNetwork(previewPort);
if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) throw new Error('Invalid experiment Chromium debug port');
if (!existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('Build the application with npm run build before this smoke test');
const chromeBin = [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
].filter(Boolean).find(candidate => existsSync(candidate));
if (!chromeBin) throw new Error('No Chromium executable found; set CHROME_BIN');

mkdirSync(artifacts, { recursive: true });
const profile = mkdtempSync(path.join(tmpdir(), 'resindb-experiment-smoke-'));
const owned = [];
const pages = [];
let browser;
let mainPage;
let chromeStderr = '';
let previewStderr = '';
let currentStep = 'startup';
let stopping;
const startedAt = new Date().toISOString();
const started = performance.now();
const report = {
  schemaVersion: 1, status: 'running', startedAt,
  syntheticDataOnly: true,
  execution: { node: process.version, platform: process.platform, previewPort, debugPort, productionBuild: true, nativeIndexedDB: true },
  measurement: 'Wall-clock UI timings include input dispatch, production Worker execution, rendering and confirmation polling; they are not isolated database benchmarks.',
  steps: [], screenshots: [],
};
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const round = value => Math.round(value * 10) / 10;
const labels = {
  demo: ['加载合成示例', 'Load synthetic example'],
  paste: ['粘贴数据', 'Paste data'],
  parse: ['解析粘贴内容', 'Parse pasted data'],
  prepare: ['生成校验预览', 'Prepare validation preview'],
  save: ['确认保存实验批次', 'Save experiment batch'],
  publish: ['将合格记录送入科研分析', 'Send eligible records to analysis'],
  new: ['新接入', 'New ingestion'],
};

function record(name, evidence = {}) {
  currentStep = name;
  report.steps.push({ name, passed: true, ...evidence });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[experiment-ingestion] ${name}`);
}

async function waitHttp(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return response;
    } catch { /* Bounded process readiness wait, not a retry of application actions. */ }
    await sleep(125);
  }
  throw new Error(`Timed out waiting for process readiness: ${url}`);
}

class CdpSession {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.sequence = 0;
    this.pending = new Map();
    this.events = [];
    this.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const request = this.pending.get(message.id);
      if (request) {
        this.pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(JSON.stringify(message.error)));
        else request.resolve(message.result ?? {});
      } else this.events.push(message);
    });
    this.socket.addEventListener('close', () => {
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('Chromium session closed'));
      }
      this.pending.clear();
    });
  }

  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket opening timed out')), 15_000);
      this.socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP websocket connection failed')); }, { once: true });
    });
  }

  command(method, params = {}, timeoutMs = 45_000) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP command timed out: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  close() { this.socket.close(); }
}

async function evaluate(page, expression) {
  const result = await page.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result?.value;
}

async function waitFor(page, expression, description, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(page, expression)) return;
    await sleep(100);
  }
  const state = await evaluate(page, `({ title: document.title, text: (document.querySelector('[role="dialog"]')?.innerText ?? document.body.innerText).slice(0, 6000) })`);
  throw new Error(`Timed out waiting for ${description}: ${JSON.stringify(state)}`);
}

function buttonExpression(texts, scope = "document.querySelector('[role=dialog]')") {
  return `Array.from((${scope})?.querySelectorAll('button') ?? []).find(button => ${JSON.stringify(texts)}.includes(button.textContent.replace(/\\s+/g, ' ').trim()))`;
}

async function clickElement(page, expression, description) {
  await waitFor(page, `Boolean((${expression}) && !(${expression}).disabled)`, `${description} enabled`);
  await evaluate(page, `(${expression}).scrollIntoView({ block: 'center', inline: 'center' })`);
  let previous;
  let target;
  for (let attempt = 0; attempt < 80; attempt++) {
    target = await evaluate(page, `(() => {
      const element = ${expression};
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, width: rect.width, height: rect.height, usable: rect.width > 0 && rect.height > 0 && x > 0 && y > 0 && x < innerWidth && y < innerHeight && Boolean(hit && element.contains(hit)) };
    })()`);
    if (target?.usable && previous?.usable && Math.abs(target.x - previous.x) < 0.25 && Math.abs(target.y - previous.y) < 0.25) break;
    previous = target;
    await sleep(50);
  }
  if (!target?.usable) throw new Error(`Control is not reachable: ${description}: ${JSON.stringify(target)}`);
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', buttons: 0, clickCount: 1 });
}

const clickButton = (page, key) => clickElement(page, buttonExpression(labels[key]), key);
const savedExpression = `Array.from(document.querySelectorAll('[role="dialog"] h3')).some(element => ['实验批次已保存', 'Experiment batch saved'].includes(element.textContent.trim()))`;
const previewExpression = `Array.from(document.querySelectorAll('[role="dialog"] h3')).some(element => ['校验预览', 'Validation preview'].includes(element.textContent.trim()))`;

async function metrics(page, saved = false) {
  return evaluate(page, `(() => {
    const names = ${JSON.stringify(saved ? ['实验批次已保存', 'Experiment batch saved'] : ['校验预览', 'Validation preview'])};
    const section = Array.from(document.querySelectorAll('[role="dialog"] main section')).find(element => names.includes(element.querySelector('h3')?.textContent.trim()));
    if (!section) throw new Error('Metric section missing');
    return Object.fromEntries(Array.from(section.querySelectorAll('div.grid > div')).map(cell => [cell.querySelector('p')?.textContent.trim(), Number(cell.querySelector('p:last-child')?.textContent.replace(/,/g, ''))]));
  })()`);
}

async function capture(page, fileName, sectionNames) {
  if (sectionNames) await evaluate(page, `(() => {
    const section = Array.from(document.querySelectorAll('[role="dialog"] main section')).find(element => ${JSON.stringify(sectionNames)}.includes(element.querySelector('h3')?.textContent.trim()));
    section?.scrollIntoView({ block: 'start' });
  })()`);
  await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true }).then(result => {
    writeFileSync(path.join(artifacts, fileName), Buffer.from(result.data, 'base64'));
  });
  report.screenshots.push(`artifacts/${fileName}`);
}

function workerTargets() {
  const byId = new Map();
  for (const event of [...(browser?.events ?? []), ...pages.flatMap(page => page.events)]) {
    const info = event.params?.targetInfo;
    if (info?.type === 'worker' && /experimentIngestionWorker/.test(info.url)) byId.set(info.targetId, { id: info.targetId, url: info.url });
  }
  return [...byId.values()];
}

async function nativeSnapshot(page) {
  return evaluate(page, `(async () => {
    async function read(name, storeNames) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onupgradeneeded = () => { request.transaction.abort(); reject(new Error('Expected database is missing: ' + name)); };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      try {
        const transaction = db.transaction(storeNames, 'readonly');
        const completion = new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onerror = transaction.onabort = () => reject(transaction.error ?? new Error('Native read aborted')); });
        const values = await Promise.all(storeNames.map(store => new Promise((resolve, reject) => {
          const request = transaction.objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        })));
        await completion;
        return { stores: Array.from(db.objectStoreNames), ...Object.fromEntries(storeNames.map((name, index) => [name, values[index]])) };
      } finally { db.close(); }
    }
    const experiments = await read('resin-experiments-v1', ['observations', 'imports', 'sources']);
    const catalog = await read('resin-db-v3', ['products']);
    const projected = catalog.products.filter(product => product.id.startsWith('ht:'));
    return {
      stores: experiments.stores,
      observations: experiments.observations.length, imports: experiments.imports.length, sources: experiments.sources.length,
      valid: experiments.observations.filter(item => item.quantity.status === 'VALID').length,
      quarantined: experiments.observations.filter(item => item.quantity.status !== 'VALID').length,
      sourceTypes: [...new Set(experiments.observations.map(item => item.governance.sourceType))],
      receipts: experiments.imports.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10).map(item => ({ id: item.id, createdAt: item.createdAt, totalRows: item.totalRows, addedRows: item.addedRows, duplicateRows: item.duplicateRows, validRows: item.validRows, quarantinedRows: item.quarantinedRows, observationIds: item.observationIds.length, files: item.files.map(file => ({ name: file.name, sha256: file.sha256, byteLength: file.byteLength })) })),
      catalogCount: catalog.products.length,
      projected: projected.map(product => ({ id: product.id, sourceType: product.governance?.sourceType, recordStatus: product.governance?.recordStatus, isExperimental: product.isExperimental, properties: Object.keys(product.properties), tags: product.tags })),
    };
  })()`);
}

async function rawDemoSource(page) {
  return evaluate(page, `(async () => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open('resin-experiments-v1'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try { return await new Promise((resolve, reject) => { const request = db.transaction('sources', 'readonly').objectStore('sources').getAll(); request.onsuccess = () => resolve(request.result.find(source => source.name === 'synthetic-experiment-demo.csv').text); request.onerror = () => reject(request.error); }); }
    finally { db.close(); }
  })()`);
}

async function openDialog(page) {
  await clickElement(page, `document.querySelector('[data-testid="open-experiment-ingestion"]')`, 'high-throughput ingestion entry');
  await waitFor(page, `Boolean(document.querySelector('[role="dialog"] textarea') || Array.from(document.querySelectorAll('[role="dialog"] h2')).some(element => /高通量实验接入|High-throughput experiment ingestion/.test(element.textContent)))`, 'experiment modal');
  await waitFor(page, `(async () => (await indexedDB.databases()).some(database => database.name === 'resin-experiments-v1'))()`, 'native experiment database initialization');
  await waitFor(page, `!document.querySelector('[role="dialog"] aside [role="status"]')`, 'history load');
}

async function connectPage(targetId) {
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const target = targets.find(item => item.id === targetId);
  if (!target?.webSocketDebuggerUrl) throw new Error('New Chromium page target unavailable');
  const page = new CdpSession(target.webSocketDebuggerUrl);
  await page.open();
  pages.push(page);
  await Promise.all([page.command('Runtime.enable'), page.command('Page.enable'), page.command('Log.enable')]);
  // Dedicated workers can terminate before browser-level discovery announces
  // them. Attach without pausing at creation to observe their real lifetimes.
  await page.command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await page.command('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('resindb-tour-completed', 'true'); localStorage.setItem('resindb-language', 'zh'); localStorage.setItem('resindb-theme', 'light');` });
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1560, height: 1080, deviceScaleFactor: 1, mobile: false });
  return page;
}

async function login(page) {
  await page.command('Page.navigate', { url: healthUrl });
  await waitFor(page, `Array.from(document.querySelectorAll('button')).some(button => button.textContent.includes('Demo Admin'))`, 'demo role selection');
  await clickElement(page, `Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes('Demo Admin'))`, 'Demo Admin role');
  await waitFor(page, `document.querySelector('[data-testid="record-count"]')?.getAttribute('data-count') > 0 && Boolean(document.querySelector('[data-testid="open-experiment-ingestion"]'))`, 'authenticated material grid');
}

async function prepareDemo(page) {
  if (await evaluate(page, savedExpression)) await clickButton(page, 'new');
  await clickButton(page, 'demo');
  await waitFor(page, `Boolean(${buttonExpression(labels.prepare)}) && !(${buttonExpression(labels.prepare)}).disabled`, 'demo field mappings');
  await clickButton(page, 'prepare');
  await waitFor(page, `${previewExpression} && Boolean(${buttonExpression(labels.save)}) && !(${buttonExpression(labels.save)}).disabled`, 'eligible demo preview');
}

async function pasteAndPreview(page, text, expectedRows) {
  if (await evaluate(page, savedExpression)) await clickButton(page, 'new');
  if (!await evaluate(page, `Boolean(document.querySelector('[role="dialog"] textarea'))`)) await clickButton(page, 'paste');
  await evaluate(page, `(() => {
    const input = document.querySelector('[role="dialog"] textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const parsingStarted = performance.now();
  await clickButton(page, 'parse');
  await waitFor(page, `Boolean(${buttonExpression(labels.prepare)}) && !(${buttonExpression(labels.prepare)}).disabled && Array.from(document.querySelectorAll('[role="dialog"] [role="tab"]')).some(tab => tab.textContent.includes('pasted-experiments') && tab.textContent.replace(/,/g, '').includes(${JSON.stringify(String(expectedRows))}))`, 'pasted file mappings', 120_000);
  const parseMs = performance.now() - parsingStarted;
  await evaluate(page, `(() => {
    const select = document.querySelector('[role="dialog"] select[aria-label="数据来源声明"], [role="dialog"] select[aria-label="Source declaration"]');
    select.value = 'SYNTHETIC'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const validationStarted = performance.now();
  await clickButton(page, 'prepare');
  await waitFor(page, `${previewExpression} && !(${buttonExpression(labels.prepare)}).disabled`, 'worker validation and identity assessment', 150_000);
  return { parseMs: round(parseMs), validationMs: round(performance.now() - validationStarted), metrics: await metrics(page) };
}

async function saveBatch(page) {
  const before = performance.now();
  await clickButton(page, 'save');
  await waitFor(page, `${savedExpression} && Boolean(${buttonExpression(labels.publish)}) && !(${buttonExpression(labels.publish)}).disabled`, 'committed batch and archive readback', 120_000);
  return round(performance.now() - before);
}

function rowsEnvelope(batchId, count, valueOffset = 0) {
  return JSON.stringify({ schemaVersion: 1, sourceType: 'SYNTHETIC', rows: Array.from({ length: count }, (_item, index) => ({
    batchId, sampleId: `S-${String(index + 1).padStart(5, '0')}`, runId: 'RUN-01', replicate: 1,
    property: 'density', value: 900 + valueOffset + index % 50, unit: 'kg/m³', method: 'ISO 1183-1',
    temperature: '23 °C', instrumentId: 'SYNTHETIC-INSTRUMENT', gradeName: 'Synthetic ingestion test',
  })) });
}

function runtimeErrors() {
  return pages.flatMap((page, pageIndex) => page.events.filter(event =>
    event.method === 'Runtime.exceptionThrown'
    || (event.method === 'Runtime.consoleAPICalled' && event.params?.type === 'error')
    || (event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error'),
  ).map(event => ({ pageIndex, method: event.method, params: event.params })));
}

async function exercise() {
  const preview = spawnOwnedProcess(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', host, '--port', String(previewPort), '--strictPort'], {
    cwd: root, env: { ...process.env, NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  owned.push(preview);
  preview.child.stderr.on('data', chunk => { previewStderr = (previewStderr + chunk).slice(-12_000); });
  preview.child.on('error', error => { previewStderr += String(error); });
  const chrome = spawnOwnedProcess(chromeBin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-proxy-server', '--proxy-bypass-list=<-loopback>',
    '--hide-scrollbars', '--remote-allow-origins=*', '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--window-size=1560,1080', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  owned.push(chrome);
  chrome.child.stderr.on('data', chunk => { chromeStderr = (chromeStderr + chunk).slice(-12_000); });
  chrome.child.on('error', error => { chromeStderr += String(error); });
  await Promise.all([waitHttp(healthUrl), waitHttp(`http://127.0.0.1:${debugPort}/json/version`)]);
  const browserInfo = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
  report.execution.browser = browserInfo.Browser;
  browser = new CdpSession(browserInfo.webSocketDebuggerUrl);
  await browser.open();
  await browser.command('Target.setDiscoverTargets', { discover: true });
  const { targetId } = await browser.command('Target.createTarget', { url: 'about:blank' });
  mainPage = await connectPage(targetId);
  await login(mainPage);
  await openDialog(mainPage);
  const baseline = await nativeSnapshot(mainPage);
  assert.equal(baseline.observations, 0);
  assert.equal(baseline.imports, 0);
  assert.equal(baseline.sources, 0);
  assert.deepEqual(baseline.stores, ['imports', 'observations', 'sources']);
  record('opened-real-production-ingestion-dialog', { baseline });

  currentStep = 'synthetic-demo-preview';
  await prepareDemo(mainPage);
  const demoMetrics = await metrics(mainPage);
  assert.deepEqual(demoMetrics, { '输入行': 6, '可分析': 4, '隔离': 2, '重复': 0, '拒绝 / 冲突': 0 });
  assert.ok(workerTargets().length >= 2, 'Demo parsing and validation must use real worker targets');
  await capture(mainPage, 'experiment-preview-zh.png', ['校验预览']);
  record('synthetic-demo-preview', { metrics: demoMetrics, experimentWorkers: workerTargets().length });

  const demoSaveMs = await saveBatch(mainPage);
  let snapshot = await nativeSnapshot(mainPage);
  assert.equal(snapshot.observations, 6);
  assert.equal(snapshot.valid, 4);
  assert.equal(snapshot.quarantined, 2);
  assert.equal(snapshot.imports, 1);
  assert.equal(snapshot.sources, 1);
  assert.deepEqual(snapshot.sourceTypes, ['SYNTHETIC']);
  const demoText = await rawDemoSource(mainPage);
  assert.ok(demoText.includes('SYNTHETIC-HT-001'));
  await capture(mainPage, 'experiment-saved-zh.png', ['实验批次已保存']);
  record('demo-native-indexeddb-commit', { saveMs: demoSaveMs, snapshot });

  currentStep = 'reload-and-analysis-projection';
  await mainPage.command('Page.reload', { ignoreCache: true });
  await waitFor(mainPage, `Boolean(document.querySelector('[data-testid="open-experiment-ingestion"]'))`, 'authenticated reload');
  await openDialog(mainPage);
  await waitFor(mainPage, `document.querySelectorAll('[role="dialog"] aside button time').length === 1`, 'persisted import history');
  await clickElement(mainPage, `Array.from(document.querySelectorAll('[role="dialog"] aside button')).find(button => button.querySelector('time'))`, 'saved history entry');
  await waitFor(mainPage, `${savedExpression} && !(${buttonExpression(labels.publish)}).disabled`, 'restored archive');
  await clickElement(mainPage, `document.querySelector('[aria-label="刷新接入历史"]')`, 'refresh import history');
  await clickButton(mainPage, 'publish');
  await waitFor(mainPage, `document.querySelector('[role="dialog"]').innerText.includes('已确认 2 条分析记录。')`, 'confirmed analysis projection');
  snapshot = await nativeSnapshot(mainPage);
  assert.equal(snapshot.catalogCount, baseline.catalogCount + 2);
  assert.equal(snapshot.projected.length, 2);
  assert.ok(snapshot.projected.every(product => product.isExperimental && product.sourceType === 'SYNTHETIC' && product.recordStatus === 'SYNTHETIC'));
  assert.ok(snapshot.projected.every(product => product.properties.length === 2));
  record('refresh-restored-archive-and-projected-two-synthetic-products', { snapshot });

  currentStep = 'repeat-import';
  await prepareDemo(mainPage);
  assert.equal((await metrics(mainPage))['重复'], 6);
  await saveBatch(mainPage);
  const repeatedMetrics = await metrics(mainPage, true);
  assert.equal(repeatedMetrics['新增测量'], 0);
  assert.equal(repeatedMetrics['重复跳过'], 6);
  await clickButton(mainPage, 'publish');
  await waitFor(mainPage, `document.querySelector('[role="dialog"]').innerText.includes('已确认 2 条分析记录。')`, 'idempotent analysis projection');
  snapshot = await nativeSnapshot(mainPage);
  assert.equal(snapshot.observations, 6);
  assert.equal(snapshot.imports, 2);
  assert.equal(snapshot.sources, 1);
  assert.equal(snapshot.catalogCount, baseline.catalogCount + 2);
  record('repeat-import-and-projection-preserved-identities', { metrics: repeatedMetrics, snapshot });

  currentStep = 'changed-value-conflict';
  const changed = demoText.replace(',905,kg/m³,', ',906,kg/m³,');
  assert.notEqual(changed, demoText);
  const changedPreview = await pasteAndPreview(mainPage, changed, 6);
  assert.equal(changedPreview.metrics['拒绝 / 冲突'], 1);
  assert.equal(changedPreview.metrics['重复'], 5);
  assert.equal(await evaluate(mainPage, `(${buttonExpression(labels.save)}).disabled`), true);
  const unchanged = await nativeSnapshot(mainPage);
  assert.deepEqual([unchanged.observations, unchanged.imports, unchanged.sources], [6, 2, 1]);
  record('changed-value-blocked-before-save', { metrics: changedPreview.metrics });

  currentStep = 'native-transaction-abort';
  await pasteAndPreview(mainPage, rowsEnvelope('SYNTHETIC-ABORT-TEST', 1), 1);
  await evaluate(mainPage, `(() => {
    const original = IDBObjectStore.prototype.add;
    window.__experimentAbortTriggered = false;
    window.__restoreExperimentAdd = () => { IDBObjectStore.prototype.add = original; };
    IDBObjectStore.prototype.add = function (...args) {
      const request = Reflect.apply(original, this, args);
      if (this.transaction.db.name === 'resin-experiments-v1' && this.name === 'imports') {
        IDBObjectStore.prototype.add = original;
        const transaction = this.transaction;
        request.addEventListener('success', () => { window.__experimentAbortTriggered = true; transaction.abort(); }, { once: true });
      }
      return request;
    };
  })()`);
  await clickButton(mainPage, 'save');
  await waitFor(mainPage, `Boolean(document.querySelector('[role="dialog"] main > [role="alert"]')) && !(${buttonExpression(labels.save)}).disabled`, 'injected native transaction failure');
  assert.equal(await evaluate(mainPage, 'window.__experimentAbortTriggered'), true);
  assert.equal(await evaluate(mainPage, savedExpression), false);
  snapshot = await nativeSnapshot(mainPage);
  assert.deepEqual([snapshot.observations, snapshot.imports, snapshot.sources], [6, 2, 1]);
  const failureMessage = await evaluate(mainPage, `document.querySelector('[role="dialog"] main > [role="alert"]').textContent`);
  await evaluate(mainPage, 'window.__restoreExperimentAdd()');
  // This is an explicit recovery scenario after the deliberate fault, not a
  // retry loop hiding an unexpected application failure.
  await saveBatch(mainPage);
  snapshot = await nativeSnapshot(mainPage);
  assert.deepEqual([snapshot.observations, snapshot.imports, snapshot.sources], [7, 3, 2]);
  record('native-transaction-abort-rolled-back-all-stores-and-recovered', { faultInjection: 'Native imports.add request succeeded, then its real transaction was aborted before commit', failureMessage, snapshot });

  currentStep = 'two-tab-competing-commits';
  const beforeRace = snapshot;
  await pasteAndPreview(mainPage, rowsEnvelope('SYNTHETIC-CONCURRENT-TEST', 1, 0), 1);
  const competingTarget = await browser.command('Target.createTarget', { url: 'about:blank' });
  const secondPage = await connectPage(competingTarget.targetId);
  await login(secondPage);
  await openDialog(secondPage);
  await pasteAndPreview(secondPage, rowsEnvelope('SYNTHETIC-CONCURRENT-TEST', 1, 7), 1);
  await Promise.all([clickButton(mainPage, 'save'), clickButton(secondPage, 'save')]);
  const terminal = `${savedExpression} || (Boolean(document.querySelector('[role="dialog"] main > [role="alert"]')) && document.querySelector('[role="dialog"] main > [role="alert"]').textContent.includes('EXPERIMENT_IDENTITY_CONFLICT'))`;
  await Promise.all([waitFor(mainPage, terminal, 'first competing commit'), waitFor(secondPage, terminal, 'second competing commit')]);
  const outcomes = await Promise.all([mainPage, secondPage].map(page => evaluate(page, `({ saved: ${savedExpression}, error: document.querySelector('[role="dialog"] main > [role="alert"]')?.textContent ?? null })`)));
  assert.equal(outcomes.filter(outcome => outcome.saved).length, 1);
  assert.equal(outcomes.filter(outcome => outcome.error?.includes('EXPERIMENT_IDENTITY_CONFLICT')).length, 1);
  snapshot = await nativeSnapshot(mainPage);
  assert.equal(snapshot.observations, beforeRace.observations + 1);
  assert.equal(snapshot.imports, beforeRace.imports + 1);
  assert.equal(snapshot.sources, beforeRace.sources + 1);
  record('two-native-indexeddb-connections-serialized-conflicting-commits', { outcomes, snapshot });
  await browser.command('Target.closeTarget', { targetId: competingTarget.targetId });
  secondPage.close();

  currentStep = 'ten-thousand-observations';
  const beforeBulk = snapshot;
  const bulkText = rowsEnvelope('SYNTHETIC-10000-ROW-TEST', 10_000);
  const workerCountBefore = workerTargets().length;
  const bulkPreview = await pasteAndPreview(mainPage, bulkText, 10_000);
  assert.deepEqual(bulkPreview.metrics, { '输入行': 10_000, '可分析': 10_000, '隔离': 0, '重复': 0, '拒绝 / 冲突': 0 });
  const bulkSaveMs = await saveBatch(mainPage);
  const newWorkers = workerTargets().slice(workerCountBefore);
  assert.ok(newWorkers.length >= 2, 'Bulk parse and prepare must create actual production workers');
  snapshot = await nativeSnapshot(mainPage);
  assert.equal(snapshot.observations, beforeBulk.observations + 10_000);
  assert.equal(snapshot.imports, beforeBulk.imports + 1);
  assert.equal(snapshot.sources, beforeBulk.sources + 1);
  assert.equal(snapshot.catalogCount, baseline.catalogCount + 2);
  assert.deepEqual(snapshot.sourceTypes, ['SYNTHETIC']);
  assert.equal(snapshot.receipts[0].addedRows, 10_000);
  assert.equal(snapshot.receipts[0].observationIds, 10_000);
  const visibleRows = await evaluate(mainPage, `document.querySelectorAll('[role="dialog"] table tbody tr').length`);
  assert.equal(visibleRows, 50);
  await clickElement(mainPage, `document.querySelector('[aria-label="下一页测量记录"]')`, 'next observation page');
  await waitFor(mainPage, `document.querySelector('[role="dialog"]').innerText.includes('51–100 / 10,000')`, 'second observation page');
  await capture(mainPage, 'experiment-10000-saved-zh.png', ['实验批次已保存']);
  record('10000-real-worker-observations-committed-and-paginated', {
    rows: 10_000, inputBytes: Buffer.byteLength(bulkText), parseMs: bulkPreview.parseMs,
    validationMs: bulkPreview.validationMs, saveAndReadbackMs: bulkSaveMs,
    combinedMs: round(bulkPreview.parseMs + bulkPreview.validationMs + bulkSaveMs),
    realWorkerTargets: newWorkers, visibleRowsPerPage: visibleRows, snapshot,
  });

  currentStep = 'english-and-narrow-layout';
  await clickElement(mainPage, `document.querySelector('[aria-label="关闭高通量实验接入"]')`, 'close modal');
  await clickElement(mainPage, `document.querySelector('[data-testid="language-control"]')`, 'English language control');
  await waitFor(mainPage, `document.documentElement.lang === 'en'`, 'English language');
  await openDialog(mainPage);
  await waitFor(mainPage, savedExpression, 'English saved archive');
  await capture(mainPage, 'experiment-saved-en.png', ['Experiment batch saved']);
  await mainPage.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const narrow = await evaluate(mainPage, `(() => { const rect = document.querySelector('[role="dialog"]').getBoundingClientRect(); return { viewport: innerWidth, dialogLeft: rect.left, dialogRight: rect.right, documentWidth: document.documentElement.scrollWidth, heading: document.querySelector('[role="dialog"] h2').textContent }; })()`);
  assert.ok(narrow.dialogLeft >= 0 && narrow.dialogRight <= narrow.viewport + 1, 'Dialog must stay within narrow viewport');
  assert.ok(narrow.documentWidth <= narrow.viewport + 1, 'Tables must not cause document-level horizontal overflow');
  await capture(mainPage, 'experiment-narrow-en.png', ['Experiment batch saved']);
  record('english-and-390px-layout-rendered', { narrow });

  const errors = runtimeErrors();
  assert.deepEqual(errors, [], 'Browser console/runtime errors are not allowed');
  report.browserErrors = errors;
  report.experimentWorkerTargets = workerTargets();
  report.status = 'passed';
  report.finishedAt = new Date().toISOString();
  report.durationMs = round(performance.now() - started);
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`[experiment-ingestion] passed ${report.steps.length} checks; ${reportPath}`);
}

async function cleanup() {
  if (stopping) return stopping;
  stopping = (async () => {
    for (const page of pages) page.close();
    browser?.close();
    const results = await Promise.allSettled(owned.map(processHandle => processHandle.stop()));
    rmSync(profile, { recursive: true, force: true });
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) throw new Error(`Owned process cleanup failed: ${failed.map(result => String(result.reason)).join('; ')}`);
  })();
  return stopping;
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => {
  void cleanup().finally(() => process.exit(code));
});

let deadline;
try {
  await Promise.race([
    exercise(),
    new Promise((_resolve, reject) => { deadline = setTimeout(() => reject(new Error('Experiment UI smoke exceeded eight minutes')), 480_000); }),
  ]);
} catch (error) {
  report.status = 'failed';
  report.failedStep = currentStep;
  report.error = error instanceof Error ? error.stack : String(error);
  report.browserErrors = runtimeErrors();
  report.experimentWorkerTargets = workerTargets();
  report.previewStderr = previewStderr;
  report.chromiumStderr = chromeStderr;
  report.durationMs = round(performance.now() - started);
  if (mainPage) {
    report.lastVisibleText = await evaluate(mainPage, 'document.body.innerText.slice(0, 10000)').catch(() => null);
    await capture(mainPage, 'experiment-ingestion-failure.png').catch(() => undefined);
  }
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.error(`[experiment-ingestion] failed during ${currentStep}: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  await cleanup();
}
