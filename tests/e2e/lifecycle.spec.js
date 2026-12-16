const { test: base, expect } = require('@playwright/test');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createInterface } = require('node:readline');

const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
  cwd: path.resolve(__dirname, '../..'), encoding: 'utf8',
}));
const binary = path.join(metadata.target_directory, 'debug',
  process.platform === 'win32' ? 'rikaito.exe' : 'rikaito');

const test = base.extend({
  persistence: [true, { option: true }],
  rikaito: async ({ persistence }, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'rikaito-e2e-'));
    const children = new Set();
    function track(child) {
      children.add(child);
      child.once('close', () => children.delete(child));
      return child;
    }
    try {
      async function start() {
        const server = track(spawn(binary, ['--no-open', '--port', '0', '--data-dir', persistence ? dir : 'off'],
          { stdio: ['pipe', 'pipe', 'inherit'] }));
        await once(server, 'spawn');
        const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
        let id = 0;
        async function request(method, params) {
          server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
          const line = await lines.next();
          expect(line.done, 'MCP stdout closed').toBe(false);
          const reply = JSON.parse(line.value);
          expect(reply).toMatchObject({ id, result: expect.any(Object) });
          return reply.result;
        }
        await request('initialize', {
          protocolVersion: '2025-03-26', capabilities: {},
          clientInfo: { name: 'rikaito-e2e', version: '1' },
        });
        server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
        async function call(name, args) {
          const result = await request('tools/call', { name, arguments: args });
          expect(result.isError, JSON.stringify(result)).toBe(false);
          return result.content[0].text;
        }
        return {
          call,
          async present(title, screen = {}) {
            return JSON.parse(await call('rikaito_present', {
              title, questions: [{ id: 'plan', text: '希望する案' }], ...screen,
            }));
          },
          wait(turn) {
            return new Promise((resolve, reject) => {
              track(execFile(turn.wait_executable, turn.wait_args, (error, stdout) => {
                if (error) reject(error);
                else resolve(stdout);
              }));
            }).then(JSON.parse);
          },
        };
      }
      async function serveHistory() {
        const server = track(spawn(binary, ['serve-history', '--port', '0', '--data-dir', dir],
          { stdio: ['ignore', 'pipe', 'inherit'] }));
        const lines = createInterface({ input: server.stdout });
        for await (const url of lines) return url;
        throw new Error('serve-history did not report a URL');
      }
      await use({ ...(await start()), start, serveHistory });
    } finally {
      await Promise.all([...children].map(child => {
        const closed = once(child, 'close');
        child.kill();
        return closed;
      }));
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  },
});

for (const persistence of [true, false]) {
  test.describe(persistence ? '保存あり' : '保存なし', () => {
    test.use({ persistence });
    test('ヘッダーのタイトルと操作・状態表示が狭い画面でも収まる', async ({ page, rikaito }) => {
      const first = await rikaito.present('初回');
      await page.goto(first.url);
      const title = '次のリリースに向けた設計案と検証結果の比較'.repeat(4);
      await rikaito.present(title, { body_html: '<p>本文</p>' });
      await expect(page.locator('#screen-title')).toHaveText(title);
      await expect(page.locator('.history-link-btn')).toHaveCount(persistence ? 1 : 0);
      await expect(page.locator('#turn-open')).toBeVisible({ visible: persistence });
      const controls = page.locator('.app-header :is(button, a):visible');
      await expect(controls).toHaveCount(persistence ? 6 : 4);

      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 720 });
        const boxes = await page.locator(
          '#screen-title, .header-actions > *, .status-strip-inner > :visible'
        ).evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()));
        const [heading, draw] = boxes;
        expect(heading.width, String(width)).toBeGreaterThanOrEqual(220);
        if (width >= 768) expect(heading.bottom).toBeGreaterThan(draw.top);
        for (const [i, box] of boxes.entries()) {
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(width);
          for (const other of boxes.slice(0, i)) {
            expect(box.left >= other.right || box.right <= other.left ||
              box.top >= other.bottom || box.bottom <= other.top).toBe(true);
          }
        }
        await controls.first().focus();
        for (let i = 1; i < await controls.count(); i++) {
          await page.keyboard.press('Tab');
          await expect(controls.nth(i)).toBeFocused();
        }
      }
    });
  });
}

test('テーマ切替が図・チャート・保存HTMLに反映され、履歴と対話で設定を共有する', async ({ page, rikaito }) => {
  const first = await rikaito.present('テーマ', {
    body_html: '<pre class="mermaid">flowchart TD\nA-->B</pre>' +
      '<pre class="chart">{"type":"bar","labels":["A"],"series":[{"name":"B","values":[1]}]}</pre>',
  });
  await page.goto(first.url);
  const toggle = page.locator('#theme-toggle-btn');
  const diagram = page.locator('.mermaid-diagram svg');
  const bar = page.locator('.chart-fill-0').first();
  await expect(diagram).toBeVisible();
  const darkId = await diagram.getAttribute('id');
  const darkFill = await bar.evaluate(el => getComputedStyle(el).fill);
  await toggle.click();
  await expect(toggle).toHaveText('☾');
  await expect(diagram).not.toHaveAttribute('id', darkId);
  await expect(bar).not.toHaveCSS('fill', darkFill);
  const download = page.waitForEvent('download');
  await page.locator('#export-btn').click();
  const saved = await readFile(await (await download).path(), 'utf8');
  expect(saved).toMatch(/<html [^>]*data-theme="light"/);
  expect(saved).toContain('mermaid-diagram');
  expect(saved).toContain('chart-svg');

  await page.goto(new URL('/sessions/' + first.session_id, first.url).href);
  await expect(toggle).toHaveText('☾');
  await expect(diagram).toHaveAttribute('id', /^h1-/);
  const lightId = await diagram.getAttribute('id');
  await toggle.click();
  await expect(diagram).not.toHaveAttribute('id', lightId);
  await expect(diagram).toHaveAttribute('id', /^h1-/);
  await expect(bar).toHaveCSS('fill', darkFill);
  await page.reload();
  await expect(toggle).toHaveText('☀');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('HTML保存の待ち時間にテーマを変えてもMermaidの配色を保持する', async ({ page, rikaito }, testInfo) => {
  const turn = await rikaito.present('保存時の配色', {
    body_html: '<pre class="mermaid">flowchart TD\nA-->B</pre>',
  });
  await page.goto(turn.url);
  const toggle = page.locator('#theme-toggle-btn');
  const exportButton = page.locator('#export-btn');
  const node = page.locator('.mermaid-diagram .node rect').first();
  await expect(node).toBeVisible();
  const fill = el => getComputedStyle(el).fill;
  const darkFill = await node.evaluate(fill);
  await toggle.click();
  await expect(node).not.toHaveCSS('fill', darkFill);
  const lightFill = await node.evaluate(fill);

  // Hold one real live redraw so the export must wait, as it does with a slow diagram.
  await page.evaluate(() => {
    const lib = window.mermaid;
    const render = lib.render;
    let resume;
    const pending = new Promise(resolve => { resume = resolve; });
    lib.render = async function (...args) {
      lib.render = render;
      window.resumeMermaidRedraw = resume;
      await pending;
      return render.apply(this, args);
    };
  });
  await toggle.click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  await page.waitForFunction(() => typeof window.resumeMermaidRedraw === 'function');

  const download = page.waitForEvent('download');
  try {
    await exportButton.click();
    await expect(exportButton).toBeDisabled();
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  } finally {
    await page.evaluate(() => window.resumeMermaidRedraw());
  }
  const file = testInfo.outputPath('saved-theme.html');
  await (await download).saveAs(file);
  await expect(node).toHaveCSS('fill', lightFill);

  await page.context().setOffline(true);
  const saved = await page.context().newPage();
  await saved.goto(pathToFileURL(file).href);
  await expect(saved.locator('script, link[rel="stylesheet"]')).toHaveCount(0);
  await expect(saved.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(saved.locator('.mermaid-diagram .node rect').first()).toHaveCSS('fill', darkFill);
});


async function drawToolbarRectangle(page) {
  const overlay = page.locator('.page-draw-overlay.is-editing');
  await expect(overlay).toBeVisible();
  const box = await overlay.boundingBox();
  const header = await page.locator('.app-header').boundingBox();
  const y = Math.max(0, box.y, header.y + header.height) + 12;
  await page.mouse.move(box.x + 16, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, y + 34);
  await page.mouse.up();
  await expect(overlay.locator('.draw-shape-core')).toHaveCount(1);
}

for (const width of [320, 1280]) {
  test('描き込みを残して戻る操作とコメントを書く操作を使い分けられる（幅' + width + '）', async ({ page, rikaito }) => {
    await page.setViewportSize({ width, height: 740 });
    const turn = await rikaito.present('描画ツールバーの出口', { body_html: '<p>説明のこの場所に線を引きます。</p>'.repeat(24) });
    await page.goto(turn.url);
    const draw = page.getByRole('button', { name: 'ページに描き込む', exact: true });
    const bar = page.locator('#page-draw-bar');
    const sheet = page.getByRole('dialog', { name: '本文への質問' });
    const requests = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (['/api/respond', '/api/comment'].includes(pathname)) requests.push(pathname);
    });

    await draw.click();
    await drawToolbarRectangle(page);
    for (const button of await bar.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(740);
    }

    const writeComment = bar.getByRole('button', { name: 'コメントを書く', exact: true });
    const returnToAnswer = bar.getByRole('button', { name: '残して回答に戻る', exact: true });
    await writeComment.click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('ページへの描き込み', { exact: true })).toBeVisible();
    expect(requests).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(bar).toBeVisible();
    await expect(page.locator('.page-draw-overlay.is-editing .draw-shape-core')).toHaveCount(1);
    await writeComment.click();
    await expect(sheet).toBeVisible();
    await page.mouse.click(4, 4); // Backdrop, not content in the bottom sheet.
    await expect(sheet).toBeHidden();
    await expect(bar).toBeVisible();
    await expect(page.locator('.page-draw-overlay.is-editing .draw-shape-core')).toHaveCount(1);

    await returnToAnswer.click();
    await expect(bar).toBeHidden();
    await expect(sheet).toBeHidden();
    await expect(draw).toBeFocused();
    expect(requests).toEqual([]);
    await page.getByRole('textbox', { name: '希望する案' }).fill('描き込みを全体回答に添える');
    const [result] = await Promise.all([
      rikaito.wait(turn),
      page.getByRole('button', { name: '回答を送信', exact: true }).click(),
    ]);
    expect(result).toMatchObject({
      status: 'submitted',
      answers: [{ answer: '描き込みを全体回答に添える' }],
      page_drawing: { shapes: [{ kind: 'rect' }] },
    });
    expect(requests).toEqual(['/api/respond']);
  });
}

test('描画中の Esc は下書きを残してフォーカスと元のスクロール位置を戻す', async ({ page, rikaito }) => {
  const turn = await rikaito.present('キーボードとスクロール', { body_html: '<p>スクロールを確認します。</p>'.repeat(40) });
  await page.goto(turn.url);
  const draw = page.getByRole('button', { name: 'ページに描き込む', exact: true });
  const bar = page.locator('#page-draw-bar');
  await expect(draw).toBeEnabled();
  await draw.focus();
  await page.evaluate(() => window.scrollTo(0, 210));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(210);
  await page.keyboard.press('Enter');
  await expect(bar).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/page-drawing-active/);
  await drawToolbarRectangle(page);
  await bar.getByRole('button', { name: '矩形' }).focus();
  await page.evaluate(() => window.scrollTo(0, 310));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(310);

  await page.keyboard.press('Escape');
  await expect(bar).toBeHidden({ timeout: 1500 });
  await expect(draw).toBeFocused();
  await expect(page.locator('html')).not.toHaveClass(/page-drawing-active/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(210);
  await page.mouse.wheel(0, 150);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(210);
  await page.keyboard.press('Enter');
  await expect(bar.getByRole('button', { name: '矩形' })).toBeFocused();
  await expect(page.locator('.page-draw-overlay.is-editing .draw-shape-core')).toHaveCount(1);
});

test('描き込みのコメントはシートから送信したときだけ同じ wait に届く', async ({ page, rikaito }) => {
  const turn = await rikaito.present('描き込みへのコメント', { body_html: '<p>この説明の一部を囲みます。</p>'.repeat(12) });
  await page.goto(turn.url);
  const draw = page.getByRole('button', { name: 'ページに描き込む', exact: true });
  const bar = page.locator('#page-draw-bar');
  const writeComment = bar.getByRole('button', { name: 'コメントを書く', exact: true });
  await draw.click();
  await expect(writeComment).toBeDisabled();
  await drawToolbarRectangle(page);
  await bar.getByRole('button', { name: '全て消す' }).click();
  await expect(page.locator('.page-draw-overlay.is-editing .draw-shape-core')).toHaveCount(0);
  await expect(writeComment).toBeDisabled();
  await drawToolbarRectangle(page);
  await writeComment.click();
  const sheet = page.getByRole('dialog', { name: '本文への質問' });
  await sheet.getByLabel('質問・コメント').fill('囲んだ箇所を説明してください');
  const [result] = await Promise.all([
    rikaito.wait(turn),
    sheet.getByRole('button', { name: 'コメントを送信', exact: true }).click(),
  ]);
  expect(result).toMatchObject({
    status: 'comment',
    turn_id: turn.turn_id,
    thread: {
      quote: 'ページへの描き込み',
      messages: ['囲んだ箇所を説明してください'],
      page_drawing: { shapes: [{ kind: 'rect' }] },
    },
  });
  await expect(sheet.getByText('囲んだ箇所を説明してください')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(bar).toBeHidden();
});


for (const persistence of [true, false]) {
  const width = persistence ? 1280 : 320;
  test.describe('初回の操作案内（幅' + width + '、保存' + (persistence ? 'あり' : 'なし') + '）', () => {
    test.use({ persistence });
    test('選択した箇所だけにコメントを送り、回答の下書きは残す', async ({ page, rikaito }) => {
      await page.setViewportSize({ width, height: 760 });
      const turn = await rikaito.present('会場までの行き方', {
        body_html: '<p>浜町駅からは徒歩で約10分です。</p><p>当日は西入口が集合場所です。</p>',
      });
      const requests = [];
      page.on('request', request => {
        const route = new URL(request.url()).pathname;
        if (route === '/api/respond' || route === '/api/comment') requests.push(route);
      });
      await page.goto(turn.url);
      await expect(page.getByText('本文の文字を選ぶと、その箇所に質問できます。')).toBeVisible();
      const answer = page.getByRole('textbox', { name: '希望する案' });
      await answer.fill('電車');
      const sentences = page.locator('#body-content p');
      const select = locator => locator.evaluate(p => window.getSelection().selectAllChildren(p));
      await select(sentences.first());
      const bar = page.getByRole('complementary', { name: '本文への質問' });
      const quick = bar.getByRole('button', { name: '「詳しく」を送る', exact: true });
      const write = bar.getByRole('button', { name: 'コメントを書く', exact: true });
      for (const button of [quick, write]) {
        const box = await button.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }

      await write.click();
      const sheet = page.getByRole('dialog', { name: '本文への質問' });
      const input = sheet.getByRole('textbox', { name: '質問・コメント' });
      const send = sheet.getByRole('button', { name: 'コメントを送信', exact: true });
      await expect(send).toHaveAccessibleDescription('この箇所のコメントだけを送ります。回答の下書きは残ります。');
      await send.click();
      await expect(sheet).toBeVisible();
      expect(requests).toEqual([]);
      await input.fill('途中に坂道はありますか？');
      await input.press('Enter');
      expect(requests).toEqual([]);
      await expect(input).toHaveValue('途中に坂道はありますか？\n');
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(answer).toHaveValue('電車');
      await select(sentences.first());
      await write.click();
      await expect(input).toHaveValue('途中に坂道はありますか？\n');
      const [comment] = await Promise.all([rikaito.wait(turn), send.press('Enter')]);
      expect(comment).toMatchObject({
        status: 'comment',
        thread: { quote: '浜町駅からは徒歩で約10分です。', messages: ['途中に坂道はありますか？'] },
      });
      const { session_id, turn_id, revision, thread: { start, end, quote } } = comment;
      await rikaito.call('rikaito_reply', { session_id, turn_id, revision, start, end, quote, message: '緩い坂道が1か所あります。' });
      await expect(sheet.getByText('緩い坂道が1か所あります。')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(answer).toHaveValue('電車');

      await select(sentences.last());
      const [detail] = await Promise.all([rikaito.wait(turn), quick.click()]);
      expect(detail).toMatchObject({
        status: 'comment',
        thread: { quote: '当日は西入口が集合場所です。', messages: ['ここを詳しく'] },
      });
      expect(requests).toEqual(['/api/comment', '/api/comment']);
    });
  });
}

test('初回の空欄ではショートカットだけの誤送信を防ぎ、ボタン送信は残す', async ({ page, rikaito }) => {
  const turn = await rikaito.present('未入力での操作', { body_html: '<p>説明。</p>' });
  const requests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/respond') requests.push(request);
  });
  await page.goto(turn.url);
  const input = page.getByRole('textbox', { name: '希望する案' });
  await expect(input).toBeEnabled();
  for (const shortcut of ['Control+Enter', 'Meta+Enter']) {
    await page.keyboard.press(shortcut);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(requests).toHaveLength(0);
    await expect(input).toBeEnabled();
  }
  const button = page.getByRole('button', { name: '回答を送信', exact: true });
  const [blank] = await Promise.all([rikaito.wait(turn), button.press('Enter')]);
  expect(blank).toMatchObject({ status: 'submitted', answers: [{ answer: '' }] });
  await expect(page.getByText('本文の文字を選ぶと、その箇所に質問できます。')).toBeHidden();
  expect(requests).toHaveLength(1);
});

test.describe('保存を無効にして描き込みを回答に添える', () => {
  test.use({ persistence: false });
  test('初回の図上の描き込みだけでも従来のショートカットで回答を送れる', async ({ page, rikaito }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const turn = await rikaito.present('図を囲む', { body_html: '<p>図の場所に印をつけます。</p>'.repeat(14) });
    const requests = [];
    page.on('request', request => {
      const route = new URL(request.url()).pathname;
      if (route === '/api/respond' || route === '/api/comment') requests.push(route);
    });
    await page.goto(turn.url);
    const draw = page.getByRole('button', { name: 'ページに描き込む' });
    await draw.press('Enter');
    await drawToolbarRectangle(page);
    const back = page.getByRole('button', { name: '残して回答に戻る' });
    await expect(back).toHaveAccessibleDescription('残した描き込みは回答に添えて送ります。');
    await back.press('Enter');
    await expect(draw).toBeFocused();
    expect(requests).toEqual([]);
    const [answer] = await Promise.all([rikaito.wait(turn), page.keyboard.press('Control+Enter')]);
    expect(answer).toMatchObject({ status: 'submitted', page_drawing: { shapes: [{ kind: 'rect' }] } });
    expect(requests).toEqual(['/api/respond']);
  });
});

for (const theme of ['dark', 'light']) {
  test(`描き込みと終了後のHTML保存で画面のスタイルを維持する（${theme}）`, async ({ page, rikaito }, testInfo) => {
    const turn = await rikaito.present('表示の確認', {
      body_html: '<div class="cols"><div><p>案A</p></div><div><p>案B</p></div></div>',
    });
    await page.goto(turn.url);
    const draw = page.locator('#page-draw-btn');
    const toggle = page.locator('#theme-toggle-btn');
    await draw.focus();
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS('outline-style', 'solid');
    if (theme === 'light') await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await expect(draw).toBeFocused();
    await page.keyboard.press('Enter');
    const overlay = page.locator('.page-draw-overlay.is-editing');
    await expect(overlay).toHaveCSS('pointer-events', 'auto');
    await expect(page.locator('#page-draw-bar')).toBeVisible();
    const box = await overlay.boundingBox();
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 50, box.y + 25);
    await page.mouse.up();
    await expect(overlay.locator('.draw-shape-core')).toBeVisible();
    await page.locator('#page-draw-return').click();
    await expect(page.locator('#page-draw-bar')).toBeHidden();

    await page.getByRole('button', { name: '対話を終了' }).click();
    await page.getByRole('dialog', { name: '対話を終了しますか？' }).getByRole('button', { name: '終了する' }).click();
    await expect(page.locator('#closed-banner')).toBeVisible();
    await page.context().setOffline(true);
    const download = page.waitForEvent('download');
    await page.locator('#export-btn').click();
    const file = testInfo.outputPath('saved.html');
    await (await download).saveAs(file);
    const saved = await page.context().newPage();
    await saved.goto(pathToFileURL(file).href);
    await expect(saved.locator('link[rel="stylesheet"], script, .draw-layer')).toHaveCount(0);
    await expect(saved.locator('html')).toHaveAttribute('data-theme', theme);
    // The HTML parser normalizes CRLF, unlike CSS served from a Windows checkout.
    const styles = view => view.evaluate(() =>
      Array.from(document.styleSheets).flatMap(sheet =>
        Array.from(sheet.cssRules, rule => rule.cssText.replace(/\r\n/g, '\n'))));
    expect(await styles(saved)).toEqual(await styles(page));
    for (const width of [375, 1280]) {
      await saved.setViewportSize({ width, height: 720 });
      await expect(saved.locator('.cols')).toHaveCSS('grid-auto-flow', width < 640 ? 'row' : 'column');
    }
    await expect(saved.locator('.card')).toHaveCSS('background-color',
      await page.locator('.body-card').evaluate(el => getComputedStyle(el).backgroundColor));

    // Printing uses the light palette regardless of the live or offline theme.
    const palette = view => view.locator('html').evaluate(root => {
      const style = getComputedStyle(root);
      return ['color-scheme', '--bg-page', '--diagram-blue', '--code-keyword']
        .map(property => style.getPropertyValue(property).trim());
    });
    for (const view of [page, saved]) {
      const screenPalette = await palette(view);
      expect(screenPalette[0]).toBe(theme);
      await view.emulateMedia({ media: 'print' });
      expect(await palette(view)).toEqual(['light', '#f2e5bc', '#076678', '#9d0006']);
      await expect(view.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await view.emulateMedia({ media: 'screen' });
      expect(await palette(view)).toEqual(screenPalette);
    }
  });
}

test('履歴を別タブで見たあと元の回答を送信し、次の画面を受け取れる', async ({ page, rikaito }) => {
  const first = await rikaito.present('案の選択');
  await page.goto(first.url);
  const input = page.getByRole('textbox', { name: '希望する案' });
  await input.fill('案A');
  const [history] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 5000 }),
    page.getByRole('link', { name: '履歴', exact: true }).click(),
  ]);
  await expect(history).toHaveURL(new URL('/sessions', first.url).href);
  await expect(history.getByText('案の選択', { exact: true })).toBeVisible();
  await expect(history.getByText(`再開ID: ${first.session_id}`)).toBeVisible();
  await page.bringToFront();
  await expect(input).toHaveValue('案A');
  const [answer] = await Promise.all([
    rikaito.wait(first),
    page.getByRole('button', { name: '回答を送信' }).click(),
  ]);
  expect(answer).toMatchObject({
    status: 'submitted', turn_id: first.turn_id, answers: [{ id: 'plan', answer: '案A' }],
  });
  await rikaito.present('次の画面');
  await expect(page.getByRole('heading', { name: '次の画面' })).toBeVisible();
  await expect(input).toBeEditable();
  await input.fill('案B');
  await page.locator('#turn-open').click();
  await expect(page.locator('#turn-dialog')).toContainText('案A');
  await page.keyboard.press('Control+Enter');
  await page.locator('#turn-latest').click();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('案B');

  await history.bringToFront();
  await history.locator('.history-session-link').click();
  const compare = history.getByRole('button', { name: 'Turn 1 と比較' });
  await compare.click();
  await expect(history.locator('.compare-before')).toContainText('案A');
  await expect(history.locator('.compare-after')).toContainText('次の画面');
  for (const width of [375, 1280]) {
    await history.setViewportSize({ width, height: 720 });
    const columns = await history.locator('#history-content').evaluate(el =>
      getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(columns).toBe(width <= 800 ? 1 : 2);
  }
  await history.getByRole('button', { name: '比較を終了' }).click();
  await expect(compare).toBeFocused();
  await expect(history.locator('.compare-before, .compare-after')).toHaveCount(0);
});

async function routeSilentMedia(context) {
  // 16px test frame and silence (FFmpeg color + anullsrc); no external media requests.
  const src = 'https://media.test/rikaito-silent.webm';
  await context.route(src, route => route.fulfill({
    path: path.join(__dirname, 'fixtures', 'silent.webm'), contentType: 'video/webm',
  }));
  return src;
}

function playLooping(els) {
  return Promise.all(els.map(el => {
    el.loop = true; // Keep the short fixture playing until the app pauses it.
    return el.play();
  }));
}

test('本文の折りたたみを閉じると、ライブと履歴で内側のメディアだけが停止する', async ({ page, rikaito }) => {
  const src = await routeSilentMedia(page.context());
  const first = await rikaito.present('メディアのあるターン', {
    body_html: `<details><summary>サンプル</summary><div class="free">
      <video controls src="${src}"></video><audio controls src="${src}"></audio>
      </div></details><div class="free"><audio controls src="${src}"></audio></div>`,
  });
  const check = async (label, body) => test.step(label, async () => {
    const details = body.locator('details');
    const players = details.locator('video, audio');
    const outside = body.locator(':scope > .free audio');
    await expect(details.locator('summary')).toBeVisible();
    // Wait for the real toggle event; visibility changes before its handlers run.
    const toggle = () => details.evaluate(el => new Promise(resolve => {
      el.addEventListener('toggle', () => resolve(), { once: true });
      el.querySelector('summary').click();
    }));
    await toggle();
    await players.evaluateAll(playLooping);
    await outside.evaluateAll(playLooping);
    const paused = () => players.evaluateAll(els => els.map(el => el.paused));
    expect(await paused()).toEqual([false, false]);
    await toggle();
    await expect(details).toHaveJSProperty('open', false);
    expect.soft(await paused()).toEqual([true, true]);
    await expect(outside).toHaveJSProperty('paused', false);
    await toggle();
    await expect(details).toHaveJSProperty('open', true);
    expect.soft(await paused()).toEqual([true, true]);
    await toggle();
    await outside.evaluate(el => el.pause());
  });

  await page.goto(first.url);
  await check('ライブ本文', page.locator('#body-content'));
  await page.getByRole('textbox', { name: '希望する案' }).fill('確認済み');
  await page.getByRole('button', { name: '回答を送信' }).click();
  expect((await rikaito.wait(first)).status).toBe('submitted');
  await rikaito.present('次のターン');
  await expect(page.getByRole('heading', { name: '次のターン' })).toBeVisible();
  await page.locator('#turn-open').click();
  await check('過去ターンのダイアログ', page.locator('#turn-dialog .history-turn-body'));
  await page.locator('#turn-latest').click();

  const [history] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: '履歴', exact: true }).click(),
  ]);
  await history.locator('.history-session-link').click();
  const savedBody = history.locator(`[data-turn-id="${first.turn_id}"] .history-turn-body`);
  await check('ライブから開いた履歴詳細', savedBody);

  await history.goto(await rikaito.serveHistory());
  await history.locator('.history-session-link').click();
  await check('serve-history の履歴詳細', savedBody);
});

test('履歴の比較で非表示になったターンのメディアだけが停止する', async ({ page, rikaito }) => {
  const src = await routeSilentMedia(page.context());
  const present = title => rikaito.present(title, {
    body_html: `<div class="free"><video width="160" height="120" controls src="${src}"></video>
      <audio controls src="${src}"></audio></div>`,
  });
  const submit = async turn => {
    await page.getByRole('textbox', { name: '希望する案' }).fill('確認');
    await page.getByRole('button', { name: '回答を送信' }).click();
    expect((await rikaito.wait(turn)).status).toBe('submitted');
  };

  const first = await present('比較対象外');
  await page.goto(first.url);
  await submit(first);
  const second = await present('比較元');
  await expect(page.getByRole('heading', { name: '比較元' })).toBeVisible();
  await submit(second);
  const third = await present('比較先');
  await expect(page.getByRole('heading', { name: '比較先' })).toBeVisible();

  const [history] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: '履歴', exact: true }).click(),
  ]);

  async function check(label) {
    await history.setViewportSize({ width: 1060, height: 600 });
    await history.locator('.history-session-link').click();
    const card = turn => history.locator(`.history-turn[data-turn-id="${turn.turn_id}"]`);
    const omitted = card(first);
    const before = card(second);
    const after = card(third);
    const compare = after.getByRole('button', { name: `Turn ${second.turn_id} と比較` });
    const end = history.getByRole('button', { name: '比較を終了' });
    const allPlayers = history.locator('.history-turn :is(video, audio)');
    const excludedPlayers = omitted.locator('video, audio');
    const comparedPlayers = before.locator('video, audio').or(after.locator('video, audio'));
    const paused = players => players.evaluateAll(els => els.map(el => el.paused));
    const positions = () => excludedPlayers.evaluateAll(els => els.map(el => el.currentTime));
    await expect(allPlayers).toHaveCount(6);
    await allPlayers.evaluateAll(playLooping);
    expect(await paused(allPlayers)).toEqual(Array(6).fill(false));
    await expect.poll(async () => Math.min(...await positions())).toBeGreaterThan(0.05);

    await compare.scrollIntoViewIfNeeded();
    const triggerTop = () => compare.evaluate(el => el.getBoundingClientRect().top);
    const originalTop = await triggerTop();
    await compare.click();
    await expect(omitted).toBeHidden();
    await expect(before).toBeVisible();
    await expect(after).toBeVisible();
    await expect(end).toBeFocused();
    expect.soft(await paused(excludedPlayers), `${label}: hidden media pauses`).toEqual([true, true]);
    expect(await paused(comparedPlayers)).toEqual(Array(4).fill(false));
    const stoppedAt = await positions();

    await end.click();
    await expect(omitted).toBeVisible();
    await expect(compare).toBeFocused();
    expect(Math.abs(await triggerTop() - originalTop)).toBeLessThan(2);
    expect.soft(await paused(excludedPlayers), `${label}: no auto-resume`).toEqual([true, true]);
    expect.soft(await positions(), `${label}: position is retained`).toEqual(stoppedAt);
    await excludedPlayers.evaluateAll(playLooping);
    expect(await paused(excludedPlayers)).toEqual([false, false]);
    await allPlayers.evaluateAll(els => els.forEach(el => el.pause()));
  }

  await test.step('ライブから開いた履歴詳細', () => check('ライブ履歴'));
  await history.goto(await rikaito.serveHistory());
  await test.step('serve-history の履歴詳細', () => check('serve-history'));
});

for (const [actor, persistence] of [['ユーザー', true], ['AI', true], ['ユーザー', false]]) {
  test.describe(`${actor}終了・保存${persistence ? '有効' : '無効'}`, () => {
    test.use({ persistence });
    test('終了後は本文を残し、保存時だけ履歴の閲覧方法を案内する', async ({ page, rikaito }) => {
      const first = await rikaito.present('確認', { body_html: '<p>見返す本文</p>' });
      await page.goto(first.url);
      const link = page.locator('a[href="/sessions"]');
      const hint = page.getByText(/rikaito serve-history/);
      await expect(link).toBeVisible({ visible: persistence });
      await expect(hint).toBeHidden();
      await page.getByRole('textbox', { name: '希望する案' }).fill('案A');
      await page.getByRole('button', { name: '回答を送信' }).click();
      expect((await rikaito.wait(first)).status).toBe('submitted');
      await expect(link).toBeVisible({ visible: persistence });
      if (actor === 'AI') await rikaito.call('rikaito_close', {});
      else await page.getByRole('button', { name: '対話を終了' }).click();
      await expect(page.locator('#closed-banner')).toBeVisible();
      await expect(page.getByText('見返す本文')).toBeVisible();
      await expect(link).toBeHidden();
      await expect(hint).toBeVisible({ visible: persistence });
    });
  });
}

test.describe('スマホ幅での終了確認', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true });
  test('未送信の描き込みで終了確認を出し、戻ると入力・添付も送信できる', async ({ page, rikaito }) => {
    const turn = await rikaito.present('入力を続ける', {
      body_html: '<p>図の説明</p><p>この段落に描き込む</p>',
      questions: [{ id: 'plan', text: '希望する案', options: ['案A', '案B'] }],
    });
    await page.goto(turn.url);
    await page.locator('#page-draw-btn').tap();
    const overlay = page.locator('.page-draw-overlay.is-editing');
    await expect(overlay).toBeVisible();
    const box = await overlay.boundingBox();
    await page.mouse.move(box.x + 12, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 45, box.y + 29);
    await page.mouse.up();
    const drawing = page.locator('#body-content .draw-shape-core');
    await expect(drawing).toHaveCount(1);

    const end = page.getByRole('button', { name: '対話を終了' });
    const dialog = page.getByRole('dialog', { name: '対話を終了しますか？' });
    const back = dialog.getByRole('button', { name: '入力へ戻る' });
    await end.tap(); // 描き込み以外には入力がない。
    await expect(dialog).toBeVisible({ timeout: 3500 });
    await expect(dialog).toContainText('未送信の入力は AI に送られません。');
    await expect(back).toBeFocused();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
    await back.tap();
    await expect(dialog).toBeHidden();
    await expect(overlay).toBeVisible();
    await expect(drawing).toHaveCount(1);
    await page.locator('#page-draw-return').tap();

    const marked = await markImage(page);
    const answer = page.getByRole('textbox', { name: '希望する案' });
    const note = page.getByLabel('全体コメント・追加の指示');
    await page.getByRole('button', { name: '案A', exact: true }).tap();
    await note.fill('続けたい入力\n手入力した改行');
    await end.focus();
    await end.press('Enter');
    await expect(back).toBeFocused();
    await page.keyboard.press('Control+Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(end).toBeFocused();
    await expect(answer).toHaveValue('案A');
    await expect(note).toHaveValue('続けたい入力\n手入力した改行');
    await expect(drawing).toHaveCount(1);
    expect(await page.locator('#image-overlay').evaluate(canvas => canvas.toDataURL().split(',')[1])).toBe(marked);
    await page.getByRole('button', { name: '回答を送信' }).tap();
    expect(await rikaito.wait(turn)).toMatchObject({
      status: 'submitted', note: '続けたい入力\n手入力した改行', image_path: expect.any(String),
      answers: [{ id: 'plan', answer: '案A' }], page_drawing: { shapes: [expect.any(Object)] },
    });
  });
});

test('未送信の箇所コメントだけでも確認し、終了を選ぶと送信せず閉じる', async ({ page, rikaito }) => {
  const turn = await rikaito.present('未送信の箇所コメント', { body_html: '<p>料金</p>' });
  await page.goto(turn.url);
  await page.locator('#body-content p').evaluate(p => window.getSelection().selectAllChildren(p));
  await page.locator('#comment-write').click();
  await page.locator('#comment-input').fill('未送信');
  await page.keyboard.press('Escape');
  await expect(page.locator('#comment-sheet')).toBeHidden();
  const end = page.getByRole('button', { name: '対話を終了' });
  await end.click();
  const dialog = page.getByRole('dialog', { name: '対話を終了しますか？' });
  await expect(dialog).toBeVisible({ timeout: 3500 });
  await expect(dialog.getByRole('button', { name: '入力へ戻る' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '終了する' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#closed-banner')).toBeVisible();
  expect(await rikaito.wait(turn)).toMatchObject({ status: 'closed', reason: 'user_ended' });
});

test('添付画像だけでも終了確認を出し、AIからの終了は待たせない', async ({ page, rikaito }) => {
  await attachMarkedImage(page, rikaito);
  await page.getByRole('button', { name: '対話を終了' }).click();
  const dialog = page.getByRole('dialog', { name: '対話を終了しますか？' });
  await expect(dialog).toBeVisible({ timeout: 3500 });
  expect(JSON.parse(await rikaito.call('rikaito_close', {}))).toMatchObject({ closed: true, was_active: true });
  await expect(dialog).toBeHidden();
  await expect(page.locator('#closed-banner')).toBeVisible();
  const history = await page.context().newPage();
  await history.goto(await rikaito.serveHistory());
  await history.locator('.history-session-link').click();
  await expect(history.locator('#history-status-badge')).toContainText('AI終了');
});

test('実質空欄なら確認を挟まず終了する', async ({ page, rikaito }) => {
  const turn = await rikaito.present('空欄', { questions: [
    { id: 'qty', text: '人数', number: { unit: '人', min: 0, max: 9 } },
    { id: 'multi', text: '対象', multiple: true, options: ['案A', '案B'] },
    { id: 'rank', text: '順位', ranking: true, options: ['案A', '案B'] },
  ] });
  await page.goto(turn.url);
  await page.getByLabel('全体コメント・追加の指示').fill(' \n  ');
  await page.getByRole('textbox', { name: '人数' }).fill(' ');
  await page.getByRole('button', { name: '対話を終了' }).click();
  await expect(page.locator('#closed-banner')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '対話を終了しますか？' })).toBeHidden();
  expect(await rikaito.wait(turn)).toMatchObject({ status: 'closed', reason: 'user_ended' });
});

test('0の回答・選択・全体コメントをそれぞれ終了確認で守る', async ({ page, rikaito }) => {
  const turn = await rikaito.present('個別の入力', { questions: [
    { id: 'qty', text: '人数', number: { unit: '人', min: 0, max: 9 } },
    { id: 'multi', text: '対象', multiple: true, options: ['案A', '案B'] },
  ] });
  await page.goto(turn.url);
  const end = page.getByRole('button', { name: '対話を終了' });
  const dialog = page.getByRole('dialog', { name: '対話を終了しますか？' });
  const back = dialog.getByRole('button', { name: '入力へ戻る' });
  const number = page.getByRole('textbox', { name: '人数' });
  const option = page.getByRole('button', { name: /案A$/ });
  await number.fill('0');
  await end.click();
  await expect(dialog).toBeVisible({ timeout: 3500 });
  await back.click();
  await number.fill('');
  await option.click();
  await end.click();
  await expect(dialog).toBeVisible({ timeout: 3500 });
  await back.click();
  await option.click();
  await page.getByLabel('全体コメント・追加の指示').fill('全体コメントだけ');
  await end.click();
  await expect(dialog).toBeVisible({ timeout: 3500 });
  await rikaito.present('新しいターン');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: '新しいターン' })).toBeVisible();
  await expect(end).toBeEnabled();
});

test('提出後の未送信の訂正は確認し、送信したら確認せず終了できる', async ({ page, rikaito }) => {
  const turn = await rikaito.present('回答の訂正');
  await page.goto(turn.url);
  await page.getByRole('textbox', { name: '希望する案' }).fill('案A');
  await page.getByRole('button', { name: '回答を送信' }).click();
  expect((await rikaito.wait(turn)).status).toBe('submitted');
  const correction = page.getByLabel('回答の訂正');
  const end = page.getByRole('button', { name: '対話を終了' });
  const dialog = page.getByRole('dialog', { name: '対話を終了しますか？' });
  await correction.fill('未送信の訂正');
  await end.click();
  await expect(dialog).toBeVisible({ timeout: 3500 });
  await dialog.getByRole('button', { name: '入力へ戻る' }).click();
  await expect(correction).toHaveValue('未送信の訂正');
  await page.getByRole('button', { name: '訂正を送信' }).click();
  await expect(page.locator('#corrections')).toContainText('未送信の訂正');
  expect(await rikaito.wait(turn)).toMatchObject({ status: 'submitted', corrections: ['未送信の訂正'] });
  await end.click();
  await expect(page.locator('#closed-banner')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('リロードで再接続し、最後のライブタブを閉じると終了する', async ({ page, rikaito }) => {
  test.setTimeout(60000); // 最後のタブを閉じてからサーバーの猶予が30秒ある。
  const first = await rikaito.present('再接続');
  await page.goto(first.url);
  const input = page.getByRole('textbox', { name: '希望する案' });
  await input.fill('案B');
  await page.reload();
  await expect(input).toHaveValue('案B');
  const next = await rikaito.present('再接続後');
  await expect(page.getByRole('heading', { name: '再接続後' })).toBeVisible();
  await input.fill('タブを閉じるときの未送信入力');
  const [result] = await Promise.all([rikaito.wait(next), page.close()]);
  expect(result).toMatchObject({ status: 'closed', reason: 'tab_closed' });
});

test('区画更新で進捗と数値回答をリセットし、選択中のタブは維持する', async ({ page, rikaito }) => {
  const first = await rikaito.present('見積り', {
    sections: [
      { id: 'plans', html: '<div class="tabs"><div><h3>案A</h3></div><div><h3>案B</h3><p>詳細B</p></div></div>' },
      { id: 'cost', html: '<p>旧料金</p>' },
    ],
    questions: [{ id: 'qty', text: '人数', number: { unit: '人', min: 1, max: 9 } }],
  });
  await page.goto(first.url);
  await page.getByRole('tab', { name: '案B' }).click();
  const input = page.getByRole('textbox', { name: '人数' });
  const submit = page.getByRole('button', { name: '回答を送信' });
  await input.fill('2');
  await submit.click();
  expect((await rikaito.wait(first)).answers[0].answer).toMatchObject({ value: '2', unit: '人' });
  const source = { session_id: first.session_id, turn_id: first.turn_id };
  await rikaito.call('rikaito_progress', { ...source, message: '再計算中' });
  await expect(page.locator('#ai-progress')).toContainText('再計算中');
  const next = JSON.parse(await rikaito.call('rikaito_update_section', {
    ...source, section_id: 'cost', html: '<p><ins class="revision">新料金</ins></p>',
  }));
  expect(next.turn_id).toBe(first.turn_id + 1);
  await expect(page.locator('ins.revision')).toHaveText('新料金');
  await expect(page.locator('ins.revision')).toHaveCSS('content', '"追加"', { pseudo: 'before' });
  await expect(page.getByText('詳細B')).toBeVisible();
  await expect(page.locator('#ai-progress')).toBeHidden();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('');
  await input.fill('3');
  await submit.click();
  expect((await rikaito.wait(next)).answers[0].answer).toMatchObject({ value: '3', unit: '人' });
});

async function attachMarkedImage(page, rikaito) {
  const first = await rikaito.present('注釈', { sections: [{ id: 'a', html: '<p>料金</p>' }] });
  await page.goto(first.url);
  return { first, marked: await markImage(page) };
}

async function markImage(page) {
  await expect(page.locator('#note-input')).toBeEditable();
  await page.locator('#note-input').evaluate(async input => {
    const canvas = document.createElement('canvas');
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File([png], 'sample.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer }));
  });
  const overlay = page.locator('#image-overlay');
  await expect(overlay).toBeVisible();
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up();
  await expect(page.locator('#image-undo')).toBeEnabled();
  return overlay.evaluate(canvas => canvas.toDataURL().split(',')[1]);
}

test('履歴から赤枠付きの添付画像を開いて保存でき、HTML保存には含めない', async ({ page, rikaito }) => {
  const { first, marked } = await attachMarkedImage(page, rikaito);
  await page.getByRole('button', { name: '回答を送信' }).click();
  await rikaito.wait(first);
  const html = page.waitForEvent('download');
  await page.locator('#export-btn').click();
  const saved = await readFile(await (await html).path(), 'utf8');
  expect(saved).not.toContain(marked);
  expect(saved).not.toContain('/turns/1/image');
  await page.goto(new URL('/sessions/' + first.session_id, first.url).href);
  const thumbnail = page.getByRole('img', { name: '添付画像' });
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 300);
  const popup = page.waitForEvent('popup');
  await thumbnail.click();
  const original = await popup;
  await expect(original.locator('img')).toHaveJSProperty('naturalWidth', 300);
  await original.close();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'PNGをダウンロード' }).click();
  expect((await readFile(await (await download).path())).toString('base64')).toBe(marked);
});

test('別タブでの送信時に未送信の添付画像を枠付きで退避する', async ({ page, rikaito }) => {
  const { first, marked } = await attachMarkedImage(page, rikaito);
  const other = await page.context().newPage();
  await other.goto(first.url);
  await other.getByRole('button', { name: '回答を送信' }).click();
  await rikaito.wait(first);
  await page.locator('#previous-drafts summary').click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '添付画像を保存' }).click();
  expect((await readFile(await (await download).path())).toString('base64')).toBe(marked);
});

test('別ポートでも同じ保存先のお気に入りを登録・解除できる', async ({ page, rikaito }) => {
  const first = await rikaito.present('保存対象');
  await page.goto(new URL('/sessions', first.url).href);
  const star = page.getByRole('button', { name: '保存対象のお気に入り' });
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  const second = await (await rikaito.start()).present('別の対話');
  expect(new URL(second.url).port).not.toBe(new URL(first.url).port);
  await page.goto(new URL('/sessions', second.url).href);
  await page.getByLabel('お気に入りのみ').check();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('別の対話', { exact: true })).toBeHidden();
  await star.click();
  await expect(star).toBeHidden();
  await page.goto(new URL('/sessions', first.url).href);
  await expect(star).toHaveAttribute('aria-pressed', 'false');
});

test('別タブの確定通知が自分のPOSTより先に届いた場合も回答を退避する', async ({ page, rikaito }) => {
  const turn = await rikaito.present('競合', { body_html: '<p>料金</p>' });
  const other = await page.context().newPage();
  await Promise.all([page.goto(turn.url), other.goto(turn.url)]);
  const input = tab => tab.getByRole('textbox', { name: '希望する案' });
  const send = tab => tab.getByRole('button', { name: '回答を送信' }).click();
  await input(page).fill('案B');
  await input(other).fill('案A');
  const delayed = new Promise(resolve => page.route('**/api/respond', resolve));
  await send(page);
  const route = await delayed;
  await send(other);
  await expect(input(page)).toHaveValue('案A');
  const conflict = page.waitForResponse('**/api/respond');
  await route.continue();
  expect((await conflict).status()).toBe(409);
  await expect(page.locator('#previous-drafts pre')).toHaveText(/案B/);
  await expect(input(page)).toHaveValue('案A');
  await expect(other.locator('#previous-drafts details')).toHaveCount(0);
  expect((await rikaito.wait(turn)).answers).toEqual([{ id: 'plan', text: '希望する案', answer: '案A' }]);
});

test('回答と全体コメントは Enter と Shift+Enter で改行し Ctrl+Enter でまとめて送信する', async ({ page, rikaito }) => {
  const turn = await rikaito.present('改行');
  await page.goto(turn.url);
  const answer = page.getByRole('textbox', { name: '希望する案' });
  const note = page.locator('#note-input');
  for (const field of [answer, note]) {
    await field.fill('一行目');
    await field.press('Enter');
    await field.press('Shift+Enter');
    await field.press('A');
    await expect(field).toHaveValue('一行目\n\nA');
  }
  await note.press('Control+Enter');
  expect(await rikaito.wait(turn)).toMatchObject({
    status: 'submitted', answers: [{ answer: '一行目\n\nA' }], note: '一行目\n\nA',
  });
});

for (const drawing of [false, true]) {
  test((drawing ? '矩形' : '文章選択') + 'のコメント欄は改行と送信のキー操作を回答欄と統一する', async ({ page, rikaito }) => {
    const turn = await rikaito.present('確認', { body_html: '<p>料金</p>'.repeat(12) });
    await page.goto(turn.url);
    const answer = page.getByRole('textbox', { name: '希望する案' });
    await answer.fill('回答の下書き');
    if (drawing) {
      await page.getByRole('button', { name: 'ページに描き込む', exact: true }).click();
      await drawToolbarRectangle(page);
      await page.locator('#page-draw-bar').getByRole('button', { name: 'コメントを書く', exact: true }).click();
    } else {
      await page.locator('#body-content p').first().evaluate(p => window.getSelection().selectAllChildren(p));
      await page.locator('#comment-write').click();
    }
    const input = page.locator('#comment-input');
    await input.fill('質問');
    await input.press('Enter');
    await expect(input).toHaveValue('質問\n');
    await input.press('Shift+Enter');
    await input.press('A');
    await expect(input).toHaveValue('質問\n\nA');
    await input.press(drawing ? 'Meta+Enter' : 'Control+Enter');
    expect(await rikaito.wait(turn)).toMatchObject({ status: 'comment', thread: { messages: ['質問\n\nA'] } });
    await expect(answer).toHaveValue('回答の下書き');
  });
}

test('通常本文でEsc後に送信を取り消すと箇所コメントが残る', async ({ page, rikaito }) => {
  const turn = await rikaito.present('確認', { body_html: '<p>料金</p>' });
  await page.goto(turn.url);
  const openComment = async () => {
    await page.locator('#body-content p').evaluate(p => window.getSelection().selectAllChildren(p));
    await page.locator('#comment-write').click();
  };
  await openComment();
  const comment = page.locator('#comment-input');
  await comment.fill('金額を確認');
  await comment.press('Escape');
  const send = page.getByRole('button', { name: '回答を送信' });
  page.once('dialog', dialog => dialog.dismiss());
  await send.click();
  await openComment();
  await expect(comment).toHaveValue('金額を確認');
  await comment.press('Escape');
  page.once('dialog', dialog => dialog.accept());
  await send.click();
  expect((await rikaito.wait(turn)).status).toBe('submitted');
  await expect(page.locator('#previous-drafts details')).toHaveCount(0);
});

test('送信を取り消して再編集し、回収後の訂正を履歴と wait に残す', async ({ page, rikaito }) => {
  const turn = await rikaito.present('訂正確認');
  const other = await page.context().newPage();
  await Promise.all([page.goto(turn.url), other.goto(turn.url)]);
  const input = tab => tab.getByRole('textbox', { name: '希望する案' });
  await input(page).fill('A');
  await page.getByRole('button', { name: '回答を送信' }).click();
  await other.getByRole('button', { name: '取り消して編集' }).click({ timeout: 5000 });
  await expect(input(page)).toBeEnabled();
  await other.reload();
  await expect(input(other)).toHaveValue('A');
  await input(other).fill('B');
  await other.getByRole('button', { name: '回答を送信' }).click();
  expect((await rikaito.wait(turn)).answers[0].answer).toBe('B');
  await expect(page.locator('#submit-actions')).toBeHidden();
  await expect(page.locator('#note-card')).toBeHidden();
  await page.getByLabel('回答の訂正').fill('C に変更');
  await page.getByRole('button', { name: '訂正を送信' }).click();
  await expect(other.getByText('訂正 1　C に変更')).toBeVisible();
  await page.reload();
  await expect(page.getByText('訂正 1　C に変更')).toBeVisible();
  expect(await rikaito.wait(turn)).toMatchObject({ answers: [{ answer: 'B' }], corrections: ['C に変更'] });
  await page.getByLabel('回答の訂正').fill('まだ送信していない変更');
  await rikaito.present('次の画面');
  await expect(page.locator('#previous-drafts')).toContainText('まだ送信していない変更');
  await expect(page.locator('#submit-actions')).toBeVisible();
  await expect(page.locator('#note-card')).toBeVisible();
  await page.goto(new URL('/sessions', turn.url).href);
  await page.getByText('次の画面', { exact: true }).first().click();
  await expect(page.locator('.history-response').first()).toContainText('訂正 1　C に変更');
});

test('スマホ幅でも全体コメントと訂正の長い識別子が本文内に収まる', async ({ page, rikaito }) => {
  const turn = await rikaito.present('ビルドの確認');
  const digest = '0123456789abcdef'.repeat(4);
  const note = `対象のビルド: sha256:${digest}\n確認をお願いします。`;
  const correction = `正しいビルド: sha256:${digest.toUpperCase()}\nこちらを確認してください。`;
  const displayedCorrection = `訂正 1　${correction}`;
  await page.goto(turn.url);
  await page.getByRole('textbox', { name: '希望する案' }).fill('確認');
  await page.getByLabel('全体コメント・追加の指示').fill(note);
  await page.getByRole('button', { name: '回答を送信' }).click();
  expect(await rikaito.wait(turn)).toMatchObject({ status: 'submitted', note });
  await page.getByLabel('回答の訂正').fill(correction);
  await page.getByRole('button', { name: '訂正を送信' }).click();
  const liveCorrection = page.locator('#corrections .history-note-text');
  await expect(liveCorrection).toHaveJSProperty('textContent', displayedCorrection);
  expect(await rikaito.wait(turn)).toMatchObject({ note, corrections: [correction] });

  async function check(view, label, paragraphs) {
    for (const width of [320, 375, 1280]) {
      await view.setViewportSize({ width, height: 720 });
      const pageFits = await view.evaluate(() =>
        document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      expect.soft(pageFits, `${label} ${width}px: page fits`).toBe(true);
      for (const [paragraph, text] of paragraphs) {
        await expect(paragraph).toBeVisible();
        await expect(paragraph).toHaveJSProperty('textContent', text);
        const { selected, fits, lines, hardBreak } = await paragraph.evaluate((el, digestLength) => {
          const range = document.createRange();
          const newline = el.textContent.indexOf('\n');
          range.setStart(el.firstChild, newline - digestLength);
          range.setEnd(el.firstChild, newline);
          const rects = Array.from(range.getClientRects());
          const bounds = el.getBoundingClientRect();
          range.setStart(el.firstChild, newline + 1);
          range.setEnd(el.firstChild, newline + 2);
          const hardBreak = range.getBoundingClientRect().top > rects.at(-1).top;
          range.selectNodeContents(el);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          const selected = selection.toString();
          selection.removeAllRanges();
          const fits = rects.every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
          return { selected, fits, lines: new Set(rects.map(rect => rect.top)).size, hardBreak };
        }, digest.length);
        expect(selected).toBe(text);
        expect(hardBreak).toBe(true);
        expect.soft(fits, `${label} ${width}px: digest fits`).toBe(true);
        if (width === 1280) expect(lines).toBe(1);
        else expect.soft(lines, `${label} ${width}px: digest wraps`).toBeGreaterThan(1);
      }
    }
  }

  await check(page, 'ライブ', [[liveCorrection, displayedCorrection]]);
  const [history] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: '履歴', exact: true }).click(),
  ]);
  await history.locator('.history-session-link').click();
  const response = history.locator('.history-response');
  await expect(response.locator('.history-note-text')).toHaveCount(2);
  await check(history, '履歴', [
    [response.locator('.history-note-box .history-note-text'), note],
    [response.locator(':scope > .history-note-text'), displayedCorrection],
  ]);
});


// Fixed contract check: no model chooses these calls or interprets the answers.
test('MCPの5つの質問形式はブラウザ送信からwaitまで回答と識別子を保つ', async ({ page, rikaito }) => {
  const first = await rikaito.present('架空の港町博物館の研修', { questions: [
    { id: 'day', text: '研修日を一つ選んでください', options: ['土曜', '日曜'] },
    { id: 'support', text: '必要な支援をすべて選んでください', multiple: true, options: ['字幕', '手話', '文字要約'] },
    { id: 'priority', text: '希望する展示の優先順位をつけてください', ranking: true, options: ['地図', '模型', '音声'] },
    { id: 'clarity', text: '説明の分かりやすさは？', rating: { 1: '分かりにくい', 5: '分かりやすい' } },
    { id: 'count', text: '同行人数は？', number: { unit: '人', min: 0, max: 12 } },
  ] });
  await page.goto(first.url);
  const question = id => page.locator(`.question-card[data-question-id="${id}"]`);
  await question('day').getByRole('button', { name: '日曜', exact: true }).click();
  const support = question('support');
  await support.getByRole('button', { name: '文字要約', exact: true }).click();
  await support.getByRole('button', { name: '字幕', exact: true }).click();
  await support.getByRole('textbox').fill('優先度は同じ');
  await question('priority').getByRole('button', { name: /模型 を上へ/ }).click();
  await question('clarity').getByRole('button', { name: '4点' }).click();
  await question('count').getByRole('textbox').fill('0');
  await page.getByRole('button', { name: '回答を送信' }).click();
  expect(await rikaito.wait(first)).toMatchObject({
    status: 'submitted',
    turn_id: first.turn_id,
    answers: [
      { id: 'day', answer: '日曜' },
      { id: 'support', answer: { selected: ['字幕', '文字要約'], supplement: '優先度は同じ', quick: null } },
      { id: 'priority', answer: { selected: ['模型', '地図', '音声'], supplement: '', quick: null } },
      { id: 'clarity', answer: '4', rating: { 1: '分かりにくい', 5: '分かりやすい' } },
      { id: 'count', answer: { value: '0', unit: '人', quick: null } },
    ],
  });

  await rikaito.present('説明のみ', { body_html: '<p>研修の受付は入口です。</p>', questions: [] });
  await expect(page.getByText('研修の受付は入口です。')).toBeVisible();
  await expect(page.locator('.question-card')).toHaveCount(0);
});
