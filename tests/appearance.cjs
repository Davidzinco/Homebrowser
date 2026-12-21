const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const url = require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href;

(async () => {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({reducedMotion:"reduce"});
    await ctx.route(/^https?:/, route => route.abort());
    const page = await ctx.newPage();
    const other = await ctx.newPage();
    const errors = [];
    for (const p of [page,other]) {
      p.setDefaultTimeout(4000);
      p.on("pageerror", e => errors.push(e.message));
      await p.goto(url);
    }
    const click = s => page.locator(s).click();
    const open = async () => { await click("#settings"); await click("#appearance") };
    const face = () => page.getAttribute("#time","data-face");
    const palette = () => page.getAttribute("#speed-dial","data-ink");
    const opacity = layer => page.locator('.dial [data-brand="youtube"] .' + layer)
      .evaluate(el=>getComputedStyle(el).opacity);
    assert.equal(await face(),"quicksand");
    assert.equal(await palette(),"mist");
    assert.equal(await opacity("soft-ink"),"1");
    await page.locator('.dial a[href*="youtube"]').hover();
    assert.equal(await opacity("full-color"),"1");
    await page.locator('.dial a[href*="youtube"]').focus();
    await page.mouse.move(0,0);
    assert.equal(await opacity("full-color"),"1");
    await open();
    await click("#hour12");
    for (const width of [1280,320]) {
      await page.setViewportSize({width,height:800});
      for (const id of ["quicksand","inter","fredoka","fraunces","mono"]) {
        await click("button[data-face="+id+"]");
        assert.equal(await face(),id);
        const name = await page.textContent("#font-name");
        const check = await page.evaluate(async name => {
          const el = document.getElementById("time");
          const font = getComputedStyle(el).fontFamily;
          const fonts = await document.fonts.load('560 92px "' + name + '"',"09:41");
          return font.includes(name) && fonts.length > 0 &&
            document.getElementById("period").getBoundingClientRect().right <= innerWidth &&
            document.getElementById("panel").scrollWidth <= document.getElementById("panel").clientWidth;
        },name);
        assert.ok(check,name + " at " + width);
      }
    }
    await click('button[data-style="spots"]');
    await click('button[data-ink="color"]');
    assert.equal(await opacity("soft-ink"),"0");
    await click('button[data-ink="mono"]');
    await click("#done");
    await page.reload();
    assert.equal(await face(),"mono");
    assert.equal(await palette(),"mono");
    assert.equal(await page.getAttribute("#speed-dial","data-style"),"spots");
    await other.waitForSelector('#speed-dial[data-ink="mono"]');
    assert.equal(await other.getAttribute("#time","data-face"),"mono");
    await page.locator('.dial a[href*="youtube"]').hover();
    assert.equal(await opacity("full-color"),"0");
    await open();
    await click("#reset");
    assert.equal(await face(),"quicksand");
    assert.equal(await palette(),"mist");
    assert.deepEqual(errors,[]);
    console.log("Clock fonts, icon modes, narrow layout, keyboard, hover, persistence, sync and reset passed.");
  } finally { await browser.close() }
})().catch(e=>{console.error(e);process.exitCode=1});
