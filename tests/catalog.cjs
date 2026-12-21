// Playwright regression for the widget catalog, Dial.list() and suggestion prefs.
// Run with Playwright and Chromium available: node tests/catalog.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const url = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const WKEY = 'homebrowser.widgets.v1';
const NEW_IDS = ['focus', 'later', 'workspace', 'countdown', 'calendar', 'forecast'];

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route(/^https?:\/\//, route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  // Seed legacy state: existing widgets, note and username must survive.
  await page.goto(url);
  await page.evaluate(k => localStorage.setItem(k, JSON.stringify({
    order: ['repos', 'note', 'bogus'], githubUsername: 'octocat', note: 'keep me',
  })), WKEY);
  await page.reload();
  await page.waitForSelector('#widgets .widget-note');

  const st = await page.evaluate(() => ({
    ids: [...document.querySelectorAll('#widgets .widget')].map(w => w.dataset.widget),
    note: document.querySelector('.widget-note-input').value,
  }));
  assert.deepEqual(st.ids, ['repos', 'note']);
  assert.equal(st.note, 'keep me');

  // Panel: all items listed, GitHub settings visible while a GitHub widget is active.
  await page.evaluate(() => Widgets.open());
  const rows = await page.$$eval('.widget-row', r => r.map(x => x.dataset.widget));
  assert.equal(rows.length, 9);
  for (const id of NEW_IDS) assert.ok(rows.includes(id), id);
  assert.equal(await page.$eval('.widgets-github-settings', e => e.hidden), false);

  // Remove the GitHub widget: settings hide, username preserved.
  await page.click('button[data-action="remove"][data-widget="repos"]');
  assert.equal(await page.$eval('.widgets-github-settings', e => e.hidden), true);

  // Add every new widget, reorder, save.
  for (const id of NEW_IDS) await page.click(`button[data-action="add"][data-widget="${id}"]`);
  await page.click('button[data-action="move-left"][data-widget="forecast"]');
  // Hidden field with an invalid value must not block save.
  await page.$eval('input[name="githubUsername"]', e => { e.value = 'bad name!'; });
  await page.click('.widgets-panel button[type="submit"]');
  assert.equal(await page.evaluate(() => document.querySelector('#panel')?.open), false, 'panel closes on save');

  const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), WKEY);
  assert.deepEqual(saved.order, ['note', 'focus', 'later', 'workspace', 'countdown', 'forecast', 'calendar']);
  assert.equal(saved.githubUsername, 'octocat');
  assert.equal(saved.note, 'keep me');

  // New card markup.
  for (const id of NEW_IDS) {
    const card = await page.$eval(`#widgets article.widget.widget-${id}[data-widget="${id}"]`, a => ({
      svg: !!a.querySelector('h3 svg'),
      title: a.querySelector('h3 .widget-title')?.textContent,
      headEnd: !!a.querySelector('h3 .widget-head-end'),
      body: !!a.querySelector('.widget-body')?.textContent,
    }));
    assert.ok(card.title, id);
    assert.ok(card.svg && card.headEnd, id);
    assert.ok(card.body, id);
  }
  await page.evaluate(() => Widgets.open());
  await page.click('button[data-action="remove"][data-widget="later"]');
  assert.equal(await page.$$eval('#widgets .widget', w => w.length), 6);
  await page.click('button[data-action="add"][data-widget="repos"]');
  assert.equal(await page.$eval('.widgets-github-settings', e => e.hidden), false);
  assert.equal(await page.$eval('input[name="githubUsername"]', e => e.value), 'octocat');
  await page.click('.widgets-panel button[data-action="close"]');

  // Dial.list(): flat, includes defaults across groups.
  const list = await page.evaluate(() => Dial.list());
  assert.ok(Array.isArray(list) && list.length >= 17);
  assert.ok(list.every(x => Object.keys(x).sort().join() === 'title,url' && /^https?:/.test(x.url)));
  assert.ok(list.some(x => x.title === 'GitHub') && list.some(x => x.title === 'Bluesky'));

  // Suggestion prefs round-trip through readPrefs (boolean allowlist).
  await page.evaluate(() => localStorage.setItem('homebrowser.settings.v1', JSON.stringify({
    suggest: false, suggestHistory: true, suggestTabs: 'yes', suggestOnline: true,
  })));
  const prefs = await page.evaluate(() => readPrefs());
  assert.equal(prefs.suggest, false);
  assert.equal(prefs.suggestHistory, true);
  assert.equal(prefs.suggestTabs, false);
  assert.equal(prefs.suggestOnline, true);
  assert.deepEqual(errors, []);
  await browser.close();
  console.log('catalog: ok');
})().catch(err => { console.error(err); process.exit(1); });
