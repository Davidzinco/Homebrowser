(function (global) {
  "use strict";

  const STORAGE_KEY = "homebrowser.widgets.v1";
  const USERNAME_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const CONTRIB_WEEKS = 22;
  const DAY_MS = 86400000;
  const NOTE_SAVE_DELAY_MS = 250;

  const CATALOG = [
    { id: "note", title: "Quick note", desc: "Local scratchpad", icon: "sticky-note", github: false },
    { id: "contributions", title: "GitHub contributions", desc: "Compact activity grid", icon: "grid-2x2", github: true },
    { id: "repos", title: "Recent projects", desc: "Latest public GitHub repos", icon: "git-branch", github: true },
    { id: "focus", title: "Daily focus", desc: "Today's priorities", icon: "list-checks", github: false },
    { id: "later", title: "Continue later", desc: "Pages saved for later", icon: "bookmark", github: false },
    { id: "workspace", title: "Workspace", desc: "Open a set of shortcuts together", icon: "briefcase-business", github: false },
    { id: "countdown", title: "Countdown", desc: "Days until an event", icon: "timer", github: false },
    { id: "calendar", title: "Mini calendar", desc: "This month at a glance", icon: "calendar-days", github: false },
    { id: "forecast", title: "Weather forecast", desc: "Upcoming days for your place", icon: "cloud-sun", github: false }
  ];
  const CATALOG_BY_ID = Object.fromEntries(CATALOG.map(function (w) { return [w.id, w]; }));

  let dateFormatter = null;
  try {
    dateFormatter = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC"
    });
  } catch (_) {}

  let stateLoaded = false;
  let state = { order: [], githubUsername: "", note: "" };
  let boundContainer = null;
  let pagehideBound = false;
  let noteSaveTimer = null;
  let noteStatusTimer = null;

  const memData = Object.create(null);
  const reqSeq = { contributions: 0, repos: 0 };

  function svgIcon(name, size) {
    return typeof icon === "function" ? icon(name, size) : "";
  }

  function escapeHtml(value) {
    if (typeof esc === "function") return esc(value);
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function notify(msg) {
    if (typeof toast === "function") toast(msg);
  }

  function showPanel(title, html) {
    return typeof openPanel === "function" ? openPanel(title, html) : null;
  }

  function hidePanel() {
    if (typeof closePanel === "function") closePanel();
  }

  function closest(event, selector) {
    let target = event.target;
    if (target && target.nodeType !== 1) target = target.parentElement;
    return target && typeof target.closest === "function" ? target.closest(selector) : null;
  }

  function getStorage() {
    try {
      return (global && global.localStorage) || (typeof localStorage !== "undefined" ? localStorage : null);
    } catch (_) {
      return null;
    }
  }

  function loadState() {
    const fresh = { order: [], githubUsername: "", note: "" };
    const storage = getStorage();
    if (!storage) return fresh;
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || "null");
      if (!parsed || typeof parsed !== "object") return fresh;
      if (Array.isArray(parsed.order)) {
        const seen = Object.create(null);
        for (let i = 0; i < parsed.order.length; i++) {
          const id = parsed.order[i];
          if (typeof id === "string" && Object.hasOwn(CATALOG_BY_ID, id) && !seen[id]) {
            seen[id] = true;
            fresh.order.push(id);
          }
        }
      }
      if (typeof parsed.githubUsername === "string") {
        const candidate = parsed.githubUsername.trim();
        if (USERNAME_RE.test(candidate)) fresh.githubUsername = candidate;
      }
      if (typeof parsed.note === "string") fresh.note = parsed.note;
    } catch (_) {
      return fresh;
    }
    return fresh;
  }

  function ensureState() {
    if (!stateLoaded) {
      state = loadState();
      stateLoaded = true;
    }
  }

  function saveState() {
    const storage = getStorage();
    if (!storage) return false;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (_) {
      return false;
    }
  }

  function getContainer() {
    return global.document ? global.document.getElementById("widgets") : null;
  }

  function hasEnabledGitHub() {
    return state.order.some(function (id) { return Boolean(CATALOG_BY_ID[id] && CATALOG_BY_ID[id].github); });
  }

  function isSafeHttpUrl(raw) {
    if (typeof raw !== "string") return false;
    try {
      const url = new URL(raw);
      return url.protocol === "https:" || url.protocol === "http:";
    } catch (_) {
      return false;
    }
  }

  function parseIsoUtc(iso) {
    if (typeof iso !== "string" || !DATE_RE.test(iso)) return NaN;
    const parts = iso.split("-").map(Number);
    const ms = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    const check = new Date(ms);
    return check.getUTCFullYear() === parts[0] &&
      check.getUTCMonth() === parts[1] - 1 &&
      check.getUTCDate() === parts[2]
      ? ms
      : NaN;
  }

  function formatIsoUtc(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function formatContribTooltip(day, utcMs) {
    let dateText = day.date;
    if (dateFormatter && Number.isFinite(utcMs)) {
      try { dateText = dateFormatter.format(new Date(utcMs)); } catch (_) {}
    }
    const unit = day.count === 1 ? "contribution" : "contributions";
    return `${day.count.toLocaleString()} ${unit} on ${dateText}`;
  }

  function buildContributionsHtml(data) {
    const total = data && typeof data.total === "number" && Number.isFinite(data.total) && data.total >= 0
      ? Math.trunc(data.total)
      : 0;
    const totalUnit = total === 1 ? "contribution" : "contributions";
    const totalHtml = `<span class="contrib-total"><strong>${escapeHtml(total.toLocaleString())}</strong> ${totalUnit} in the last year</span>`;

    const rawDays = data && Array.isArray(data.days) ? data.days : [];
    const dayMap = new Map();
    let firstUtc = Infinity;
    let lastUtc = -Infinity;

    for (let i = 0; i < rawDays.length; i++) {
      const item = rawDays[i];
      if (!item || typeof item !== "object") continue;
      const utcMs = parseIsoUtc(item.date);
      if (!Number.isFinite(utcMs)) continue;
      const count = typeof item.count === "number" && Number.isFinite(item.count) && item.count >= 0
        ? Math.trunc(item.count)
        : 0;
      const level = Math.max(0, Math.min(4, Math.trunc(Number(item.level) || 0)));
      dayMap.set(item.date, { date: item.date, count: count, level: level });
      if (utcMs < firstUtc) firstUtc = utcMs;
      if (utcMs > lastUtc) lastUtc = utcMs;
    }

    if (dayMap.size === 0) {
      return `<div class="contrib-wrap"><p class="widget-empty">No contribution data returned.</p><div class="contrib-footer">${totalHtml}</div></div>`;
    }

    const firstWeekSun = firstUtc - new Date(firstUtc).getUTCDay() * DAY_MS;
    const lastWeekSun = lastUtc - new Date(lastUtc).getUTCDay() * DAY_MS;
    const startSun = Math.max(firstWeekSun, lastWeekSun - (CONTRIB_WEEKS - 1) * 7 * DAY_MS);
    const weeks = Math.floor((lastWeekSun - startSun) / (7 * DAY_MS)) + 1;

    let cells = "";
    for (let w = 0; w < weeks; w++) {
      for (let d = 0; d < 7; d++) {
        const cellUtc = startSun + (w * 7 + d) * DAY_MS;
        const day = dayMap.get(formatIsoUtc(cellUtc));
        if (day) {
          const tip = formatContribTooltip(day, cellUtc);
          cells += `<span class="contrib-cell" data-level="${day.level}" data-date="${escapeHtml(day.date)}" data-count="${day.count}" title="${escapeHtml(tip)}"></span>`;
        } else {
          cells += `<span class="contrib-cell contrib-cell-empty" aria-hidden="true"></span>`;
        }
      }
    }

    const rangeLabel = weeks === 1 ? "Last week" : `Last ${weeks} weeks`;
    const gridLabel = `${total.toLocaleString()} ${totalUnit} in the last year, showing ${rangeLabel.toLowerCase()}`;
    return (
      `<div class="contrib-wrap">` +
      `<div class="contrib-grid" role="img" aria-label="${escapeHtml(gridLabel)}">${cells}</div>` +
      `<div class="contrib-footer">${totalHtml}<span class="contrib-range">${escapeHtml(rangeLabel)}</span></div>` +
      `</div>`
    );
  }

  function buildReposHtml(repos, username) {
    const items = [];
    if (Array.isArray(repos)) {
      for (let i = 0; i < repos.length; i++) {
        const repo = repos[i];
        if (!repo || typeof repo !== "object") continue;
        const name = typeof repo.name === "string" ? repo.name.trim() : "";
        if (!name || !isSafeHttpUrl(repo.url)) continue;
        const language = typeof repo.language === "string" && repo.language.trim() ? repo.language.trim() : "";
        const stars = typeof repo.stars === "number" && Number.isFinite(repo.stars) && repo.stars >= 0
          ? Math.trunc(repo.stars)
          : 0;
        items.push({ name: name, url: repo.url, language: language, stars: stars });
      }
    }

    if (items.length === 0) {
      return `<p class="widget-empty">No public repositories found for @${escapeHtml(username)}.</p>`;
    }

    const rows = items.map(function (repo) {
      const starsText = repo.stars.toLocaleString();
      const starsLabel = `${starsText} ${repo.stars === 1 ? "star" : "stars"}`;
      const langHtml = repo.language ? `<span class="repo-lang">${escapeHtml(repo.language)}</span>` : "";
      return (
        `<li class="repo-item"><a class="repo-link" href="${escapeHtml(repo.url)}" rel="noopener noreferrer">` +
        `<span class="repo-name">${escapeHtml(repo.name)}</span>` +
        `<span class="repo-meta">${langHtml}<span class="repo-stars" aria-label="${escapeHtml(starsLabel)}">${svgIcon("star", 12)}<span>${escapeHtml(starsText)}</span></span></span>` +
        `</a></li>`
      );
    }).join("");
    return `<ul class="repo-list">${rows}</ul>`;
  }

  function buildSetupPromptHtml(id) {
    const desc = id === "contributions"
      ? "Set your GitHub username to view contributions."
      : "Set your GitHub username to view recent projects.";
    return (
      `<div class="widget-empty"><p>${desc}</p>` +
      `<button type="button" class="widget-inline-btn" data-action="configure">${svgIcon("settings-2", 14)}<span>Set username</span></button></div>`
    );
  }

  function buildErrorHtml(message) {
    return (
      `<div class="widget-error" role="alert"><p>${escapeHtml(message)}</p>` +
      `<div class="widget-error-actions">` +
      `<button type="button" class="widget-inline-btn" data-action="refresh">Retry</button>` +
      `<button type="button" class="widget-inline-btn" data-action="configure">Settings</button>` +
      `</div></div>`
    );
  }

  function buildWidgetCardHtml(id) {
    const def = CATALOG_BY_ID[id];
    if (!def) return "";

    if (id === "note") {
      return (
        `<article class="widget widget-note" data-widget="note">` +
        `<h3>${svgIcon(def.icon, 16)}<span class="widget-title">${escapeHtml(def.title)}</span>` +
        `<span class="widget-head-end"><span class="widget-note-status" aria-live="polite"></span></span></h3>` +
        `<div class="widget-body"><textarea class="widget-note-input" rows="4" maxlength="10000" aria-label="Quick note" placeholder="Write a note"></textarea></div>` +
        `</article>`
      );
    }

    if (!def.github) {
      return (
        `<article class="widget widget-${id}" data-widget="${id}">` +
        `<h3>${svgIcon(def.icon, 16)}<span class="widget-title">${escapeHtml(def.title)}</span>` +
        `<span class="widget-head-end"></span></h3>` +
        `<div class="widget-body"></div>` +
        `</article>`
      );
    }

    const username = state.githubUsername;
    let headEnd = "";
    let bodyHtml = "";

    if (!username) {
      bodyHtml = buildSetupPromptHtml(id);
    } else {
      headEnd =
        `<a class="widget-user" href="https://github.com/${encodeURIComponent(username)}" rel="noopener noreferrer">@${escapeHtml(username)}</a>` +
        `<button type="button" class="widget-icon-btn" data-action="refresh" aria-label="Refresh ${escapeHtml(def.title)}" title="Refresh">${svgIcon("refresh-cw", 14)}</button>`;
      const cached = memData[id];
      bodyHtml = cached && cached.username === username
        ? (id === "contributions" ? buildContributionsHtml(cached.data) : buildReposHtml(cached.data, username))
        : `<p class="widget-status">Loading…</p>`;
    }

    return (
      `<article class="widget widget-${id}" data-widget="${id}">` +
      `<h3>${svgIcon(def.icon, 16)}<span class="widget-title">${escapeHtml(def.title)}</span>` +
      `<span class="widget-head-end">${headEnd}</span></h3>` +
      `<div class="widget-body">${bodyHtml}</div>` +
      `</article>`
    );
  }

  function findWidgetCard(id) {
    const container = getContainer();
    return container ? container.querySelector(`.widget[data-widget="${id}"]`) : null;
  }

  async function loadGitHubWidget(id, force) {
    if (state.order.indexOf(id) === -1 || !state.githubUsername) return;

    const seq = ++reqSeq[id];
    const username = state.githubUsername;
    const card = findWidgetCard(id);
    const body = card && card.querySelector(".widget-body");
    const refreshBtn = card && card.querySelector('button[data-action="refresh"]');

    if (card) card.dataset.loading = "true";
    if (refreshBtn) refreshBtn.disabled = true;
    if (body) {
      body.setAttribute("aria-busy", "true");
      if (!memData[id] || memData[id].username !== username || force) {
        body.innerHTML = `<p class="widget-status">${id === "contributions" ? "Loading contributions…" : "Loading repositories…"}</p>`;
      }
    }

    try {
      const api = global.GitHubData;
      const method = id === "contributions" ? "contributions" : "repos";
      if (!api || typeof api[method] !== "function") {
        throw new Error("GitHub data service is unavailable.");
      }
      const data = await api[method](username, Boolean(force));
      if (seq !== reqSeq[id] || state.order.indexOf(id) === -1 || state.githubUsername !== username) return;

      memData[id] = { username: username, data: data };
      const liveCard = findWidgetCard(id);
      const liveBody = liveCard && liveCard.querySelector(".widget-body");
      if (liveBody) {
        liveBody.removeAttribute("aria-busy");
        liveBody.innerHTML = id === "contributions" ? buildContributionsHtml(data) : buildReposHtml(data, username);
      }
    } catch (err) {
      if (seq !== reqSeq[id] || state.order.indexOf(id) === -1 || state.githubUsername !== username) return;

      delete memData[id];
      const liveCard = findWidgetCard(id);
      const liveBody = liveCard && liveCard.querySelector(".widget-body");
      const message = err && typeof err.message === "string" && err.message.trim()
        ? err.message.trim()
        : "Could not load GitHub data.";
      if (liveBody) {
        liveBody.removeAttribute("aria-busy");
        liveBody.innerHTML = buildErrorHtml(message);
      }
    } finally {
      if (seq === reqSeq[id]) {
        const liveCard = findWidgetCard(id);
        if (liveCard) {
          delete liveCard.dataset.loading;
          const liveBtn = liveCard.querySelector('button[data-action="refresh"]');
          if (liveBtn) liveBtn.disabled = false;
        }
      }
    }
  }

  function showNoteStatus(text) {
    const card = findWidgetCard("note");
    const status = card && card.querySelector(".widget-note-status");
    if (!status) return;
    status.textContent = text;
    if (noteStatusTimer !== null) {
      clearTimeout(noteStatusTimer);
      noteStatusTimer = null;
    }
    if (text) {
      noteStatusTimer = setTimeout(function () {
        noteStatusTimer = null;
        const liveCard = findWidgetCard("note");
        const liveStatus = liveCard && liveCard.querySelector(".widget-note-status");
        if (liveStatus && liveStatus.textContent === text) liveStatus.textContent = "";
      }, 1500);
    }
  }

  function flushNoteSave(showFeedback) {
    if (noteSaveTimer !== null) {
      clearTimeout(noteSaveTimer);
      noteSaveTimer = null;
      const saved = saveState();
      if (showFeedback) showNoteStatus(saved ? "Saved" : "Not saved");
    }
  }

  function scheduleNoteSave() {
    if (noteSaveTimer !== null) clearTimeout(noteSaveTimer);
    noteSaveTimer = setTimeout(function () {
      noteSaveTimer = null;
      showNoteStatus(saveState() ? "Saved" : "Not saved");
    }, NOTE_SAVE_DELAY_MS);
  }

  function renderWidgets() {
    const container = getContainer();
    if (!container) return;

    flushNoteSave(false);

    if (state.order.length === 0) {
      reqSeq.contributions++;
      reqSeq.repos++;
      container.textContent = "";
      container.hidden = true;
      return;
    }

    container.hidden = false;
    container.innerHTML = state.order.map(buildWidgetCardHtml).join("");

    const noteInput = container.querySelector(".widget-note-input");
    if (noteInput) noteInput.value = state.note;

    // Parent UI hooks fill non-GitHub widget bodies; keep a failing hook from breaking the grid.
    try {
      global.WidgetViews?.mount(container);
    } catch (err) {
      if (global.console && typeof global.console.error === "function") global.console.error(err);
    }

    for (let i = 0; i < CATALOG.length; i++) {
      const def = CATALOG[i];
      if (!def.github) continue;
      if (state.order.indexOf(def.id) === -1) {
        reqSeq[def.id]++;
      } else if (state.githubUsername && (!memData[def.id] || memData[def.id].username !== state.githubUsername)) {
        loadGitHubWidget(def.id, false);
      }
    }
  }

  function bindContainerEvents(container) {
    if (boundContainer === container) return;
    boundContainer = container;

    container.addEventListener("click", function (event) {
      const btn = closest(event, "button[data-action]");
      if (!btn || !container.contains(btn)) return;
      const action = btn.getAttribute("data-action");
      if (action === "configure") {
        open({ focusUsername: true });
      } else if (action === "refresh") {
        const card = btn.closest(".widget[data-widget]");
        const id = card && card.getAttribute("data-widget");
        if (id && CATALOG_BY_ID[id] && CATALOG_BY_ID[id].github) loadGitHubWidget(id, true);
      }
    });

    container.addEventListener("input", function (event) {
      if (event.target && event.target.classList && event.target.classList.contains("widget-note-input")) {
        state.note = event.target.value;
        scheduleNoteSave();
      }
    });

    container.addEventListener("focusout", function (event) {
      const target = event.target;
      if (!target || !target.classList || !target.classList.contains("widget-note-input")) return;
      if (target.value !== state.note) {
        state.note = target.value;
        if (noteSaveTimer === null) {
          showNoteStatus(saveState() ? "Saved" : "Not saved");
          return;
        }
      }
      flushNoteSave(true);
    });
  }

  function buildPanelRow(def, enabled, index, total) {
    const title = escapeHtml(def.title);
    const controls = enabled
      ? `<button type="button" class="widget-ctrl" data-action="move-left" data-widget="${def.id}" aria-label="Move ${title} left" title="Move left"${index === 0 ? " disabled" : ""}>${svgIcon("move-left", 15)}</button>` +
        `<button type="button" class="widget-ctrl" data-action="move-right" data-widget="${def.id}" aria-label="Move ${title} right" title="Move right"${index === total - 1 ? " disabled" : ""}>${svgIcon("move-right", 15)}</button>` +
        `<button type="button" class="widget-ctrl widget-ctrl-remove" data-action="remove" data-widget="${def.id}" aria-label="Remove ${title}" title="Remove">${svgIcon("x", 15)}</button>`
      : `<button type="button" class="widget-ctrl widget-ctrl-add" data-action="add" data-widget="${def.id}" aria-label="Add ${title}">${svgIcon("plus", 15)}<span>Add</span></button>`;

    return (
      `<div class="row widget-row" data-widget="${def.id}" data-enabled="${enabled ? "true" : "false"}" role="listitem">` +
      `<div class="widget-row-info">${svgIcon(def.icon, 16)}` +
      `<div class="widget-row-text"><span class="widget-row-name">${title}</span><span class="widget-row-desc">${escapeHtml(def.desc)}</span></div></div>` +
      `<div class="widget-row-controls">${controls}</div></div>`
    );
  }

  function buildPanelRowsHtml() {
    const enabledCount = state.order.length;
    const enabledRows = state.order.map(function (id, i) {
      return buildPanelRow(CATALOG_BY_ID[id], true, i, enabledCount);
    });
    const disabledRows = CATALOG
      .filter(function (def) { return state.order.indexOf(def.id) === -1; })
      .map(function (def) { return buildPanelRow(def, false, -1, enabledCount); });
    return enabledRows.concat(disabledRows).join("");
  }

  function buildPanelHtml() {
    return (
      `<form class="widgets-panel" novalidate>` +
      `<div class="widgets-list" role="list">${buildPanelRowsHtml()}</div>` +
      `<div class="widgets-github-settings"${hasEnabledGitHub() ? "" : " hidden"}>` +
      `<label class="widgets-field">GitHub username` +
      `<input type="text" name="githubUsername" value="${escapeHtml(state.githubUsername)}" placeholder="octocat" autocomplete="off" spellcheck="false" autocapitalize="off">` +
      `</label>` +
      `<p class="widgets-disclosure" data-active="${hasEnabledGitHub() ? "true" : "false"}">When enabled, GitHub widgets send your username to GitHub API (api.github.com) and github-contributions-api.jogruber.de.</p>` +
      `<p class="widgets-panel-error" role="alert" hidden></p>` +
      `</div>` +
      `<div class="actions">` +
      `<button type="button" data-action="close">Close</button>` +
      `<button type="submit" class="primary">${svgIcon("check", 16)}Save</button>` +
      `</div></form>`
    );
  }

  function open(opts) {
    ensureState();
    flushNoteSave(false);

    const root = showPanel("Widgets", buildPanelHtml());
    if (!root) return;

    const form = root.querySelector(".widgets-panel");
    const listEl = root.querySelector(".widgets-list");
    const disclosureEl = root.querySelector(".widgets-disclosure");
    const githubSettingsEl = root.querySelector(".widgets-github-settings");
    const errorEl = root.querySelector(".widgets-panel-error");
    const usernameInput = root.querySelector('input[name="githubUsername"]');

    function refreshPanelList(focusId, preferredAction) {
      if (listEl) listEl.innerHTML = buildPanelRowsHtml();
      if (disclosureEl) disclosureEl.setAttribute("data-active", hasEnabledGitHub() ? "true" : "false");
      if (githubSettingsEl) githubSettingsEl.hidden = !hasEnabledGitHub();
      if (!focusId || !listEl) return;
      const candidates = [preferredAction, preferredAction === "move-left" ? "move-right" : "move-left", "remove", "add"];
      for (let i = 0; i < candidates.length; i++) {
        if (!candidates[i]) continue;
        const nextBtn = listEl.querySelector(`button[data-widget="${focusId}"][data-action="${candidates[i]}"]:not(:disabled)`);
        if (nextBtn) {
          nextBtn.focus();
          break;
        }
      }
    }

    if (form) {
      form.addEventListener("click", function (event) {
        const btn = closest(event, "button[data-action]");
        if (!btn || !form.contains(btn)) return;
        const action = btn.getAttribute("data-action");
        if (action === "close") {
          hidePanel();
          return;
        }
        const id = btn.getAttribute("data-widget");
        if (!id || !CATALOG_BY_ID[id]) return;

        const idx = state.order.indexOf(id);
        if (action === "add" && idx === -1) {
          state.order.push(id);
          saveState();
          renderWidgets();
          refreshPanelList(id, "remove");
        } else if (action === "remove" && idx !== -1) {
          state.order.splice(idx, 1);
          delete memData[id];
          saveState();
          renderWidgets();
          refreshPanelList(id, "add");
        } else if (action === "move-left" && idx > 0) {
          state.order[idx] = state.order[idx - 1];
          state.order[idx - 1] = id;
          saveState();
          renderWidgets();
          refreshPanelList(id, "move-left");
        } else if (action === "move-right" && idx !== -1 && idx < state.order.length - 1) {
          state.order[idx] = state.order[idx + 1];
          state.order[idx + 1] = id;
          saveState();
          renderWidgets();
          refreshPanelList(id, "move-right");
        }
      });

      form.addEventListener("submit", function (event) {
        event.preventDefault();
        // The username field is hidden without GitHub widgets; keep the saved username untouched.
        if (!hasEnabledGitHub()) {
          hidePanel();
          return;
        }
        const raw = usernameInput ? usernameInput.value.trim().replace(/^@(?=\S)/, "") : "";
        if (raw && !USERNAME_RE.test(raw)) {
          if (errorEl) {
            errorEl.textContent = "Use 1-39 letters, numbers, or single hyphens.";
            errorEl.hidden = false;
          }
          if (usernameInput) usernameInput.focus();
          return;
        }
        if (raw !== state.githubUsername) {
          state.githubUsername = raw;
          delete memData.contributions;
          delete memData.repos;
          saveState();
          renderWidgets();
          notify(raw ? "GitHub username saved" : "GitHub username cleared");
        }
        hidePanel();
      });
    }

    if (usernameInput && errorEl) {
      usernameInput.addEventListener("input", function () {
        errorEl.hidden = true;
        errorEl.textContent = "";
      });
    }

    if (opts && opts.focusUsername === true && usernameInput && hasEnabledGitHub()) {
      usernameInput.focus();
      if (typeof usernameInput.select === "function") usernameInput.select();
    }
  }

  function init() {
    state = loadState();
    stateLoaded = true;
    delete memData.contributions;
    delete memData.repos;

    const container = getContainer();
    if (container) bindContainerEvents(container);

    if (!pagehideBound && typeof global.addEventListener === "function") {
      pagehideBound = true;
      global.addEventListener("storage", function (event) {
        if (event.key !== STORAGE_KEY && event.key !== null) return;
        const incoming = loadState();
        // Never replace text while the local edit is still waiting to be saved.
        if (noteSaveTimer !== null) incoming.note = state.note;
        const layoutChanged = state.githubUsername !== incoming.githubUsername ||
          state.order.join() !== incoming.order.join();
        state = incoming;
        if (layoutChanged) {
          renderWidgets();
        } else {
          const field = getContainer()?.querySelector(".widget-note-input");
          if (field && field.value !== state.note) field.value = state.note;
        }
      });
      global.addEventListener("pagehide", function () {
        flushNoteSave(false);
      });
    }

    renderWidgets();
  }

  global.Widgets = { init: init, open: open };
})(typeof window !== "undefined" ? window : globalThis);
