// Chromium UI test with fake permissions, tabs, history and network in a fresh local context.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const url = require("node:url").pathToFileURL(require("node:path").resolve(__dirname,"../index.html")).href;
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1280,height:800},reducedMotion:"reduce"});
    const errors = [], requests = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    await page.addInitScript(()=>{
      const granted = new Set();
      const key = d=>(d.permissions || d.origins)[0];
      const tab = {id:12,windowId:6,url:"https://example.org/work",title:"Example workspace"};
      window.actions = [];
      Object.assign(window.chrome ||= {},{
        permissions:{
          contains:async d=>granted.has(key(d)),
          request:async d=>{if(window.deny) return false; granted.add(key(d)); return true},
          remove:async d=>granted.delete(key(d))
        },
        tabs:{
          getCurrent:async()=>({id:3,windowId:1}),query:async()=>[tab],
          get:async()=>tab, update:async id=>actions.push("tab"+id)
        },
        windows:{update:async id=>actions.push("window"+id)},
        history:{search:async({text})=>text.startsWith("packed")
          ? Array.from({length:10},(_,i)=>({url:"https://example.org/"+i,title:text+" visit "+i}))
          : [{url:"https://example.org/past",title:"Example visit"}]}
      });
    });
    await page.route(/^https?:/,async r=>{
      const u = new URL(r.request().url());
      if (u.hostname !== "suggestqueries.google.com") return r.abort();
      const q = u.searchParams.get("q");
      requests.push(q);
      if (q==="packed offline") return r.abort();
      if (q==="packed slow") await new Promise(resolve=>setTimeout(resolve,600));
      const matches=q.startsWith("packed") ? Array.from({length:7},(_,i)=>q+" idea "+i) : [q+" tutorial"];
      await r.fulfill({json:[q,matches],headers:{"access-control-allow-origin":"*"}});
    });
    const click = s=>page.locator(s).click();
    const query = q=>page.fill("#query",q);
    const option = title=>page.locator("#suggestions [role=option]").filter({hasText:title}).first();
    const settings = async()=>{await click("#settings");await click("#search-settings")};
    await page.goto(url);
    await query("gith");
    await option("GitHub").waitFor();
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.getAttribute("#query","aria-activedescendant"),"result-0");
    await page.keyboard.press("Escape");
    assert.equal(await page.inputValue("#query"),"gith");
    assert.deepEqual(requests,[]);
    await settings();
    await page.evaluate(()=>{ chrome.runtime = {getManifest:()=>({version:"1.3.1",manifest_version:3})} });
    await click("#suggestOnline");
    await page.locator("#access-error").waitFor();
    assert.match(await page.innerText("#access-error"),/Reload/);
    assert.equal(await page.isChecked("#suggestOnline"),false);
    await page.evaluate(()=>{ delete chrome.runtime });
    await page.evaluate(()=>window.deny=true);
    await click("#suggestHistory");
    await page.waitForFunction(()=>!document.querySelector("#suggestHistory").checked);
    assert.match(await page.innerText("#access-error"),/did not grant/);
    await page.evaluate(()=>window.deny=false);
    for (const id of ["suggestHistory","suggestOnline","suggestTabs"]) await click("#"+id);
    assert.equal(await page.isVisible("#access-error"),false);
    await click("#close");
    await query("example");
    for (const s of ["History","Switch to tab","tutorial"]) await option(s).waitFor();
    assert.match(await page.innerText("#result-0"),/example tutorial/);
    await option("Switch to tab").click();
    await page.waitForFunction(()=>actions.length===2);
    await query("https://example.org/work");
    await page.keyboard.press("Enter");
    await page.waitForFunction(()=>actions.length===4);
    assert.deepEqual(await page.evaluate(()=>actions),["tab12","window6","tab12","window6"]);
    assert.deepEqual(requests,["example"]);
    await query("packed");
    await option("packed idea 0").waitFor();
    assert.deepEqual(await page.locator(".result-kind").allTextContents(),
      ["Google","Google","Google","Google","Google","History","History"]);
    await query("packed offline");
    await option("packed offline visit").waitFor();
    assert.equal(await page.locator(".result-kind").count(),7);
    await query("packed slow");
    await option("packed slow visit").waitFor();
    await page.keyboard.press("ArrowDown");
    const selected=await page.innerText('#suggestions [aria-selected=true]');
    await page.waitForTimeout(650);
    assert.equal(await page.innerText('#suggestions [aria-selected=true]'),selected);
    const beforePause=requests.slice();
    await settings();
    await click("#suggest");
    await click("#close");
    await query("github");
    await page.waitForTimeout(400);
    assert.equal(await page.isVisible("#suggestions"),false);
    assert.deepEqual(requests,beforePause);
    await page.reload();
    await settings();
    assert.equal(await page.isChecked("#suggest"),false);
    assert.equal(await page.isChecked("#suggestHistory"),false);
    assert.deepEqual(errors,[]);
    console.log("Search controls, opt-in, shortcuts, history, online suggestions, switching and keyboard passed.");
  } finally { await browser.close() }
})().catch(e=>{console.error(e);process.exitCode=1});
