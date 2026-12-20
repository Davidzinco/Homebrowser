// Standalone Playwright regression for the settings UI.
// Run with Playwright and Chromium available: node tests/settings-ui.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const url = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const viewports = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '390x844', width: 390, height: 844 },
];

// Visible = rendered, has a box, and effective opacity (self * ancestors) > 0.
const visible = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  let opacity = 1;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || n.hidden) return false;
    opacity *= parseFloat(cs.opacity);
  }
  const r = el.getBoundingClientRect();
  return opacity > 0.05 && r.width > 0 && r.height > 0;
}, sel);

const waitVisible = (page, sel, want = true) => page.waitForFunction(([s, w]) => {
  const el = document.querySelector(s);
  if (!el) return !w;
  let opacity = 1, ok = true;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || n.hidden) ok = false;
    opacity *= parseFloat(cs.opacity);
  }
  const r = el.getBoundingClientRect();
  return (ok && opacity > 0.05 && r.width > 0 && r.height > 0) === w;
}, [sel, want], { timeout: 3000 });

const panelOpen = (page) => page.evaluate(() => document.querySelector('#panel')?.open === true);
const title = (page) => page.textContent('#panel-title');
const farAway = (page, vp) => page.mouse.move(Math.floor(vp.width / 2), Math.floor(vp.height / 3));
const nearCorner = (page, vp) => page.mouse.move(vp.width - 5, vp.height - 5);

async function load(browser, vp) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, hasTouch: vp.width < 500,
  });
  await context.route(/^https?:\/\//, route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#settings', { state: 'attached' });
  await farAway(page, vp);
  return { context, page, errors };
}

async function reload(page, vp) {
  await page.reload();
  await page.waitForSelector('#settings', { state: 'attached' });
  await farAway(page, vp);
}

async function openPanel(page) {
  await page.click('#settings');
  await page.waitForFunction(() => document.querySelector('#panel')?.open === true, null, { timeout: 3000 });
}

async function closePanel(page) {
  await page.click('#close');
  await page.waitForFunction(() => document.querySelector('#panel')?.open === false, null, { timeout: 3000 });
}

const tests = {
  async 'settings icon auto-hides and reveals near bottom-right'(page, vp) {
    await waitVisible(page, '#settings', false);
    await nearCorner(page, vp);
    await waitVisible(page, '#settings', true);
    await farAway(page, vp);
    await waitVisible(page, '#settings', false);
  },

  async 'settings opens panel; subpanels open and back works'(page, vp) {
    await nearCorner(page, vp);
    await waitVisible(page, '#settings', true);
    await openPanel(page);
    await waitVisible(page, '#change-scene');
    await waitVisible(page, '#manage-widgets');
    const mainTitle = await title(page);

    await page.click('#change-scene');
    await waitVisible(page, '#back', true);
    assert.match(await title(page), /wallpaper/i);
    await page.click('#back');
    await waitVisible(page, '#change-scene', true);
    assert.equal(await title(page), mainTitle);

    await page.click('#manage-widgets');
    await waitVisible(page, '#back', true);
    assert.match(await title(page), /widgets/i);
    await page.click('#back');
    await waitVisible(page, '#manage-widgets', true);
    assert.equal(await title(page), mainTitle);

    await page.click('#appearance');
    await waitVisible(page, '#shortcut-options');
    await page.click('#back');
    assert.equal(await title(page), mainTitle);
  },

  async 'corner stays accessible in Zen mode'(page, vp) {
    await page.keyboard.press('z');
    await waitVisible(page, '#speed-dial', false);
    const pointer = vp.width < 500 ? page.touchscreen.tap.bind(page.touchscreen) : page.mouse.click.bind(page.mouse);
    await pointer(vp.width - 5, vp.height - 5);
    await waitVisible(page, '#zenToggle');
    assert.equal(await page.isChecked('#zenToggle'), true);
    await page.uncheck('#zenToggle');
    await closePanel(page);
    await waitVisible(page, '#speed-dial');
  },

  async 'autoHide defaults checked; unchecking persists across reload'(page, vp) {
    await nearCorner(page, vp);
    await openPanel(page);
    assert.equal(await page.isChecked('#autoHide'), true, 'autoHide default checked');
    await page.uncheck('#autoHide');
    await closePanel(page);
    await farAway(page, vp);
    await waitVisible(page, '#settings', true);

    await reload(page, vp);
    await waitVisible(page, '#settings', true);
    await openPanel(page);
    assert.equal(await page.isChecked('#autoHide'), false, 'autoHide stays unchecked after reload');

    // re-enabling hides it again
    await page.check('#autoHide');
    await closePanel(page);
    await farAway(page, vp);
    await waitVisible(page, '#settings', false);
  },

  async 'wallpaper/widgets footer buttons hidden by default, toggles persist'(page, vp) {
    assert.equal(await visible(page, '#wallpaper'), false, '#wallpaper hidden by default');
    assert.equal(await visible(page, '#add-widget'), false, '#add-widget hidden by default');

    await nearCorner(page, vp);
    await openPanel(page);
    assert.equal(await page.isChecked('#showWallpaper'), false);
    assert.equal(await page.isChecked('#showWidgets'), false);
    await page.check('#showWallpaper');
    await page.check('#showWidgets');
    await closePanel(page);
    await farAway(page, vp);
    await waitVisible(page, '#wallpaper', true);
    await waitVisible(page, '#add-widget', true);

    await reload(page, vp);
    await waitVisible(page, '#wallpaper', true);
    await waitVisible(page, '#add-widget', true);
    await nearCorner(page, vp);
    await openPanel(page);
    assert.equal(await page.isChecked('#showWallpaper'), true);
    assert.equal(await page.isChecked('#showWidgets'), true);

    await page.uncheck('#showWallpaper');
    await page.uncheck('#showWidgets');
    await closePanel(page);
    await waitVisible(page, '#wallpaper', false);
    await waitVisible(page, '#add-widget', false);
  },

  async 'comma opens settings unless editing'(page, vp) {
    await page.locator('body').click({ position: { x: 2, y: 2 }, force: true }).catch(() => {});
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press(',');
    await page.waitForFunction(() => document.querySelector('#panel')?.open === true, null, { timeout: 3000 });
    await closePanel(page);

    await page.focus('#query');
    await page.keyboard.type('a,b');
    assert.equal(await page.inputValue('#query'), 'a,b');
    assert.equal(await panelOpen(page), false, 'comma while editing must not open settings');
  },

  async 'settings reachable by keyboard while auto-hidden'(page, vp) {
    await waitVisible(page, '#settings', false);
    await page.evaluate(() => document.activeElement?.blur());
    let focused = false;
    for (let i = 0; i < 80 && !focused; i++) {
      await page.keyboard.press('Tab');
      focused = await page.evaluate(() => document.activeElement?.id === 'settings');
    }
    assert.ok(focused, '#settings never received Tab focus');
    await waitVisible(page, '#settings', true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#panel')?.open === true, null, { timeout: 3000 });
  },
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  let failed = 0;
  try {
    for (const vp of viewports) {
      for (const [name, fn] of Object.entries(tests)) {
        const { context, page, errors } = await load(browser, vp);
        try {
          await fn(page, vp);
          assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
          console.log(`ok   [${vp.name}] ${name}`);
        } catch (e) {
          failed++;
          console.error(`FAIL [${vp.name}] ${name}\n     ${String(e.message).split('\n')[0]}`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('settings-ui: all passed');
})();
