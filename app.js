"use strict";

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);

function icon(name, size = 18) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icons[name] || ""}</svg>`;
}

const logos = {
  google: '<path fill="#4285f4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3H20c2.3-2.1 3.5-5.1 3.5-8.8"/> <path fill="#34a853" d="M12 24c3.3 0 6-1.1 8-2.9l-3.9-3a7.2 7.2 0 0 1-10.8-3.8H1.2v3.1A12 12 0 0 0 12 24"/> <path fill="#fbbc05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8z"/> <path fill="#ea4335" d="M12 4.7c1.8 0 3.4.6 4.6 1.8L20.1 3A11.7 11.7 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4.1 3.1C6.3 6.8 8.9 4.7 12 4.7"/>',
  youtube: '<rect x=".3" y="3.7" width="23.4" height="16.6" rx="4.6" fill="#ff0033"/><path d="M10 8.4v7.2l6-3.6z" fill="white"/>',
  gmail: '<path fill="#4285F4" d="M0 6h5v15H1.8A1.8 1.8 0 0 1 0 19z"/><path fill="#34a853" d="M19 6h5v13a2 2 0 0 1-2 2h-3z"/><path fill="#ea4335" d="M5 4.7 12 10l7-5.3v6.1l-7 5.3-7-5.3z"/><path fill="#c5221f" d="M0 7V5.5Q.5 1.8 4 4l1 .7v6.1z"/><path fill="#fbbc04" d="M24 7V5.5Q23.5 1.8 20 4l-1 .7v6.1z"/>',
  figma: '<path fill="#f24e1e" d="M12 0H8a4 4 0 0 0 0 8h4z"/><path fill="#ff7262" d="M12 0h4a4 4 0 0 1 0 8h-4z"/><path fill="#a259ff" d="M12 8H8a4 4 0 0 0 0 8h4z"/><circle fill="#1abcfe" cx="16" cy="12" r="4"/><path fill="#0acf83" d="M12 16H8a4 4 0 1 0 4 4z"/>',
  spotify:'<circle cx="12" cy="12" r="11.8" fill="#101518"/>' + marks.spotify,
  bing:'<path fill="#65e2ff" d="M5 0l5 2v15l7-4-4-2-2-5 10 4v6L10 24l-5-3z"/>'
};

const colors = {spotify:"#1ed760",monkeytype:"#ffce33",discord:"#8d93ff",reddit:"#ff6635",instagram:"#ff96bc",whatsapp:"#39ec82",telegram:"#63cdff",bluesky:"#60c2ff",stackoverflow:"#ff9049",googledrive:"#9fe095",brave:"#ff8657",duckduckgo:"#ffa080"};
function logo(key, size = 24, shortcut = false) {
  const original = logos[key] || marks[key];
  const art = shortcut
    ? `<g class="full-color">${original}</g><g class="soft-ink">${marks[key]}</g>`
    : original;
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" data-brand="${key}" fill="${colors[key] || '#fff'}">${art}</svg>`;
}
function brand(url, title) {
  const host = new URL(url).hostname.replace(/^www\./,"");
  const key = {"mail.google.com":"gmail","drive.google.com":"googledrive","bsky.app":"bluesky",
    "notion.so":"notion","youtu.be":"youtube"}[host] || host.split(".").at(-2);
  return Object.hasOwn(marks,key) ? logo(key,24,true) : `<span class="initial">${esc([...title][0]?.toUpperCase() || "?")}</span>`;
}

const panel = $("panel");
let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").hidden = true, 3500);
}
function closePanel() { panel.close() }
let settingsOrigin = "";
function openPanel(title, html) {
  if (!panel.open) settingsOrigin = "";
  $("back").hidden = !settingsOrigin;
  $("panel-title").textContent = title;
  // Replace the container too, discarding handlers from the preceding panel.
  const content = document.createElement("div");
  content.id = "panel-content";
  content.innerHTML = html;
  $("panel-content").replaceWith(content);
  panel.append($("toast"));
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
  return content;
}
$("close").onclick = closePanel;
panel.onclose = () => document.body.append($("toast"));
panel.onclick = e => {
  const r = panel.getBoundingClientRect();
  if (e.target === panel && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) closePanel();
};
for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = icon(el.dataset.icon,el.id === "go" ? 21 : 18);

const defaults = {
  name:"", hour12:false, scene:"alpine", engine:"google", dim:18, blur:24, tint:24, weight:560,
  shortcutStyle:"dock", shortcutBlurs:{}, clockFont:"quicksand", iconStyle:"mist",
  autoHide:true, showWallpaper:false, showWidgets:false, showZen:false, showGreeting:true,
  zen:false, weather:true, place:{name:"Jakarta",country:"Indonesia",latitude:-6.21,longitude:106.85},
  suggest:true, suggestHistory:false, suggestTabs:false, suggestOnline:false
};
const prefKey = "homebrowser.settings.v1";
const engines = {google:"Google", duckduckgo:"DuckDuckGo", bing:"Bing", brave:"Brave"};
const scenes = { alpine:"Alpine Dusk", aurora:"Aurora", ember:"Ember", midnight:"Midnight", custom:"My wallpaper" };
const shortcutStyles = {
  dock:{label:"Dock", ratio:.75},
  spots:{label:"Per icon", ratio:.5},
  fade:{label:"Soft fade", ratio:.5},
  plain:{label:"Plain", ratio:0}
};
const clockFonts = {quicksand:"Quicksand", inter:"Inter", fredoka:"Fredoka", fraunces:"Fraunces", mono:"JetBrains Mono"};
const iconStyles = {mist:"Mist", color:"Original", mono:"Mono"};
function shortcutBlur() {
  const {shortcutStyle,shortcutBlurs,blur} = prefs;
  return shortcutBlurs[shortcutStyle] ?? blur * shortcutStyles[shortcutStyle].ratio;
}
function readPrefs() {
  const result = {...defaults, shortcutBlurs:{}};
  try {
    const data = JSON.parse(localStorage.getItem(prefKey));
    if (!data) return result;
    for (const key of ["hour12","zen","weather","autoHide","showWallpaper","showWidgets","showZen","showGreeting",
        "suggest","suggestHistory","suggestTabs","suggestOnline"]) {
      if (typeof data[key] === "boolean") result[key] = data[key];
    }
    for (const [key,min,max] of [["weight",300,700],["tint",0,85],["blur",0,50],["dim",0,80]]) {
      if (Number.isFinite(data[key])) result[key] = Math.min(max,Math.max(min,data[key]));
    }
    if (Number.isFinite(data.imageRevision)) result.imageRevision = data.imageRevision;
    if (typeof data.name === "string") result.name = data.name.slice(0,32);
    if (Object.hasOwn(scenes,data.scene)) result.scene = data.scene;
    if (Object.hasOwn(engines,data.engine)) result.engine = data.engine;
    if (typeof data.shortcutStyle === "string" && Object.hasOwn(shortcutStyles,data.shortcutStyle)) {
      result.shortcutStyle = data.shortcutStyle;
    }
    if (typeof data.clockFont === "string" && Object.hasOwn(clockFonts,data.clockFont)) result.clockFont = data.clockFont;
    if (typeof data.iconStyle === "string" && Object.hasOwn(iconStyles,data.iconStyle)) result.iconStyle = data.iconStyle;
    for (const [id,style] of Object.entries(shortcutStyles)) {
      const value = data.shortcutBlurs?.[id];
      if (style.ratio && Number.isFinite(value)) result.shortcutBlurs[id] = Math.min(50,Math.max(0,value));
    }
    const place = data.place;
    if (typeof place?.name === "string" && Number.isFinite(place.latitude) &&
        Number.isFinite(place.longitude)) result.place = place;
  } catch { /* The defaults also work without browser storage. */ }
  return result;
}
let prefs = readPrefs();
function save(changes) {
  Object.assign(prefs,changes);
  try { localStorage.setItem(prefKey,JSON.stringify(prefs)) }
  catch { toast("Settings could not be saved in this browser.") }
}
function tick() {
  const clock = HomeTime.format(new Date(), prefs.name, prefs.hour12);
  for (const id of ["period","date","greeting"]) $(id).textContent = clock[id];
  $("time").innerHTML = clock.time.replace(":", '<span class="colon">:</span>');
  $("time").dateTime = new Date().toISOString();
}
function updateClock() {
  tick();
  setTimeout(updateClock,60020 - Date.now() % 60000);
}
function setZen(zen) {
  document.body.classList.toggle("zen",zen);
  $("zen").innerHTML = icon(zen ? "minimize" : "maximize");
  $("zen").title = zen ? "Exit Zen mode (Esc)" : "Zen mode (Z)";
  $("zen").setAttribute("aria-label",$("zen").title);
  syncVisibility();
}
function toggleZen() {
  save({zen:!prefs.zen});
  setZen(prefs.zen);
}
$("zen").onclick = toggleZen;

function syncVisibility() {
  $("welcome").hidden = !prefs.showGreeting;
  $("wallpaper").hidden = prefs.zen || !prefs.showWallpaper;
  $("add-widget").hidden = prefs.zen || !prefs.showWidgets;
  $("zen").hidden = !prefs.showZen;
  $("zen").parentElement.hidden = $("add-widget").hidden && $("zen").hidden;
  $("settings").classList.toggle("auto-hide",prefs.autoHide);
  if (panel.open) {
    for (const input of panel.querySelectorAll("[data-toggle]")) {
      input.checked = prefs[input.dataset.toggle];
    }
    if ($("widget-count")) $("widget-count").textContent = widgetSummary();
  }
}

function selectEngine() {
  $("engine").innerHTML = logo(prefs.engine,23) + icon("chevron-down",14);
  $("engine").title = engines[prefs.engine];
  $("engines").innerHTML = Object.entries(engines).map(([id,name]) =>
    `<button type="button" data-id="${id}" aria-pressed="${prefs.engine === id}">${logo(id,18)}${name}</button>`).join("");
}
function showEngines(show) {
  $("engine").setAttribute("aria-expanded",show);
  $("engines").hidden = !show;
}
$("engine").onclick = () => showEngines($("engines").hidden);
$("engines").onclick = e => {
  const btn = e.target.closest("button");
  if (!btn) return;
  save({engine:btn.dataset.id});
  selectEngine();
  showEngines(false);
  $("query").focus();
};
for (const event of ["pointerdown","focusin"]) document.addEventListener(event, e => {
  if (!e.target.closest("#engine,#engines")) showEngines(false);
});
SearchUI.init();
document.addEventListener("keydown",e => {
  if (panel.open || e.altKey || e.isComposing || e.defaultPrevented) return;
  if (e.key === "Escape") {
    if (!$("engines").hidden) { showEngines(false); $("engine").focus() }
    else if (e.target === $("query")) { $("query").value = ""; $("query").blur() }
    else if (prefs.zen) toggleZen();
  }
  const editing = e.target.matches("input,textarea,select,[contenteditable]");
  const mod = e.ctrlKey || e.metaKey;
  if (!mod && !editing && e.key === "," && !e.repeat) {
    e.preventDefault();
    openSettings();
  } else if ((mod && e.key.toLowerCase() === "k") || (!editing && e.key === "/")) {
    e.preventDefault();
    $("query").select();
  } else if (!mod && !editing && e.key.toLowerCase() === "z" && !e.repeat) toggleZen();
});

let weatherRequest = 0;
function weatherIcon(code, day, size = 42) {
  const glyph = code >= 95 ? "cloud-lightning" : code >= 85 || (code >= 71 && code < 80) ? "snowflake"
    : code >= 61 ? "cloud-rain" : code >= 51 ? "cloud-drizzle" : code >= 45 ? "cloud-fog"
    : code === 3 ? "cloud" : code ? (day ? "cloud-sun" : "cloud-moon") : (day ? "sun" : "moon");
  return icon(glyph,size);
}
async function updateWeather(force = false) {
  WidgetViews.forecast(force);
  const request = ++weatherRequest;
  $("weather").hidden = !prefs.weather;
  if (!prefs.weather) return;
  const place = prefs.place;
  $("city").innerHTML = `<span>${esc(place.name)}</span>${icon("chevron-down",13)}`;
  if (!$("temperature").textContent) {
    $("condition").innerHTML = icon("cloud",40);
    $("temperature").textContent = "…";
  }
  try {
    const {temperature,code,isDay,label,stale} = await Weather.current(place,force);
    if (request !== weatherRequest) return;
    $("condition").innerHTML = weatherIcon(code,isDay);
    $("temperature").textContent = temperature + "°C";
    $("weather").title = label + (stale ? " · Last saved reading" : "") + " · Open-Meteo";
    if (stale) $("city").append(" · cached");
  } catch {
    if (request !== weatherRequest) return;
    $("condition").innerHTML = icon("cloud",40);
    $("temperature").textContent = "—°C";
    $("weather").title = "Weather unavailable. Click to retry or choose another city.";
  }
  $("weather").setAttribute("aria-label",`${place.name}, ${ $("temperature").textContent }, ${ $("weather").title }. Change location`);
}
$("weather").onclick = () => {
  const content = openPanel("Weather",`
    <div class="row"><div><strong>${esc(prefs.place.name)}, ${esc(prefs.place.country)}</strong>
    <p class="hint">${esc($("temperature").textContent)} · ${esc($("weather").title)}</p></div>
    <button id="refresh" aria-label="Refresh weather">${icon("refresh-cw")}</button></div>
    <form id="places"><label>Change city<input type="search" placeholder="Search for a city" minlength="2" maxlength="100" required></label>
    <button class="primary">${icon("search")} Search</button></form>
    <div id="results" role="status"></div>
    <p class="hint">Weather by <a href="https://open-meteo.com/">Open-Meteo</a>. Location data by <a href="https://www.geonames.org/">GeoNames</a>.</p>`);
  $("refresh").onclick = () => { closePanel(); updateWeather(true) };
  let searchId = 0;
  $("places").onsubmit = async e => {
    e.preventDefault();
    const output = content.querySelector("#results");
    const currentId = ++searchId;
    output.textContent = "Searching…";
    try {
      const places = await Weather.search(content.querySelector("input").value);
      if (currentId !== searchId) return;
      output.textContent = places.length ? "" : "No cities found. Try another name.";
      for (const place of places) {
        const option = document.createElement("button");
        option.innerHTML = icon("map-pin",16) + esc(place.name + ", " + place.country);
        option.onclick = () => {
          save({place});
          closePanel();
          $("temperature").textContent = "";
          updateWeather();
        };
        output.append(option);
      }
    } catch {
      if (currentId === searchId) output.textContent = "Could not load cities. Check your connection and try again.";
    }
  };
};

let customUrl, wallpaperPending = true, wallpaperToken = 0;
function setWallpaperUrl(url) {
  if (customUrl) URL.revokeObjectURL(customUrl);
  customUrl = url;
}
function paint() {
  // While the saved image is still loading, keep the neutral CSS base instead of flashing a default scene.
  const scene = prefs.scene === "custom" && !customUrl && !wallpaperPending ? "alpine" : prefs.scene;
  $("scene").className = scene;
  $("scene").style.backgroundImage = scene === "custom" && customUrl ? `url("${customUrl}")` : "";
  $("scene-name").textContent = scenes[scene];
  if ($("current-scene")) $("current-scene").textContent = scenes[scene];
  const dial = $("speed-dial");
  dial.dataset.style = prefs.shortcutStyle;
  dial.dataset.ink = prefs.iconStyle;
  $("time").dataset.face = prefs.clockFont;
  dial.style.setProperty("--shortcut-blur", shortcutBlur() + "px");
  if (panel.open && $("shortcut-options")) syncShortcutOptions();
  for (const [prop,unit] of [["blur","px"],["tint","%"],["dim","%"],["weight",""]]) {
    document.documentElement.style.setProperty("--" + prop, prefs[prop] + unit);
  }
}
async function decodeWallpaper(blob) {
  if (!blob) return null;
  const image = new Image(), url = URL.createObjectURL(blob);
  try { image.src = url; await image.decode(); return url }
  catch (error) { URL.revokeObjectURL(url); throw error }
}
async function loadWallpaper() {
  const token = ++wallpaperToken;
  let url = null, failed = false;
  wallpaperPending = true;
  try { url = await decodeWallpaper(await WallpaperStore.load()) }
  catch { failed = true }
  // A newer load, upload or removal started meanwhile: never let this older result win.
  if (token !== wallpaperToken) { if (url) URL.revokeObjectURL(url); return }
  wallpaperPending = false;
  if (!failed) setWallpaperUrl(url);
  paint();
  if ((failed || !url) && prefs.scene === "custom") toast("Could not load the saved wallpaper.");
}
function openWallpapers() {
  const content = openPanel("Wallpaper",`
    <div class="scenes">${Object.entries(scenes).filter(([id]) => id !== "custom" || customUrl).map(([id,title]) =>
      `<button data-scene="${id}" class="${id}" aria-pressed="${id === $("scene").className}"><span>${title}</span></button>`).join("")}</div>
    <input hidden type="file" id="upload" accept="image/jpeg,image/png,image/webp,image/avif">
    <button class="primary" id="choose">${icon("upload")} Choose an image</button>
    <p class="hint">JPG, PNG, WebP or AVIF up to 15 MB. Saved only on this device.</p>
    ${customUrl ? '<button class="danger" id="forget">Remove my image</button>' : ''}`);
  if (customUrl) {
    content.querySelector(".custom").style.backgroundImage = `url("${customUrl}")`;
    $("forget").onclick = async () => {
      try {
        await WallpaperStore.clear();
        wallpaperToken++;
        wallpaperPending = false;
        setWallpaperUrl(null);
        save({scene:prefs.scene === "custom" ? "alpine" : prefs.scene, imageRevision:Date.now()});
        paint();
        if (content.isConnected) openWallpapers();
      } catch { toast("Could not remove the image.") }
    };
  }
  for (const item of content.querySelectorAll("[data-scene]")) item.onclick = () => {
    save({scene:item.dataset.scene});
    paint();
    closePanel();
  };
  $("choose").onclick = () => $("upload").click();
  $("upload").onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      await WallpaperStore.save(file);
      save({scene:"custom",imageRevision:Date.now()});
      await loadWallpaper();
      if (content.isConnected) closePanel();
    } catch (error) { toast(error.message) }
    e.target.value = "";
  };
}
$("wallpaper").onclick = openWallpapers;
function slider(id, name, max, unit = "%", min = 0, value = prefs[id]) {
  return `<label class="range"><span>${name}<output>${value}${unit}</output></span>
    <input type="range" id="${id}" aria-label="${name}" min="${min}" max="${max}" value="${value}" data-unit="${unit}"></label>`;
}
function updateSlider(input) {
  input.style.setProperty("--progress",100 * (input.value - input.min) / (input.max - input.min) + "%");
  input.parentElement.querySelector("output").textContent = input.value + input.dataset.unit;
}
function typeOptions() {
  const sample = ["youtube","spotify","figma"].map(key => logo(key,16,true)).join("");
  return `<fieldset id="clock-font" class="appearance-choice">
    <legend>Clock font <output id="font-name"></output></legend>
    <div class="face-picker">${Object.entries(clockFonts).map(([id,name]) =>
      `<button type="button" data-face="${id}" aria-label="${name}" title="${name}">09:41</button>`
    ).join("")}</div>
  </fieldset>${slider("weight","Clock weight",700,"",300)}
  <fieldset id="icon-style" class="appearance-choice">
    <legend>Shortcut icons</legend>
    <div class="ink-picker">${Object.entries(iconStyles).map(([id,name]) =>
      `<button type="button" data-ink="${id}"><span>${sample}</span>${name}</button>`
    ).join("")}</div>
  </fieldset>`;
}
function shortcutOptions() {
  const symbols = ["github","youtube","spotify"].map(key => `<span>${logo(key,12,true)}</span>`).join("");
  return `<fieldset id="shortcut-options"><legend>Shortcut style</legend>
    <div class="style-picker">${Object.entries(shortcutStyles).map(([id,style]) =>
      `<button type="button" data-style="${id}">
        <span class="style-sample" aria-hidden="true"><span>${symbols}</span></span>
        ${style.label}
      </button>`).join("")}</div>
    ${slider("shortcut-blur","Shortcut blur",50,"px",0,Math.round(shortcutBlur()))}
  </fieldset>`;
}
function syncShortcutOptions() {
  $("shortcut-options").dataset.ink = prefs.iconStyle;
  $("font-name").textContent = clockFonts[prefs.clockFont];
  for (const button of $("clock-font").querySelectorAll("button")) {
    button.setAttribute("aria-pressed",button.dataset.face === prefs.clockFont);
  }
  for (const button of $("icon-style").querySelectorAll("button")) {
    button.setAttribute("aria-pressed",button.dataset.ink === prefs.iconStyle);
  }
  for (const button of $("shortcut-options").querySelectorAll("button")) {
    button.setAttribute("aria-pressed",button.dataset.style === prefs.shortcutStyle);
  }
  const input = $("shortcut-blur");
  input.disabled = prefs.shortcutStyle === "plain";
  input.value = Math.round(shortcutBlur());
  updateSlider(input);
}
function widgetSummary() {
  const count = $("widgets").childElementCount;
  return count ? count + " active" : "None";
}
function toggleRow(key,label,id=key) {
  return `<label class="row">${label}<input type="checkbox" id="${id}" data-toggle="${key}" ${prefs[key] ? "checked" : ""}></label>`;
}
function openSettings() {
  settingsOrigin = "";
  const content = openPanel("Settings",`
    <div class="settings-links">
      <button id="change-scene">${icon("image")}Wallpaper <span id="current-scene">${esc($("scene-name").textContent)}</span>${icon("chevron-right",16)}</button>
      <button id="manage-widgets">${icon("layout-grid")}Widgets <span id="widget-count">${widgetSummary()}</span>${icon("chevron-right",16)}</button>
      <button id="appearance">${icon("sliders-horizontal")}Appearance <span>Clock & blur</span>${icon("chevron-right",16)}</button>
      <button id="search-settings">${icon("search")}Search <span>Suggestions</span>${icon("chevron-right",16)}</button>
    </div>
    <fieldset class="settings-list">
      <legend>New tab</legend>
      ${toggleRow("showGreeting","Greeting and date")}
      ${toggleRow("weather","Weather","weatherToggle")}
      ${toggleRow("zen","Zen mode","zenToggle")}
    </fieldset>
    <fieldset class="settings-list">
      <legend>Bottom controls</legend>
      ${toggleRow("showWallpaper","Wallpaper button")}
      ${toggleRow("showWidgets","Widgets button")}
      ${toggleRow("showZen","Zen button")}
      ${toggleRow("autoHide","Auto-hide settings")}
    </fieldset>
    <p class="hint">Move to the bottom-right corner or press <kbd>,</kbd> to open settings. On touchscreens, tap the corner.</p>`);
  const destinations = {"change-scene":openWallpapers,"manage-widgets":() => Widgets.open(),appearance:openAppearance,"search-settings":SearchUI.settings};
  for (const [id,open] of Object.entries(destinations)) {
    $(id).onclick = () => {
      settingsOrigin = id;
      open();
      $("back").focus({preventScroll:true});
    };
  }
  content.onchange = e => {
    const key = e.target.dataset.toggle;
    if (!key) return;
    save({[key]:e.target.checked});
    if (key === "weather") updateWeather();
    if (key === "zen") setZen(prefs.zen);
    else syncVisibility();
  };
}
$("settings").onclick = openSettings;
$("back").onclick = () => {
  const origin = settingsOrigin;
  openSettings();
  $(origin)?.focus();
};
function openAppearance() {
  const content = openPanel("Appearance",`
    <label>Display name<input id="name" value="${esc(prefs.name)}" maxlength="32" placeholder="Your name" autocomplete="off"></label>
    <label class="row">12-hour clock<input type="checkbox" id="hour12" ${prefs.hour12?"checked":""}></label>
    ${typeOptions()}
    ${shortcutOptions()}
    ${slider("blur","Background blur",50,"px")}
    ${slider("tint","Control dimming",85)}
    ${slider("dim","Wallpaper dimming",80)}
    <div class="actions"><button id="reset">Reset appearance</button><button class="primary" id="done">Done</button></div>`);
  $("done").onclick = closePanel;
  $("reset").onclick = () => {
    save({blur:defaults.blur, dim:defaults.dim, tint:defaults.tint, weight:defaults.weight, scene:defaults.scene,
      shortcutStyle:defaults.shortcutStyle, shortcutBlurs:{}, clockFont:defaults.clockFont, iconStyle:defaults.iconStyle});
    paint();
    openAppearance();
  };
  $("name").oninput = e => { save({name:e.target.value}); tick() };
  $("hour12").onchange = e => { save({hour12:e.target.checked}); tick() };
  syncShortcutOptions();
  for (const [id,attr,key] of [["clock-font","face","clockFont"],["icon-style","ink","iconStyle"],["shortcut-options","style","shortcutStyle"]]) {
    $(id).onclick = e => {
      const button = e.target.closest("button");
      if (!button) return;
      save({[key]:button.dataset[attr]});
      paint();
    };
  }
  for (const input of content.querySelectorAll('[type="range"]')) {
    updateSlider(input);
    input.oninput = () => {
      updateSlider(input);
      if (input.id === "shortcut-blur") {
        save({shortcutBlurs:{...prefs.shortcutBlurs,[prefs.shortcutStyle]:input.valueAsNumber}});
      } else {
        save({[input.id]:input.valueAsNumber});
      }
      paint();
    };
  }
}

updateClock();
paint();
loadWallpaper();
setZen(prefs.zen);
selectEngine();
updateWeather();
setInterval(() => { if (!document.hidden) updateWeather() },15 * 60 * 1000);
document.addEventListener("visibilitychange",() => {
  if (!document.hidden) { tick(); updateWeather() }
});
window.addEventListener("storage",e => {
  if (e.key !== prefKey && e.key !== null) return;
  const old = prefs;
  prefs = readPrefs();
  SearchUI.sync();
  if (old.imageRevision !== prefs.imageRevision) loadWallpaper();
  if (old.engine !== prefs.engine) selectEngine();
  if (old.zen !== prefs.zen) setZen(prefs.zen);
  else syncVisibility();
  if (old.weather !== prefs.weather || JSON.stringify(old.place) !== JSON.stringify(prefs.place)) updateWeather();
  tick();
  paint();
});
Dial.init();
Widgets.init();
$("add-widget").onclick = () => Widgets.open();
