// Isolated Chromium profile. Only local fixtures are served.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname,"..");

(async () => {
  const ctx = await chromium.launchPersistentContext("", {
    channel:"chromium", headless:true, reducedMotion:"reduce",
    args:["--disable-extensions-except="+root,"--load-extension="+root],
    viewport:{width:1366,height:900}
  });
  try {
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror",e=>errors.push(e.message));
    p.setDefaultTimeout(5000);
    const time = Array.from({length:5},(_,i)=>new Date(Date.now()+i*86400000).toISOString().slice(0,10));
    await ctx.route(/^https?:/,r=>{
      if (r.request().url().includes("daily=")) return r.fulfill({json:{
        utc_offset_seconds:0, daily:{time,weather_code:[0,2,3,61,3],
        temperature_2m_min:[19,20,21,20,21],temperature_2m_max:[25,26,29,31,29]}
      }});
      if (r.request().url().includes("example.org")) return r.fulfill({body:"Workspace"});
      return r.abort();
    });
    const click = s=>p.locator(s).click();
    const fill = (name,value)=>p.locator(`#planner-form [name="${name}"]`).fill(value);
    async function add(id,title,fields = {}) {
      await click(".widget-"+id+" [data-do=add] >> nth=0");
      await fill("title",title);
      for (const [name,value] of Object.entries(fields)) await fill(name,value);
      await click("#planner-form .primary");
      await p.locator("#panel").waitFor({state:"hidden"});
    }
    await p.goto("chrome://newtab/");
    const checkDock = async shared => {
      const state = await p.evaluate(() => {
        const layer = id => getComputedStyle(document.getElementById(id),"::before");
        const widgets = document.getElementById("widgets");
        return {
          shared:layer("launch-area").content !== "none",
          standalone:layer("shortcuts").content !== "none",
          widgetFill:getComputedStyle(widgets).backgroundColor,
          equalWidths:layer("speed-dial").width === layer("widgets").width
        };
      });
      assert.equal(state.shared,shared);
      assert.equal(state.standalone,!shared);
      if (shared) {
        assert.equal(state.widgetFill,"rgba(0, 0, 0, 0)");
        assert.equal(state.equalWidths,true);
      }
    };
    await p.locator("#shortcuts .dial").first().waitFor();
    await checkDock(false);
    await click("#settings");
    await click("#manage-widgets");
    for (const id of ["focus","later","workspace","countdown","calendar","forecast"]) {
      await click(`[data-action=add][data-widget="${id}"]`);
      await checkDock(true);
    }
    await click(".widgets-panel .primary");
    await p.locator(".forecast-day").first().waitFor();
    assert.equal(await p.locator(".forecast-day").count(),5);
    await add("focus","Plan the week");
    await click(".widget-focus input");
    await add("later","Read later",{url:"example.org/guide"});
    await add("workspace","Study",{links:"example.org/one\nexample.org/two"});
    await add("countdown","Deadline");
    assert.equal(await p.textContent(".remaining"),"Today");
    await click("[data-do=next]");
    await click("[data-do=today]");
    await click("[data-do=event]");
    await fill("title","Deadline");
    await click("#planner-form .primary");
    await p.reload();
    assert.equal(await p.isChecked(".widget-focus input"),true);
    assert.equal(await p.getAttribute(".widget-later a","href"),"https://example.org/guide");
    assert.equal((await p.textContent("[data-do=event]")).trim(),"Deadline");
    const tabs = Promise.all(["one","two"].map(suffix=>ctx.waitForEvent("page",{
      predicate:tab=>tab.url() === "https://example.org/"+suffix,timeout:5000
    })));
    await click("[data-do=launch]");
    await tabs;
    assert.equal(ctx.pages().filter(t=>t.url().startsWith("https://example.org/")).length,2);
    await click(".widget-later [data-do=edit]");
    await fill("url","javascript:alert(1)");
    await click("#planner-form .primary");
    await p.locator("#planner-form [role=alert]").waitFor();
    await click("#remove-item");
    assert.equal(await p.locator(".widget-later a").count(),0);
    for (const width of [1366,900,390,320]) {
      await p.setViewportSize({width,height:844});
      await checkDock(true);
      assert.deepEqual(await p.evaluate(()=>Array.from(document.querySelectorAll(".widget"))
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
    }
    assert.deepEqual(errors,[]);
    console.log("Dashboard, forecast, persistence, link validation, workspace tabs and responsive grid passed.");
  } finally { await ctx.close() }
})().catch(e=>{console.error(e);process.exitCode=1});
