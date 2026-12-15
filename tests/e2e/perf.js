'use strict';

// Manual-only local benchmark. Not matched by Playwright's test runner.
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const { release, tmpdir } = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '../..');
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
  cwd: root, encoding: 'utf8', windowsHide: true,
}));
const binary = path.join(metadata.target_directory, 'debug',
  process.platform === 'win32' ? 'rikaito.exe' : 'rikaito');

const elapsed = start => Math.round((performance.now() - start) * 10) / 10;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const requireOk = (condition, message) => { if (!condition) throw Error(message); };
function within(promise, description, ms = 20000) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('timed out: ' + description)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function options([scenario, value, extra]) {
  const idle = scenario === 'idle';
  const count = value == null ? (idle ? 3600 : 100) : Number(value);
  if (!['idle', 'text', 'png'].includes(scenario) || extra != null || !Number.isInteger(count) ||
      count < (idle ? 5 : 1) || count > (idle ? 14400 : 200)) {
    throw Error('Usage: node tests/e2e/perf.js idle [seconds=3600] | text|png [turns=100]');
  }
  return { scenario, count };
}

async function directorySize(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await directorySize(name);
      bytes += nested.bytes;
      files += nested.files;
    } else if (entry.isFile()) {
      bytes += (await fs.stat(name)).size;
      files++;
    }
  }
  return { bytes, files };
}

function memory(ids) {
  const pids = [...new Set(ids)].filter(id => Number.isInteger(id) && id > 0);
  const result = { processes: 0, rssBytes: 0, cpuSeconds: null };
  if (!pids.length) return result;
  if (process.platform === 'win32') {
    // The only interpolated values are positive numeric PIDs from our child processes.
    const prompt = '$p=@(Get-Process -Id ' + pids.join(',') +
      ' -ErrorAction SilentlyContinue); ConvertTo-Json -Compress -InputObject @($p|Select-Object Id,WorkingSet64,CPU)';
    const stdout = execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', prompt], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    const rows = JSON.parse(stdout);
    result.processes = rows.length;
    result.rssBytes = rows.reduce((sum, row) => sum + row.WorkingSet64, 0);
    result.cpuSeconds = rows.reduce((sum, row) => sum + row.CPU, 0);
  } else {
    // ps reports RSS in KiB. It can exit 1 if all requested processes have exited.
    let stdout;
    try {
      stdout = execFileSync('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 10000 });
    } catch (error) {
      if (error.status !== 1) throw error;
      stdout = error.stdout;
    }
    const rows = stdout.trim().split('\n').filter(Boolean);
    result.processes = rows.length;
    result.rssBytes = rows.reduce((sum, row) => sum + Number(row.trim().split(/\s+/)[1]) * 1024, 0);
  }
  return result;
}

class Run {
  constructor(reportPath, dataDir) {
    this.reportPath = reportPath;
    this.dataDir = dataDir;
    this.children = new Set();
    this.start = performance.now();
  }

  async log(event, detail = {}) {
    const record = { event, at: new Date().toISOString(), elapsedMs: elapsed(this.start), ...detail };
    const line = JSON.stringify(record);
    await fs.appendFile(this.reportPath, line + '\n');
    process.stdout.write(line + '\n');
  }

  spawn(command, args) {
    // Do not inherit the user's data directory, idle timeout or other rikaito settings.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.toUpperCase().startsWith('RIKAITO_')));
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.children.add(child);
    child.once('close', () => this.children.delete(child));
    return child;
  }

  async connect() {
    this.mcp = this.spawn(binary, ['--no-open', '--port', '0', '--data-dir', this.dataDir]);
    // Keep logs out of the JSON-RPC stream and out of the user-facing summary.
    this.mcp.stderr.resume();
    await once(this.mcp, 'spawn');
    this.lines = createInterface({ input: this.mcp.stdout })[Symbol.asyncIterator]();
    this.id = 0;
    const initial = await this.rpc('initialize', {
      protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'rikaito-manual-perf', version: '1' },
    });
    this.mcp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    this.version = initial.serverInfo.version;
  }

  async rpc(method, params) {
    const id = ++this.id;
    this.mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const line = await within(this.lines.next(), 'MCP ' + method);
    requireOk(!line.done, 'MCP stdout ended');
    const message = JSON.parse(line.value);
    requireOk(message.id === id && !message.error && !message.result?.isError, JSON.stringify(message));
    return message.result;
  }

  async call(name, args = {}) {
    const reply = await this.rpc('tools/call', { name, arguments: args });
    return JSON.parse(reply.content[0].text);
  }

  async present(title, bodyHtml) {
    return this.call('rikaito_present', {
      title, body_html: bodyHtml, questions: [{ id: 'answer', text: '計測回答' }],
    });
  }

  wait(turn) {
    const worker = this.spawn(turn.wait_executable, turn.wait_args);
    let stdout = '';
    let stderr = '';
    worker.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    worker.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    return new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('close', code => {
        if (code !== 0) reject(Error('wait exit ' + code + ': ' + stderr));
        else {
          try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
        }
      });
    });
  }

  async sample(label, page = this.page) {
    const proc = await this.browserCdp.send('SystemInfo.getProcessInfo');
    let js = null;
    if (page && !page.isClosed()) {
      const cdp = await this.context.newCDPSession(page);
      try {
        const { usedSize } = await cdp.send('Runtime.getHeapUsage');
        const { documents, nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
        js = { usedBytes: usedSize, documents, nodes, jsEventListeners };
      } finally {
        await cdp.detach();
      }
    }
    await this.log('sample', {
      label, mcp: memory([this.mcp.pid]), chromium: memory(proc.processInfo.map(p => p.id)),
      renderer: js, disk: await directorySize(this.dataDir),
    });
  }

  async ready(title) {
    await this.page.getByRole('heading', { name: title, exact: true }).waitFor();
    await this.page.locator('#body-content').waitFor();
    await this.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }

  async closeScreen() {
    await this.page.getByRole('button', { name: '対話を終了', exact: true }).click();
    await this.page.locator('#closed-banner').waitFor();
  }

  async clean() {
    try {
      await this.browser?.close();
    } finally {
      // Only our explicit children, including when the browser itself failed.
      for (const child of [...this.children]) {
        if (child.exitCode === null && !child.killed) {
          const closed = once(child, 'close');
          child.kill();
          await closed;
        }
      }
    }
  }
}

async function idle(run, seconds) {
  const title = '接続維持の測定';
  const started = performance.now();
  const turn = await run.present(title, '<p>接続を維持する計測用の本文です。</p>');
  await run.page.goto(turn.url);
  await run.ready(title);
  await run.page.locator('#connection-status.status-connected').waitFor();
  await run.log('paint', { turn: turn.turn_id, ms: elapsed(started) });
  // Hold both the user-facing SSE stream and the real CLI wait for the full interval.
  let waitFinished = false;
  const pending = run.wait(turn).then(
    value => { waitFinished = true; return { value }; },
    error => { waitFinished = true; return { error }; },
  );
  await run.page.evaluate(() => {
    const connection = document.getElementById('connection-status');
    window.rikaitoPerfDrops = 0;
    new MutationObserver(() => {
      if (!connection.classList.contains('status-connected')) window.rikaitoPerfDrops++;
    }).observe(connection, { attributes: true, attributeFilter: ['class'] });
  });
  const heldAt = performance.now();
  const verify = async label => {
    requireOk(!waitFinished, 'CLI wait ended during ' + label);
    const drops = await run.page.evaluate(() => window.rikaitoPerfDrops);
    requireOk(!drops && await run.page.locator('#connection-status.status-connected').count() === 1,
      'live SSE disconnected during ' + label + ' (observed drops: ' + drops + ')');
  };
  await run.sample('idle-start');
  for (let at = 300; at < seconds; at += 300) {
    await sleep(Math.max(0, heldAt + at * 1000 - performance.now()));
    await verify('idle sample at ' + at + 's');
    await run.sample('idle-' + at + 's');
  }
  await sleep(Math.max(0, heldAt + seconds * 1000 - performance.now()));
  await verify('end of idle');
  await run.sample('idle-before-reload');
  const heldMs = elapsed(heldAt);
  const reloading = performance.now();
  await run.page.reload();
  await run.ready(title);
  await run.page.locator('#connection-status.status-connected').waitFor();
  await run.log('reload', { heldMs, ms: elapsed(reloading) });
  const current = await run.call('rikaito_status');
  requireOk(current.active && current.session_id === turn.session_id && current.turn_id === turn.turn_id, 'reload replaced session or turn');
  requireOk(!waitFinished, 'CLI wait ended before the screen was closed');
  const ending = performance.now();
  await run.closeScreen();
  const { value: closed, error } = await within(pending, 'close result on the held wait');
  if (error) throw error;
  requireOk(closed.status === 'closed' && closed.turn_id === turn.turn_id && closed.reason === 'user_ended', 'unexpected closing wait response');
  await verifyServerClosed(run, turn);
  await run.log('close', { ms: elapsed(ending), turn: turn.turn_id, reason: closed.reason });
  await run.sample('closed-screen-still-open');
  await run.page.close();
  await run.sample('closed-pages', null);
  return { scenario: 'idle', failures: 0 };
}

const mib = 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const paintSettled = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function verifyServerClosed(run, turn) {
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const response = await fetch(turn.url, { signal: AbortSignal.timeout(400) });
      await response.body?.cancel();
    } catch (error) {
      // A timeout does not demonstrate the listener actually stopped.
      if (error.cause?.code === 'ECONNREFUSED') {
        const status = await run.call('rikaito_status');
        requireOk(!status.active && status.status === 'closed', 'MCP did not report closed');
        return elapsed(run.start);
      }
    }
    await sleep(80);
  }
  throw Error('loopback listener still reachable after close');
}

function screenBody(i) {
  const text = 'この文書は計測用です。候補の説明と、比較に必要な表示を合成データで確認します。';
  const sections = Array.from({ length: 6 }, (_, row) =>
    '<section><h3>比較項目 ' + (row + 1) + '</h3><p>' + text.repeat(4) + '</p></section>').join('');
  return '<h2>計測本文 ' + i + '</h2>' + sections +
    '<table><thead><tr><th>候補</th><th>値</th></tr></thead><tbody>' +
    Array.from({ length: 8 }, (_, row) => '<tr><td>案 ' + (row + 1) + '</td><td>' + (row + i) + '</td></tr>').join('') +
    '</tbody></table>';
}

async function pasteFixture(page, turnId) {
  const file = await page.locator('#note-input').evaluate(async (input, id) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#d9d9d9'; ctx.fillRect(0, 0, 1280, 720);
    for (let y = 80; y < 660; y += 48) {
      ctx.fillStyle = y % 96 === 80 ? '#ffffff' : '#eceef3';
      ctx.fillRect(24, y, 1220, 39);
    }
    let state = id;
    const sample = ctx.createImageData(320, 240);
    for (let p = 0; p < sample.data.length; p += 4) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      sample.data[p] = state >>> 24;
      sample.data[p + 1] = state >>> 16;
      sample.data[p + 2] = state >>> 8;
      sample.data[p + 3] = 255;
    }
    ctx.putImageData(sample, 860, 200);
    ctx.fillStyle = '#293050'; ctx.font = '24px sans-serif';
    ctx.fillText('Synthetic attachment - turn ' + id, 28, 54);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw Error('could not create PNG fixture');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await png.arrayBuffer()));
    const transfer = new DataTransfer();
    transfer.items.add(new File([png], 'synthetic-' + id + '.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer }));
    return { bytes: png.size, sha256: [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('') };
  }, turnId);
  requireOk(file.bytes > 10000 && file.bytes < 6 * mib, 'unexpected fixture PNG byte size');
  await page.locator('#image-editor').waitFor();
  return file;
}

async function history(run, entries, allImages, archive = null) {
  const begin = performance.now();
  let page;
  if (archive) {
    page = await run.context.newPage();
    await page.goto(archive.url);
  } else {
    const popup = run.page.waitForEvent('popup');
    await run.page.getByRole('link', { name: '履歴', exact: true }).click();
    page = await popup;
  }
  try {
    const link = page.locator('.history-session-link');
    await link.waitFor();
    const listMs = elapsed(begin);
    const started = performance.now();
    await link.click();
    const cards = page.locator('.history-content .history-turn');
    const last = entries.at(-1);
    const card = id => page.locator('.history-content .history-turn[data-turn-id="' + id + '"]');
    await card(last.id).locator('.history-answer-a').waitFor();
    await page.locator('#history-loading').waitFor({ state: 'hidden' });
    await paintSettled(page);
    const detailMs = elapsed(started);
    const actual = await cards.evaluateAll(nodes => nodes.map(node => ({
      id: Number(node.dataset.turnId), answer: node.querySelector('.history-answer-a')?.textContent,
      image: node.querySelector('.history-attachment img')?.getAttribute('src') ?? null,
    })));
    requireOk(actual.length === entries.length, 'history turn count mismatch');
    for (const [index, item] of actual.entries()) {
      const wanted = entries[index];
      requireOk(item.id === wanted.id && item.answer === wanted.answer, 'history answer mismatch ' + wanted.id);
      requireOk(wanted.png ? item.image?.endsWith('/turns/' + wanted.id + '/image') : item.image === null,
        'history attachment URL mismatch ' + wanted.id);
    }
    if (entries.length >= 2) {
      const previous = entries.at(-2).id;
      await card(last.id).getByRole('button', { name: 'Turn ' + previous + ' と比較', exact: true }).click();
      const compareIds = await page.locator('.compare-before, .compare-after')
        .evaluateAll(elements => elements.map(el => Number(el.dataset.turnId)));
      requireOk(compareIds.join(',') === [previous, last.id].join(','), 'incorrect history comparison pair');
      await page.getByRole('button', { name: '比較を終了', exact: true }).click();
      requireOk(await page.locator('.history-comparing').count() === 0, 'comparison did not close');
    }
    let decoded = 0;
    const imageStart = performance.now();
    for (const entry of allImages ? entries.filter(item => item.png) : []) {
      const image = card(entry.id).locator('.history-attachment img');
      await image.scrollIntoViewIfNeeded();
      await image.evaluate(el => el.decode());
      const url = new URL(await image.getAttribute('src'), page.url()).href;
      const response = await page.request.get(url);
      requireOk(response.ok() && hash(await response.body()) === entry.png.sha256,
        'history image checksum mismatch ' + entry.id);
      await response.dispose();
      decoded++;
    }
    await run.log('history', { turns: entries.length, listMs, detailMs, decoded,
      imageVerificationMs: decoded ? elapsed(imageStart) : null, archive: Boolean(archive),
      archiveServer: archive ? memory([archive.pid]) : null });
    await run.sample((archive ? 'archive-' : 'history-') + entries.length, page);
  } finally {
    await page.close();
    await run.page.bringToFront();
  }
}

async function archivedHistory(run, entries) {
  const child = run.spawn(binary, ['serve-history', '--port', '0', '--data-dir', run.dataDir]);
  child.stderr.resume();
  await once(child, 'spawn');
  const line = await within(createInterface({ input: child.stdout })[Symbol.asyncIterator]().next(),
    'standalone history URL');
  const url = line.value?.match(/http:\/\/127\.0\.0\.1:\d+\/sessions\b/)?.[0];
  requireOk(url, 'serve-history did not expose its local URL');
  await history(run, entries, true, { url, pid: child.pid });
  const closed = once(child, 'close');
  child.kill();
  await closed;
}

function quantiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = f => sorted[Math.max(0, Math.ceil(sorted.length * f) - 1)];
  return values.length ? { count: values.length, p50Ms: rank(0.50), p95Ms: rank(0.95), maxMs: rank(1) } : null;
}

async function active(run, scenario, turns) {
  const entries = [];
  const checkpoints = new Set([1, Math.ceil(turns / 2), turns]);
  let last;
  for (let i = 1; i <= turns; i++) {
    const title = '計測ターン ' + i;
    const begin = performance.now();
    const turn = await run.present(title, screenBody(i));
    requireOk(turn.turn_id === i && (!last || turn.session_id === last.session_id), 'unexpected live turn ' + i);
    if (!last) {
      await run.page.goto(turn.url);
      await run.page.locator('#connection-status.status-connected').waitFor();
    }
    await run.page.locator('#body-content').getByRole('heading', { name: '計測本文 ' + i, exact: true }).waitFor();
    await run.ready(title);
    const paintMs = elapsed(begin);
    const wait = run.wait(turn);
    wait.catch(() => {}); // The input step can fail before this promise is awaited.
    const finished = wait.then(reply => ({ reply, at: performance.now() }));
    finished.catch(() => {});
    const answer = 'synthetic-answer-' + i;
    const note = 'synthetic-note-' + i;
    await run.page.getByRole('textbox', { name: '計測回答', exact: true }).fill(answer);
    await run.page.locator('#note-input').fill(note);
    const png = scenario === 'png' && i % 10 === 0 ? await pasteFixture(run.page, i) : null;
    const button = run.page.locator('#submit-btn');
    await button.scrollIntoViewIfNeeded();
    requireOk(await button.isEnabled(), 'submit button was disabled');
    // Trigger the real form control, without counting Playwright pointer settling.
    const submitAt = performance.now();
    await button.evaluate(element => element.click());
    const { reply, at } = await within(finished, 'answer wait at turn ' + i, 30000);
    const deliveryMs = Math.round((at - submitAt) * 10) / 10;
    requireOk(reply.status === 'submitted' && reply.turn_id === i && reply.title === title &&
      reply.answers[0]?.id === 'answer' && reply.answers[0]?.answer === answer && reply.note === note,
    'CLI wait answer mismatch ' + i);
    if (png) {
      const relative = path.relative(run.dataDir, reply.image_path || '');
      requireOk(relative && !relative.startsWith('..') && !path.isAbsolute(relative) &&
        path.basename(relative) === 'reply-' + i + '.png', 'image path is not the synthetic turn file ' + i);
      requireOk(hash(await fs.readFile(reply.image_path)) === png.sha256, 'saved PNG checksum mismatch ' + i);
    } else {
      requireOk(reply.image_path == null, 'unexpected attachment ' + i);
    }
    entries.push({ id: i, answer, paintMs, deliveryMs, png });
    await run.log('turn', { id: i, paintMs, deliveryMs, pngBytes: png?.bytes ?? 0 });
    last = turn;
    if (checkpoints.has(i)) {
      await run.sample('live-' + i);
      await history(run, entries, i === turns);
    }
    if (i === Math.ceil(turns / 2)) {
      const reload = performance.now();
      await run.page.reload();
      await run.ready(title);
      await run.page.locator('#connection-status.status-connected').waitFor();
      const status = await run.call('rikaito_status');
      requireOk(status.active && status.session_id === turn.session_id && status.turn_id === i,
        'midpoint reload replaced the active turn');
      await run.log('reload', { turn: i, ms: elapsed(reload) });
    }
    if (i < turns) await sleep(150);
  }
  const closeStart = performance.now();
  await run.closeScreen();
  await verifyServerClosed(run, last);
  await run.log('close', { turn: last.turn_id, listenerClosedMs: elapsed(closeStart) });
  await run.sample('closed-screen-still-open');
  await archivedHistory(run, entries);
  await run.page.close();
  await run.sample('closed-pages', null);
  return {
    scenario, turns, images: entries.filter(entry => entry.png).length,
    coldPaintMs: entries[0].paintMs,
    warmPaint: quantiles(entries.slice(1).map(entry => entry.paintMs)),
    deliveryWithoutPng: quantiles(entries.filter(entry => !entry.png).map(entry => entry.deliveryMs)),
    deliveryWithPng: quantiles(entries.filter(entry => entry.png).map(entry => entry.deliveryMs)),
    failures: 0,
  };
}

async function main() {
  const { scenario, count } = options(process.argv.slice(2));
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), 'rikaito-perf-'));
  const reportPath = path.join(dataDir, 'report.jsonl');
  const run = new Run(reportPath, path.join(dataDir, 'data'));
  await fs.mkdir(run.dataDir);
  let outcome;
  try {
    await run.connect();
    run.browser = await chromium.launch({ headless: true, args: ['--disable-background-timer-throttling'] });
    run.browserCdp = await run.browser.newBrowserCDPSession();
    run.context = await run.browser.newContext({ viewport: { width: 1024, height: 768 } });
    run.context.setDefaultTimeout(12000);
    run.page = await run.context.newPage();
    await run.log('start', { scenario, count, reportPath, rikaito: run.version, chromium: run.browser.version(), node: process.version, platform: process.platform, osRelease: release() });
    outcome = scenario === 'idle' ? await idle(run, count) : await active(run, scenario, count);
  } finally {
    await run.clean();
  }
  await run.log('pass', outcome);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
