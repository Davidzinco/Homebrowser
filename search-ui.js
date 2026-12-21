"use strict";

const SearchUI = (() => {
  const sources = [
    ["tabs", "suggestTabs", "Open tabs", "Match titles and URLs in other tabs. Select a match to switch to it."],
    ["history", "suggestHistory", "Browsing history", "Look up previously visited pages on this device."],
    ["online", "suggestOnline", "Google suggestions", "Send text as you type to Google for suggestions, even when another search engine is selected."]
  ];
  const kinds = {
    tab: ["panels-top-left","Switch to tab"], history: ["history","History"],
    shortcut: ["star","Shortcut"], online: ["search","Google"]
  };
  let input, list, timer, controller, rows = [], active = -1;

  function close() {
    clearTimeout(timer);
    controller?.abort();
    list.hidden = true;
    list.replaceChildren();
    rows = [];
    active = -1;
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded","false");
  }

  function sync() {
    close();
    if (!panel.open || !$("suggest")) return;
    $("suggest").checked = prefs.suggest;
    for (const [source,key] of sources) {
      const control = $(key);
      control.checked = prefs[key];
      control.disabled = !Suggestions.available(source) || (!prefs.suggest && !prefs[key]);
    }
  }

  function settings() {
    const content = openPanel("Search", `
      <fieldset class="settings-list">
        ${toggleRow("suggest","Search suggestions")}
        <p class="hint">Show matching shortcuts as you type. Turn off to pause all suggestions and tab switching.</p>
      </fieldset>
      ${sources.map(([source,key,label,hint]) => `
        <fieldset class="settings-list">
          ${toggleRow(key,label)}
          <p class="hint">${Suggestions.available(source) ? hint : "Unavailable here. Requires the browser extension."}</p>
        </fieldset>`).join("")}
      <p class="hint">Each source requires permission. Turn it off to revoke access.</p>
      <div id="access-error" role="alert" hidden>
        <p></p>
        <button type="button" id="manage-extension" hidden>Open Extensions</button>
      </div>`);
    const error = $("access-error");
    const manage = $("manage-extension");
    manage.onclick = async () => {
      try { await chrome.tabs.create({url:"chrome://extensions/"}) }
      catch { error.querySelector("p").textContent = "Open the Extensions page from your browser menu, then click Reload on Homebrowser." }
    };
    sync();
    content.onchange = async e => {
      error.hidden = true;
      const control = e.target;
      const key = control.dataset.toggle;
      const enabled = control.checked;
      if (key === "suggest") {
        save({suggest:enabled});
      } else {
        const [source] = sources.find(row => row[1] === key);
        control.disabled = true;
        let result;
        try {
          result = typeof Suggestions.changeAccess === "function"
            ? await Suggestions.changeAccess(source,enabled)
            : {ok:await Suggestions.setAccess(source,enabled),reason:"reload"};
        }
        catch (err) { result = {ok:false,reason:"error",detail:err.message} }
        if (result.ok || !enabled) save({[key]:enabled});
        if (!result.ok) {
          const messages = {
            reload:"The browser has an older copy of Homebrowser loaded. Click Reload on the Homebrowser card in Extensions, then open a new tab.",
            denied:"The browser did not grant access. Check Homebrowser’s permissions in Extensions.",
            gesture:"The browser needs a direct click. Try the switch again in a new tab.",
            unavailable:"This browser does not support requesting this permission here."
          };
          error.querySelector("p").textContent = messages[result.reason] ||
            (enabled ? "Could not request permission. " : "Could not revoke permission. ") + (result.detail || "Check Homebrowser in Extensions.");
          manage.hidden = !window.chrome?.tabs?.create;
          error.hidden = false;
          error.scrollIntoView({block:"nearest"});
        }
      }
      sync();
    };
  }

  function position() {
    const r = input.form.getBoundingClientRect();
    const below = innerHeight - r.bottom - 18;
    const above = r.top - 18;
    const up = below < 180 && above > below;
    list.classList.toggle("above",up);
    list.style.maxHeight = Math.max(80, Math.min(370, up ? above : below)) + "px";
  }

  function search() {
    close();
    const q = input.value.trim();
    if (!q || !prefs.suggest) return;
    controller = new AbortController();
    const {signal} = controller;
    let local = [], online = [], waiting = prefs.suggestOnline;
    function render() {
      if (signal.aborted || document.activeElement !== input) return;
      // Keep the user's target stable once they start navigating a pending list.
      if (active >= 0 || (!list.hidden && list.matches(":hover"))) return;
      rows = Suggestions.combine(local,online);
      if (!rows.length) return;
      list.innerHTML = rows.map(({type,title,url},i) => {
        const [glyph,label] = kinds[type];
        return `<div id="result-${i}" role="option" aria-selected="false" data-index="${i}">
          ${icon(glyph,17)}<span>${esc(title || url)}${url ? `<small>${esc(url)}</small>` : ""}</span>
          <span class="result-kind">${label}</span></div>`;
      }).join("");
      position();
      list.hidden = false;
      list.scrollTop = 0;
      input.setAttribute("aria-expanded","true");
    }
    // Give autocomplete a short head start on screen, but don't hold local hits
    // until a slow provider times out. A full history must never block a request.
    timer = setTimeout(() => {
      Suggestions.find(q, {
        tabs:prefs.suggestTabs, history:prefs.suggestHistory, signal
      }).catch(() => []).then(results => {
        local = results;
        if (!waiting) render();
      });
      if (waiting) {
        timer = setTimeout(() => { waiting = false; render() },200);
        Suggestions.find(q,{online:true,onlineOnly:true,signal}).catch(() => []).then(results => {
          if (signal.aborted) return;
          clearTimeout(timer);
          waiting = false;
          online = results;
          render();
        });
      }
    },waiting ? 185 : 85);
  }

  async function go(item) {
    const target = item?.url || HomeNavigation.target(item?.title || input.value,prefs.engine);
    close();
    if (!target) return input.focus();
    if (prefs.suggest && prefs.suggestTabs) {
      if (item?.type === "tab") {
        if (!await Suggestions.switchTab(item)) toast("That tab is no longer available.");
        return;
      }
      if (await Suggestions.switchExact(target)) return;
    }
    location.assign(target);
  }

  function init() {
    input = $("query");
    list = $("suggestions");
    input.form.onsubmit = e => { e.preventDefault(); go(rows[active]) };
    input.oninput = e => e.isComposing ? close() : search();
    input.onblur = close;
    input.onclick = () => { if (list.hidden && input.value) search() };
    input.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === "Escape" && !list.hidden) {
        e.preventDefault();
        close();
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (!rows.length) {
        if (list.hidden && input.value) search();
        return;
      }
      e.preventDefault();
      list.children[active]?.setAttribute("aria-selected","false");
      const step = e.key === "ArrowDown" ? 1 : -1;
      active = active < 0 ? (step > 0 ? 0 : rows.length-1) : (active + step + rows.length) % rows.length;
      const option = list.children[active];
      option.setAttribute("aria-selected","true");
      input.setAttribute("aria-activedescendant",option.id);
      option.scrollIntoView({block:"nearest"});
    };
    list.onmousedown = e => e.preventDefault();
    list.onclick = e => {
      const option = e.target.closest("[data-index]");
      if (option) go(rows[option.dataset.index]);
    };
    window.addEventListener("resize",() => { if (!list.hidden) position() });
    async function reconcile() {
      for (const [source,key] of sources) {
        if (prefs[key] && !await Suggestions.granted(source)) {
          save({[key]:false});
          sync();
        }
      }
    }
    window.chrome?.permissions?.onRemoved?.addListener(reconcile);
    reconcile();
  }
  return {init,settings,sync};
})();
