"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const INDEX_URL = pathToFileURL(path.resolve(__dirname, "..", "index.html")).href;
const IDB_DELAY_MS = 300;
const CUSTOM_IMAGE = {
  width: 96,
  height: 64,
  hex: "#c8325a",
  r: 200,
  g: 50,
  b: 90,
};

function extractBackgroundUrl(bg) {
  const match = String(bg || "").match(/url\(["']?([^"')]+)["']?\)/);
  return match ? match[1] : null;
}

async function createFreshContext(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.route(/^https?:\/\//, (route) => route.abort());
  return context;
}

function trackPageErrors(page) {
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  return errors;
}

async function readSceneState(page) {
  return page.evaluate(() => {
    const scene = document.getElementById("scene");
    const sceneName = document.getElementById("scene-name");
    let prefScene = null;
    try {
      prefScene = JSON.parse(localStorage.getItem("homebrowser.settings.v1"))?.scene ?? null;
    } catch {}
    return {
      className: scene ? scene.className : null,
      classes: scene ? Array.from(scene.classList) : [],
      inlineBg: scene ? scene.style.backgroundImage : null,
      computedBg: scene ? getComputedStyle(scene).backgroundImage : null,
      sceneName: sceneName ? sceneName.textContent : null,
      prefScene,
    };
  });
}

async function decodeImage(page, url, samplePixel = false) {
  return page.evaluate(
    async ({ src, sample }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const result = { width: img.naturalWidth, height: img.naturalHeight, pixel: null };
      if (sample) {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          const [r, g, b, a] = ctx.getImageData(
            Math.floor(img.naturalWidth / 2),
            Math.floor(img.naturalHeight / 2),
            1,
            1
          ).data;
          result.pixel = { r, g, b, a };
        } catch {
          result.pixel = null;
        }
      }
      return result;
    },
    { src: url, sample: samplePixel }
  );
}

async function openWallpaperPicker(page) {
  if (await page.locator("#wallpaper").isVisible()) {
    await page.click("#wallpaper");
  } else {
    await page.click("#settings");
    await page.click("#panel[open] #change-scene");
  }
  await page.waitForSelector("#panel[open] .scenes", { timeout: 10000 });
}

async function uploadCustomWallpaper(page) {
  await page.waitForFunction(() => typeof window.WallpaperStore?.save === "function", null, {
    timeout: 10000,
  });

  const pngBytes = await page.evaluate(async ({ width, height, hex }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("canvas.toBlob failed"))), "image/png");
    });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, CUSTOM_IMAGE);

  const buffer = Buffer.from(pngBytes);
  await openWallpaperPicker(page);
  await page.waitForSelector("#panel[open] #upload", { state: "attached", timeout: 10000 });
  await page.locator("#upload").setInputFiles({
    name: "custom-solid.png",
    mimeType: "image/png",
    buffer,
  });

  await page.waitForFunction(() => {
    const scene = document.getElementById("scene");
    const panel = document.getElementById("panel");
    if (!scene || (panel && panel.open)) return false;
    const bg = getComputedStyle(scene).backgroundImage || "";
    return scene.classList.contains("custom") && /url\(["']?(?:blob:|data:image\/)/.test(bg);
  }, null, { timeout: 10000 });

  const persisted = await page.evaluate(async () => {
    const blob = await window.WallpaperStore.load();
    const prefs = JSON.parse(localStorage.getItem("homebrowser.settings.v1") || "null");
    return {
      prefScene: prefs?.scene ?? null,
      blobType: blob?.type ?? null,
      blobSize: blob?.size ?? 0,
    };
  });

  assert.equal(persisted.prefScene, "custom", "expected saved preference scene=custom");
  assert.equal(persisted.blobType, "image/png", "expected stored wallpaper MIME image/png");
  assert.equal(persisted.blobSize, buffer.length, "expected stored wallpaper size to match upload");

  return { byteLength: buffer.length };
}

function installStartupObserver({ delayMs }) {
  const state = {
    startedAt: performance.now(),
    sceneInsertedAt: null,
    idbOpenCalls: 0,
    idbOpenStartedAt: null,
    idbOpenFinishedAt: null,
    createdObjectUrls: [],
    violations: [],
    samples: [],
    stopped: false,
  };
  window.__wallpaperStartupObserver = state;

  function inspectScene(scene, reason, extra) {
    if (!scene || state.stopped) return;
    if (state.sceneInsertedAt === null) {
      state.sceneInsertedAt = performance.now();
    }

    const className = typeof scene.className === "string" ? scene.className : "";
    const hasAlpineClass = scene.classList.contains("alpine") || /\balpine\b/i.test(className);
    const inlineBg = scene.style ? scene.style.backgroundImage : "";
    let computedBg = "";
    try {
      computedBg = getComputedStyle(scene).backgroundImage || "";
    } catch {}
    const hasAlpineBg = /alpine\.png/i.test(inlineBg) || /alpine\.png/i.test(computedBg);

    const oldClass = extra && extra.attr === "class" ? String(extra.oldValue || "") : "";
    const oldStyle = extra && extra.attr === "style" ? String(extra.oldValue || "") : "";
    const oldHadAlpineClass = /\balpine\b/i.test(oldClass);
    const oldHadAlpineBg = /alpine\.png/i.test(oldStyle);

    const entry = {
      at: Math.round(performance.now() - state.startedAt),
      reason,
      readyState: document.readyState,
      className,
      inlineBg,
      computedBg,
    };

    const prev = state.samples[state.samples.length - 1];
    if (
      !prev ||
      prev.className !== entry.className ||
      prev.inlineBg !== entry.inlineBg ||
      prev.computedBg !== entry.computedBg ||
      reason === "scene-inserted" ||
      reason === "DOMContentLoaded" ||
      reason === "load" ||
      reason.startsWith("idb-")
    ) {
      state.samples.push(entry);
    }

    if (hasAlpineClass || hasAlpineBg || oldHadAlpineClass || oldHadAlpineBg) {
      state.violations.push({
        ...entry,
        hasAlpineClass,
        hasAlpineBg,
        oldClass: oldHadAlpineClass ? oldClass : undefined,
        oldStyle: oldHadAlpineBg ? oldStyle : undefined,
      });
    }
  }

  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    const url = origCreateObjectURL(obj);
    state.createdObjectUrls.push({
      url,
      at: performance.now(),
      type: obj && obj.type ? obj.type : "",
      size: obj && typeof obj.size === "number" ? obj.size : -1,
    });
    return url;
  };

  if (
    typeof IDBFactory !== "undefined" &&
    IDBFactory.prototype &&
    typeof IDBFactory.prototype.open === "function"
  ) {
    const origOpen = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function () {
      const idb = this;
      const args = arguments;
      const callIndex = ++state.idbOpenCalls;
      if (state.idbOpenStartedAt === null) {
        state.idbOpenStartedAt = performance.now();
      }
      inspectScene(document.getElementById("scene"), "idb-open-called-" + callIndex);

      const proxyReq = new EventTarget();
      const handlers = { upgradeneeded: null, blocked: null, error: null, success: null };
      let realReq = null;

      for (const type of Object.keys(handlers)) {
        Object.defineProperty(proxyReq, "on" + type, {
          configurable: true,
          enumerable: true,
          get() {
            return handlers[type];
          },
          set(fn) {
            if (handlers[type]) proxyReq.removeEventListener(type, handlers[type]);
            handlers[type] = typeof fn === "function" ? fn : null;
            if (handlers[type]) proxyReq.addEventListener(type, handlers[type]);
          },
        });
      }

      Object.defineProperties(proxyReq, {
        readyState: { get() { return realReq ? realReq.readyState : "pending"; } },
        result: { get() { return realReq ? realReq.result : undefined; } },
        error: { get() { return realReq ? realReq.error : null; } },
        transaction: { get() { return realReq ? realReq.transaction : null; } },
        source: { get() { return null; } },
      });

      setTimeout(() => {
        inspectScene(document.getElementById("scene"), "idb-open-timer-" + callIndex);
        realReq = origOpen.apply(idb, args);
        for (const type of ["upgradeneeded", "blocked", "error", "success"]) {
          realReq.addEventListener(type, (origEvent) => {
            if (type === "success" || type === "error") {
              state.idbOpenFinishedAt = performance.now();
            }
            inspectScene(document.getElementById("scene"), "idb-open-" + type + "-before-" + callIndex);
            const evt =
              type === "upgradeneeded" && typeof IDBVersionChangeEvent === "function"
                ? new IDBVersionChangeEvent(type, {
                    oldVersion: origEvent.oldVersion,
                    newVersion: origEvent.newVersion,
                  })
                : new Event(type);
            proxyReq.dispatchEvent(evt);
            inspectScene(document.getElementById("scene"), "idb-open-" + type + "-after-" + callIndex);
          });
        }
      }, delayMs);

      return proxyReq;
    };
  }

  const mo = new MutationObserver((records) => {
    if (state.stopped) return;
    const scene = document.getElementById("scene");
    for (const r of records) {
      if (r.type === "childList" && scene && state.sceneInsertedAt === null) {
        inspectScene(scene, "scene-inserted");
      } else if (r.type === "attributes" && scene) {
        if (r.target === scene) {
          inspectScene(scene, "scene-attr:" + r.attributeName, {
            attr: r.attributeName,
            oldValue: r.oldValue,
          });
        } else if (r.target === document.documentElement || r.target === document.body) {
          inspectScene(scene, r.target.tagName.toLowerCase() + "-attr:" + r.attributeName);
        }
      }
    }
  });
  mo.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
  });

  document.addEventListener("readystatechange", () => {
    inspectScene(document.getElementById("scene"), "readystatechange:" + document.readyState);
  });
  document.addEventListener("DOMContentLoaded", () => {
    inspectScene(document.getElementById("scene"), "DOMContentLoaded");
  });
  window.addEventListener("load", () => {
    inspectScene(document.getElementById("scene"), "load");
  });

  let rafCount = 0;
  function onRaf() {
    if (state.stopped) return;
    rafCount += 1;
    const scene = document.getElementById("scene");
    if (scene) inspectScene(scene, "raf:" + rafCount);
    requestAnimationFrame(onRaf);
  }
  requestAnimationFrame(onRaf);
}

async function testDefaultStartup(browser) {
  const context = await createFreshContext(browser);
  try {
    const page = await context.newPage();
    const pageErrors = trackPageErrors(page);

    await page.goto(INDEX_URL, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const scene = document.getElementById("scene");
      return (
        Boolean(scene) &&
        scene.classList.contains("alpine") &&
        /alpine\.png/i.test(getComputedStyle(scene).backgroundImage || "")
      );
    }, null, { timeout: 10000 });

    const state = await readSceneState(page);
    assert.ok(state.classes.includes("alpine"), `expected alpine class, got "${state.className}"`);
    assert.equal(state.inlineBg, "", `expected empty inline backgroundImage, got "${state.inlineBg}"`);
    assert.match(state.computedBg, /alpine\.png/i, `expected alpine.png background, got "${state.computedBg}"`);
    assert.equal(state.sceneName, "Alpine Dusk");

    const alpineUrl = extractBackgroundUrl(state.computedBg);
    assert.ok(alpineUrl, "expected extractable URL for alpine background");
    const decoded = await decodeImage(page, alpineUrl, false);
    assert.ok(decoded.width > 0 && decoded.height > 0, "expected alpine.png to decode");
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.map(String).join("; ")}`);
  } finally {
    await context.close();
  }
}

async function testCustomReloadNoAlpineFlash(browser) {
  const context = await createFreshContext(browser);
  try {
    const page = await context.newPage();
    const pageErrors = trackPageErrors(page);

    await page.goto(INDEX_URL, { waitUntil: "domcontentloaded" });
    const { byteLength } = await uploadCustomWallpaper(page);

    await page.addInitScript(installStartupObserver, { delayMs: IDB_DELAY_MS });
    await page.reload({ waitUntil: "domcontentloaded" });

    try {
      await page.waitForFunction(() => {
        const obs = window.__wallpaperStartupObserver;
        const scene = document.getElementById("scene");
        if (!obs || !scene || obs.idbOpenFinishedAt === null) return false;
        if (!scene.classList.contains("custom")) return false;
        const bg = getComputedStyle(scene).backgroundImage || "";
        const match = bg.match(/url\(["']?((?:blob:|data:image\/)[^"')]+)["']?\)/);
        if (!match) return false;
        if (obs.createdObjectUrls.length > 0) {
          return obs.createdObjectUrls.some((item) => item.url === match[1]);
        }
        return true;
      }, null, { timeout: 10000 });
    } catch (err) {
      const debugObs = await page.evaluate(() => window.__wallpaperStartupObserver || null);
      throw new Error(
        `Timed out waiting for custom wallpaper after reload: ${err.message}\n` +
          `Observer state: ${JSON.stringify(debugObs, null, 2)}`
      );
    }

    const state = await readSceneState(page);
    const customUrl = extractBackgroundUrl(state.computedBg);
    assert.ok(customUrl, `expected custom URL in computed background, got "${state.computedBg}"`);

    const decoded = await decodeImage(page, customUrl, true);
    assert.equal(decoded.width, CUSTOM_IMAGE.width, "expected custom image width");
    assert.equal(decoded.height, CUSTOM_IMAGE.height, "expected custom image height");
    if (decoded.pixel) {
      assert.equal(decoded.pixel.r, CUSTOM_IMAGE.r, "expected custom image red channel");
      assert.equal(decoded.pixel.g, CUSTOM_IMAGE.g, "expected custom image green channel");
      assert.equal(decoded.pixel.b, CUSTOM_IMAGE.b, "expected custom image blue channel");
      assert.equal(decoded.pixel.a, 255, "expected opaque custom image pixel");
    }

    const obs = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const current = window.__wallpaperStartupObserver;
      current.stopped = true;
      return current;
    });

    assert.ok(obs.sceneInsertedAt !== null, "observer did not see #scene insertion during parse");
    assert.ok(obs.idbOpenCalls >= 1, "expected IndexedDB open call during custom reload");
    const idbElapsed = obs.idbOpenFinishedAt - obs.idbOpenStartedAt;
    assert.ok(
      idbElapsed >= IDB_DELAY_MS - 30,
      `expected IndexedDB delay >= ${IDB_DELAY_MS - 30}ms, observed ${Math.round(idbElapsed)}ms`
    );

    if (obs.violations.length > 0) {
      const summary = obs.violations
        .slice(0, 6)
        .map(
          (v) =>
            `[+${v.at}ms ${v.reason} (${v.readyState})] class="${v.className}" ` +
            `inlineBg="${v.inlineBg}" computedBg="${v.computedBg}"` +
            (v.oldClass ? ` oldClass="${v.oldClass}"` : "") +
            (v.oldStyle ? ` oldStyle="${v.oldStyle}"` : "")
        )
        .join("\n  ");
      assert.fail(
        `Detected ${obs.violations.length} alpine class/background flash observation(s) while custom wallpaper was preferred:\n  ${summary}`
      );
    }

    assert.ok(state.classes.includes("custom"), `expected custom class, got "${state.className}"`);
    assert.ok(!state.classes.includes("alpine"), `did not expect alpine class, got "${state.className}"`);
    assert.equal(state.sceneName, "My wallpaper");

    if (customUrl.startsWith("blob:")) {
      const matched = obs.createdObjectUrls.find((item) => item.url === customUrl);
      assert.ok(matched, `expected #scene background URL "${customUrl}" to match URL.createObjectURL output`);
      assert.equal(matched.type, "image/png", "expected created object URL blob MIME image/png");
      assert.equal(matched.size, byteLength, "expected created object URL blob size to match saved image");
    } else {
      assert.match(customUrl, /^data:image\//, `expected blob: or data:image/ URL, got "${customUrl}"`);
    }

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.map(String).join("; ")}`);
  } finally {
    await context.close();
  }
}

async function testSwitchCustomToBuiltIn(browser) {
  const context = await createFreshContext(browser);
  try {
    const page = await context.newPage();
    const pageErrors = trackPageErrors(page);

    await page.goto(INDEX_URL, { waitUntil: "domcontentloaded" });
    await uploadCustomWallpaper(page);

    async function waitForWallpaperSettlement() {
      await page.evaluate(async () => {
        if (window.WallpaperStore?.load) await window.WallpaperStore.load();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
    }

    // Switch from custom to gradient built-in (aurora) and verify reload persistence.
    await openWallpaperPicker(page);
    await page.click('#panel[open] [data-scene="aurora"]');
    await page.waitForFunction(() => document.getElementById("scene")?.classList.contains("aurora"), null, {
      timeout: 10000,
    });

    let state = await readSceneState(page);
    assert.ok(state.classes.includes("aurora") && !state.classes.includes("custom"));
    assert.equal(state.inlineBg, "");
    assert.doesNotMatch(state.computedBg, /blob:|alpine\.png/i);
    assert.match(state.computedBg, /gradient/i);
    assert.equal(state.sceneName, "Aurora");
    assert.equal(state.prefScene, "aurora");

    await page.reload({ waitUntil: "load" });
    await waitForWallpaperSettlement();
    state = await readSceneState(page);
    assert.ok(state.classes.includes("aurora") && !state.classes.includes("custom"));
    assert.equal(state.inlineBg, "");
    assert.doesNotMatch(state.computedBg, /blob:|alpine\.png/i);
    assert.equal(state.sceneName, "Aurora");

    // Switch to image built-in (alpine) and verify reload persistence while custom blob stays stored.
    await openWallpaperPicker(page);
    await page.click('#panel[open] [data-scene="alpine"]');
    await page.waitForFunction(() => document.getElementById("scene")?.classList.contains("alpine"), null, {
      timeout: 10000,
    });

    state = await readSceneState(page);
    assert.ok(state.classes.includes("alpine") && !state.classes.includes("custom"));
    assert.equal(state.inlineBg, "");
    assert.match(state.computedBg, /alpine\.png/i);
    assert.equal(state.sceneName, "Alpine Dusk");
    assert.equal(state.prefScene, "alpine");

    await page.reload({ waitUntil: "load" });
    await waitForWallpaperSettlement();
    state = await readSceneState(page);
    assert.ok(state.classes.includes("alpine") && !state.classes.includes("custom"));
    assert.equal(state.inlineBg, "");
    assert.match(state.computedBg, /alpine\.png/i);
    assert.equal(state.sceneName, "Alpine Dusk");

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.map(String).join("; ")}`);
  } finally {
    await context.close();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const tests = [
    ["default startup uses alpine wallpaper", testDefaultStartup],
    ["custom wallpaper reload never flashes alpine while IndexedDB loads", testCustomReloadNoAlpineFlash],
    ["switching from custom wallpaper to built-in updates and persists", testSwitchCustomToBuiltIn],
  ];

  let failures = 0;
  try {
    for (const [name, fn] of tests) {
      try {
        await fn(browser);
        console.log(`PASS: ${name}`);
      } catch (err) {
        failures += 1;
        console.error(`FAIL: ${name}`);
        console.error(err && err.stack ? err.stack : String(err));
      }
    }
  } finally {
    await browser.close();
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});
