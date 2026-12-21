"use strict";

window.WidgetViews = (() => {
  const names = {focus:"task",later:"link",workspace:"workspace",countdown:"countdown",events:"event"};
  const limits = {focus:3,later:30,workspace:8};
  const dateText = (day, options) => new Date(day+"T12:00:00").toLocaleDateString("en-US",options);
  const button = (action,glyph,label) =>
    `<button type="button" class="widget-icon-btn" data-do="${action}" title="${esc(label)}" aria-label="${esc(label)}">${icon(glyph,16)}</button>`;
  const card = id => $("widgets").querySelector(".widget-"+id);
  const end = el => el.querySelector(".widget-head-end");
  const body = el => el.querySelector(".widget-body");
  let selected = Planner.today(), today = selected, forecastRequest = 0;

  function saveView(key,value) {
    if (!Planner.save(key,value)) {
      toast("Could not save changes.");
      return false;
    }
    renderLocal();
    return true;
  }

  function edit(key,index) {
    const data = Planner.read()[key];
    const day = selected;
    const entry = key === "events" ? data[day] : key === "countdown" ? data : data[index];
    const title = key === "events" ? entry : entry?.text || entry?.title;
    const label = {focus:"Task",events:"Event",later:"Title (optional)",workspace:"Workspace name",countdown:"Event"}[key];
    const heading = key === "events" ? dateText(day,{dateStyle:"long"}) : (entry ? "Edit " : "Add ") + names[key];
    const panelBody = openPanel(heading,`
      <form id="planner-form">
        <label>${label}<input name="title" autocomplete="off" maxlength="${key === "focus" ? 160 : key === "events" || key === "later" ? 120 : 80}"
          value="${esc(title || "")}" ${key === "later" ? "" : "required"}></label>
        ${key === "later" ? `<label>URL<input name="url" inputmode="url" placeholder="https://example.com" maxlength="2048" value="${esc(entry?.url || "")}" required></label>` : ""}
        ${key === "workspace" ? `<label>Links · one per line, up to 10<textarea name="links" rows="6" placeholder="github.com&#10;developer.mozilla.org" spellcheck="false" required>${esc(entry?.urls.join("\n") || "")}</textarea></label>` : ""}
        ${key === "countdown" ? `<label>Date<input type="date" name="date" min="0001-01-01" max="9999-12-31" required value="${entry?.date || Planner.today()}"></label>` : ""}
        <p class="danger" role="alert" hidden></p>
        <div class="actions">${entry ? '<button type="button" class="danger" id="remove-item">Remove</button>' : ""}
        <button class="primary">Save</button></div>
      </form>`);
    const form = panelBody.querySelector("form");
    form.elements.namedItem("title").focus();
    const error = message => {
      const alert = form.querySelector('[role="alert"]');
      alert.textContent = message;
      alert.hidden = false;
    };
    function commit(item) {
      const current = Planner.read()[key];
      if (JSON.stringify(data) !== JSON.stringify(current)) return error("Updated in another tab. Reopen to edit the latest version.");
      let value = current;
      if (key === "events") {
        if (item) value[day] = item;
        else delete value[day];
      } else if (key === "countdown") value = item;
      else if (!item) value.splice(index,1);
      else if (entry) value[index] = item;
      else value.push(item);
      if (saveView(key,value)) closePanel();
    }
    if (entry) $("remove-item").onclick = () => commit(null);
    form.onsubmit = e => {
      e.preventDefault();
      const fields = new FormData(form);
      const title = fields.get("title").trim();
      if (!title && key !== "later") return error("Enter a name.");
      if (key === "focus") commit({text:title,done:entry?.done || false});
      if (key === "countdown") commit({title,date:fields.get("date")});
      if (key === "events") {
        if (!entry && Object.keys(data).length >= 500) return error("Remove an old event first.");
        commit(title);
      }
      if (key === "later") {
        const url = HomeNavigation.webUrl(fields.get("url"));
        if (!url || url.length > 2048) return error("Enter a valid web address.");
        if (data.some((row,i) => i !== index && row.url === url)) return error("Already saved.");
        commit({title,url});
      }
      if (key === "workspace") {
        const urls = fields.get("links").split("\n").map(s => s.trim()).filter(Boolean).map(HomeNavigation.webUrl);
        if (!urls.length || urls.length > 10 || urls.some(u => !u || u.length > 2048))
          return error("Enter 1–10 valid web addresses, one per line.");
        commit({title,urls});
      }
    };
  }

  function renderList(key,items) {
    const el = card(key);
    if (!el) return;
    const add = "Add "+names[key];
    end(el).innerHTML = (key === "focus" && items.length ? `<small>${items.filter(r=>r.done).length}/${items.length}</small>` : "") +
      (items.length && items.length < limits[key] ? button("add","plus",add) : "");
    body(el).innerHTML = items.length ? `<div class="plan-list">${items.map((row,i) => {
      const text = esc(row.text || row.title);
      let content;
      if (key === "focus") content = `<label><input type="checkbox" ${row.done ? "checked" : ""}><span>${text}</span></label>`;
      if (key === "later") content = `<a href="${esc(row.url)}" title="${esc(row.url)}"><span>${text}</span><small>${esc(new URL(row.url).hostname)}</small></a>`;
      if (key === "workspace") content = `<button type="button" data-do="launch" title="Open all links">${icon("arrow-up-right",16)}<span>${text}</span><small>${row.urls.length} tab${row.urls.length === 1 ? "" : "s"}</small></button>`;
      return `<div data-row="${i}">${content}${button("edit","pencil","Edit "+(row.text || row.title))}</div>`;
    }).join("")}</div>` : `<button data-do="add" class="plan-empty">${icon("plus",16)}${add}</button>`;
    el.onclick = async e => {
      const action = e.target.closest("[data-do]")?.dataset.do;
      if (!action) return;
      const index = Number(e.target.closest("[data-row]")?.dataset.row);
      if (action === "launch") {
        const row = items[index];
        const count = await Planner.openWorkspace(row.urls);
        if (count < row.urls.length) toast("Some tabs could not open.");
      } else edit(key,index);
    };
    el.onchange = e => {
      const index = Number(e.target.closest("[data-row]").dataset.row);
      items[index].done = e.target.checked;
      if (!saveView(key,items)) renderLocal();
      el.querySelectorAll("input")[index]?.focus({preventScroll:true});
    };
  }

  function countdown(item) {
    const el = card("countdown");
    if (!el) return;
    end(el).innerHTML = item ? button("edit","pencil","Edit countdown") : "";
    const days = item && Planner.daysUntil(item.date);
    const remaining = days === 0 ? "Today" : Math.abs(days)+" day"+(Math.abs(days) === 1 ? "" : "s")+(days < 0 ? " ago" : " left");
    body(el).innerHTML = item ? `<div class="remaining">${remaining}</div><div>${esc(item.title)}</div><small>${dateText(item.date,{dateStyle:"long"})}</small>`
      : `<button data-do="add" class="plan-empty">${icon("plus",16)}Add countdown</button>`;
    el.onclick = e => { if (e.target.closest("button")) edit("countdown") };
  }

  function calendar(events) {
    const el = card("calendar");
    if (!el) return;
    const [year,month] = selected.split("-").map(Number);
    el.querySelector(".widget-title").textContent = dateText(selected,{month:"long",year:"numeric"});
    end(el).innerHTML = button("prev","chevron-left","Previous month") +
      '<button data-do="today">Today</button>' + button("next","chevron-right","Next month");
    const days = Planner.month(year,month-1);
    body(el).innerHTML = `<div class="mini-calendar">
      ${["M","T","W","T","F","S","S"].map(d=>"<small>"+d+"</small>").join("")}
      ${days.map(d => !d ? "<span></span>" : `<button aria-label="${d}" aria-pressed="${d===selected}" data-day="${d}"
        class="${d===today?"today":""} ${events[d]?"has-event":""}">${Number(d.slice(-2))}</button>`).join("")}
      </div><button data-do="event" class="event">${icon(events[selected]?"pencil":"plus",14)}${esc(events[selected] || "Add event · "+dateText(selected,{month:"short",day:"numeric"}))}</button>`;
    el.onclick = e => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const action = btn.dataset.do;
      if (action === "event") return edit("events");
      if (btn.dataset.day) selected = btn.dataset.day;
      else if (action === "today") selected = today;
      else {
        const next = new Date(selected+"T12:00:00");
        next.setMonth(next.getMonth() + (action==="next"?1:-1),1);
        selected = Planner.month(next.getFullYear(),next.getMonth()).find(Boolean) || selected;
      }
      calendar(events);
      el.querySelector(action ? `[data-do="${action}"]` : '[aria-pressed="true"]')?.focus({preventScroll:true});
    };
  }

  async function forecast(force = false) {
    const el = card("forecast");
    if (!el) return;
    const request = ++forecastRequest, place = prefs.place;
    const city = esc(place.name);
    end(el).innerHTML = `<button data-do="city">${city}</button>`+button("reload","refresh-cw","Refresh forecast");
    el.onclick = e => {
      const action = e.target.closest("button")?.dataset.do;
      if (action === "reload") forecast(true);
      if (action === "city") $("weather").click();
    };
    if (el.dataset.city !== city || force) {
      el.dataset.city = city;
      body(el).textContent = "Loading forecast…";
    }
    try {
      const {days,stale} = await Weather.forecast(place,force);
      if (request !== forecastRequest || !el.isConnected) return;
      body(el).innerHTML = days.map(({date,min,max,code,label}) => `
        <div class="forecast-day" title="${esc(label)}">
          <span>${dateText(date,{weekday:"short"})}</span>${weatherIcon(code,true,17)}
          <span>${esc(label)}</span><small>${Math.round(min)}°</small><span>${Math.round(max)}°</span>
        </div>`).join("") + (stale ? "<small>Last saved forecast</small>" : "");
    } catch {
      if (request === forecastRequest) body(el).textContent = "Forecast unavailable. Try refreshing.";
    }
  }

  function renderLocal() {
    const data = Planner.read();
    for (const id of Object.keys(limits)) renderList(id,data[id]);
    countdown(data.countdown);
    calendar(data.events);
  }

  function checkDay() {
    const next = Planner.today();
    if (next === today) return;
    if (selected === today) selected = next;
    today = next;
    renderLocal();
  }
  window.addEventListener("storage",e => {
    if (e.key === Planner.key || !e.key) renderLocal();
  });
  document.addEventListener("visibilitychange",checkDay);
  setInterval(checkDay,60000);
  return {mount() { renderLocal(); forecast() },forecast};
})();
