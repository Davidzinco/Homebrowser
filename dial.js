/* Homebrowser speed dial: groups + shortcuts, persisted in localStorage. Plain JS, no deps. */
(function (global) {
  'use strict';

  var KEY = 'homebrowser.dial.v1';
  var ICONS = ['star', 'briefcase-business', 'users-round', 'folder'];
  var MAX_NAME = 60;
  var MAX_GROUP = 40;
  var DEFAULTS = [
    ['Favorites', 'star', [
      ['GitHub', 'https://github.com/'],
      ['YouTube', 'https://www.youtube.com/'],
      ['Gmail', 'https://mail.google.com/'],
      ['Monkeytype', 'https://monkeytype.com/'],
      ['Spotify', 'https://open.spotify.com/'],
      ['Figma', 'https://www.figma.com/']
    ]],
    ['Work', 'briefcase-business', [
      ['Notion', 'https://www.notion.so/'],
      ['Google Drive', 'https://drive.google.com/'],
      ['Vercel', 'https://vercel.com/'],
      ['Stack Overflow', 'https://stackoverflow.com/'],
      ['Wikipedia', 'https://www.wikipedia.org/']
    ]],
    ['Social', 'users-round', [
      ['Discord', 'https://discord.com/app'],
      ['Reddit', 'https://www.reddit.com/'],
      ['Instagram', 'https://www.instagram.com/'],
      ['WhatsApp', 'https://web.whatsapp.com/'],
      ['Telegram', 'https://web.telegram.org/'],
      ['Bluesky', 'https://bsky.app/']
    ]]
  ];

  var state = null;
  var root = {};
  var dragId = null;
  var marked = null;
  var seq = 0;
  var inited = false;

  /* ---------- helpers ---------- */

  function uid(prefix) {
    seq += 1;
    return prefix + Date.now().toString(36) + seq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function clean(value, max) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function normUrl(value) {
    var s = clean(value, 2048);
    var out = null;
    if (!s) return null;
    var nav = global.HomeNavigation;
    try {
      if (nav && typeof nav.webUrl === 'function') {
        out = nav.webUrl(s);
      } else {
        var u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : 'https://' + s);
        out = u.href;
      }
    } catch (e) {
      return null;
    }
    return typeof out === 'string' && /^https?:\/\//i.test(out) ? out : null;
  }

  function hostName(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }

  function safeId(id, seen, prefix) {
    var ok = typeof id === 'string' && /^[\w-]{1,48}$/.test(id) && !seen[id];
    var out = ok ? id : uid(prefix);
    seen[out] = true;
    return out;
  }

  function closest(e, selector) {
    var t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    return t && t.closest ? t.closest(selector) : null;
  }

  function group(id) {
    for (var i = 0; i < state.groups.length; i++) if (state.groups[i].id === id) return state.groups[i];
    return null;
  }

  function activeGroup() {
    return group(state.active) || state.groups[0];
  }

  function findItem(id) {
    for (var i = 0; i < state.groups.length; i++) {
      var items = state.groups[i].items;
      for (var j = 0; j < items.length; j++) {
        if (items[j].id === id) return { group: state.groups[i], index: j, item: items[j] };
      }
    }
    return null;
  }

  /* Two-step confirmation for destructive buttons. Returns true on the second click. */
  function confirmClick(btn, label) {
    if (btn.dataset.armed) return true;
    var original = btn.innerHTML;
    var originalLabel = btn.getAttribute('aria-label');
    btn.dataset.armed = '1';
    btn.classList.add('armed');
    btn.innerHTML = icon('trash-2', 16) + esc(label);
    if (originalLabel) btn.setAttribute('aria-label', label);
    setTimeout(function () {
      if (!btn.isConnected || !btn.dataset.armed) return;
      delete btn.dataset.armed;
      btn.classList.remove('armed');
      btn.innerHTML = original;
      if (originalLabel) btn.setAttribute('aria-label', originalLabel);
    }, 4000);
    return false;
  }

  /* ---------- data ---------- */

  function defaults() {
    var groups = DEFAULTS.map(function (d) {
      return {
        id: uid('g'),
        name: d[0],
        icon: d[1],
        items: d[2].map(function (s) { return { id: uid('s'), name: s[0], url: s[1] }; })
      };
    });
    return { active: groups[0].id, groups: groups };
  }

  function sanitize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups)) return null;
    var seen = {};
    var groups = [];
    raw.groups.forEach(function (g) {
      if (!g || typeof g !== 'object') return;
      var name = clean(g.name, MAX_GROUP);
      if (!name) return;
      var items = [];
      (Array.isArray(g.items) ? g.items : []).forEach(function (s) {
        if (!s || typeof s !== 'object') return;
        var url = normUrl(s.url);
        if (!url) return;
        items.push({ id: safeId(s.id, seen, 's'), name: clean(s.name, MAX_NAME) || hostName(url), url: url });
      });
      groups.push({
        id: safeId(g.id, seen, 'g'),
        name: name,
        icon: ICONS.indexOf(g.icon) >= 0 ? g.icon : 'folder',
        items: items
      });
    });
    if (!groups.length) return null;
    var active = groups.some(function (g) { return g.id === raw.active; }) ? raw.active : groups[0].id;
    return { active: active, groups: groups };
  }

  function load() {
    var parsed = null;
    try {
      var raw = global.localStorage.getItem(KEY);
      if (raw) parsed = sanitize(JSON.parse(raw));
    } catch (e) {
      parsed = null;
    }
    return parsed || defaults();
  }

  function save() {
    try {
      global.localStorage.setItem(KEY, JSON.stringify({ active: state.active, groups: state.groups }));
    } catch (e) {
      toast('Could not save shortcuts');
    }
  }

  /* ---------- rendering ---------- */

  function renderGroups() {
    root.groups.innerHTML = state.groups.map(function (g) {
      var on = g.id === activeGroup().id;
      return '<button type="button" class="group' + (on ? ' active' : '') + '" data-id="' + esc(g.id) +
        '" aria-pressed="' + on + '">' + icon(g.icon) + esc(g.name) + '</button>';
    }).join('') +
      '<button type="button" class="group-add" aria-label="Manage groups" title="Manage groups">' + icon('plus') + '</button>';
  }

  function renderShortcuts() {
    root.shortcuts.innerHTML = activeGroup().items.map(function (s) {
      return '<div class="dial" draggable="true" data-id="' + esc(s.id) + '">' +
        '<a href="' + esc(s.url) + '" draggable="false">' +
        '<span class="tile">' + brand(s.url, s.name) + '</span>' +
        '<span class="caption">' + esc(s.name) + '</span></a>' +
        '<button type="button" class="edit-dial" aria-label="Edit ' + esc(s.name) + '" title="Edit">' + icon('ellipsis') + '</button>' +
        '</div>';
    }).join('') +
      '<button type="button" class="dial add"><span class="tile">' + icon('plus') + '</span><span class="caption">Add</span></button>';
    Array.prototype.forEach.call(root.shortcuts.querySelectorAll('img, svg'), function (el) {
      el.setAttribute('draggable', 'false');
    });
  }

  function render() {
    if (!inited) return;
    renderGroups();
    renderShortcuts();
  }

  function focusDial(id) {
    var dials = root.shortcuts.querySelectorAll('.dial[data-id]');
    for (var i = 0; i < dials.length; i++) {
      if (dials[i].dataset.id === id) { dials[i].querySelector('a').focus(); return; }
    }
  }

  /* ---------- shortcut dialog ---------- */

  function openShortcut(id) {
    var found = id ? findItem(id) : null;
    if (id && !found) return;
    var options = state.groups.map(function (g) {
      return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>';
    }).join('');
    var el = openPanel(found ? 'Edit shortcut' : 'Add shortcut',
      '<form class="dial-form" novalidate>' +
      '<label>Name<input name="name" maxlength="' + MAX_NAME + '" autocomplete="off" placeholder="Optional"></label>' +
      '<label>URL<input name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="example.com" required></label>' +
      '<label>Group<select name="group">' + options + '</select></label>' +
      '<div class="actions">' +
      (found ? '<button type="button" class="danger" data-act="delete">' + icon('trash-2', 16) + 'Delete</button>' : '') +
      '<button type="button" data-act="cancel">Cancel</button>' +
      '<button type="submit" class="primary">' + (found ? 'Save' : 'Add') + '</button>' +
      '</div></form>');
    var form = el && el.querySelector('form.dial-form');
    if (!form) return;
    var nameIn = form.querySelector('[name="name"]');
    var urlIn = form.querySelector('[name="url"]');
    var select = form.querySelector('[name="group"]');
    nameIn.value = found ? found.item.name : '';
    urlIn.value = found ? found.item.url : '';
    select.value = found ? found.group.id : activeGroup().id;
    (found ? nameIn : urlIn).focus();

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var url = normUrl(urlIn.value);
      if (!url) { toast('Enter a valid web address'); urlIn.focus(); return; }
      var name = clean(nameIn.value, MAX_NAME) || hostName(url);
      var target = group(select.value) || activeGroup();
      var current = id ? findItem(id) : null;
      if (id && !current) { closePanel(); render(); return; }
      if (current) {
        current.item.name = name;
        current.item.url = url;
        if (current.group !== target) {
          current.group.items.splice(current.index, 1);
          target.items.push(current.item);
        }
      } else {
        target.items.push({ id: uid('s'), name: name, url: url });
      }
      save();
      closePanel();
      render();
      toast(target.id === activeGroup().id
        ? (current ? 'Shortcut saved' : 'Shortcut added')
        : (current ? 'Moved to ' : 'Added to ') + target.name);
    });

    form.addEventListener('click', function (e) {
      var btn = closest(e, 'button[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'cancel') { closePanel(); return; }
      if (btn.dataset.act !== 'delete' || !confirmClick(btn, 'Confirm delete')) return;
      var current = findItem(id);
      if (current) {
        current.group.items.splice(current.index, 1);
        save();
        toast('Shortcut deleted');
      }
      closePanel();
      render();
    });
  }

  /* ---------- groups dialog ---------- */

  function fillGroups(box) {
    var single = state.groups.length < 2;
    box.innerHTML =
      '<form class="group-new" novalidate>' +
      '<label>New group<input name="name" maxlength="' + MAX_GROUP + '" autocomplete="off" placeholder="e.g. Reading"></label>' +
      '<div class="actions"><button type="submit" class="primary">' + icon('plus', 16) + 'Add group</button></div>' +
      '</form>' +
      '<form class="group-list" novalidate>' +
      state.groups.map(function (g) {
        var n = g.items.length;
        return '<div class="row" data-id="' + esc(g.id) + '">' +
          '<label>' + icon(g.icon, 16) +
          '<input name="group-name" maxlength="' + MAX_GROUP + '" autocomplete="off" value="' + esc(g.name) +
          '" aria-label="Rename ' + esc(g.name) + '" title="' + n + (n === 1 ? ' shortcut' : ' shortcuts') + '"></label>' +
          '<button type="button" class="danger" data-act="delete" aria-label="Delete ' + esc(g.name) + '" title="Delete group"' +
          (single ? ' disabled' : '') + '>' + icon('trash-2', 16) + '</button>' +
          '</div>';
      }).join('') +
      '</form>';
  }

  function openGroups() {
    var el = openPanel('Groups', '<div class="dial-groups"></div>');
    var box = el && el.querySelector('.dial-groups');
    if (!box) return;
    fillGroups(box);
    box.querySelector('.group-new [name="name"]').focus();

    box.addEventListener('submit', function (e) {
      e.preventDefault();
      if (e.target.classList.contains('group-list')) {
        if (document.activeElement && box.contains(document.activeElement)) document.activeElement.blur();
        return;
      }
      var input = e.target.querySelector('[name="name"]');
      var name = clean(input.value, MAX_GROUP);
      if (!name) { toast('Enter a group name'); input.focus(); return; }
      var g = { id: uid('g'), name: name, icon: 'folder', items: [] };
      state.groups.push(g);
      state.active = g.id;
      save();
      render();
      fillGroups(box);
      box.querySelector('.group-new [name="name"]').focus();
      toast('Group added');
    });

    box.addEventListener('change', function (e) {
      var row = closest(e, '.row');
      if (!row || e.target.name !== 'group-name') return;
      var g = group(row.dataset.id);
      if (!g) return;
      var name = clean(e.target.value, MAX_GROUP);
      if (!name) { e.target.value = g.name; toast('Group name cannot be empty'); return; }
      e.target.value = name;
      if (name === g.name) return;
      g.name = name;
      e.target.setAttribute('aria-label', 'Rename ' + name);
      save();
      renderGroups();
      toast('Group renamed');
    });

    box.addEventListener('click', function (e) {
      var btn = closest(e, 'button[data-act="delete"]');
      var row = btn && closest(e, '.row');
      var g = row && group(row.dataset.id);
      if (!g) return;
      if (state.groups.length < 2) { toast('Keep at least one group'); return; }
      var n = g.items.length;
      if (!confirmClick(btn, n ? 'Delete ' + n + (n === 1 ? ' shortcut' : ' shortcuts') : 'Confirm')) return;
      state.groups.splice(state.groups.indexOf(g), 1);
      if (state.active === g.id) state.active = state.groups[0].id;
      save();
      render();
      fillGroups(box);
      toast('Group deleted');
    });
  }

  /* ---------- drag & keyboard reorder ---------- */

  function mark(el) {
    if (marked === el) return;
    if (marked) marked.classList.remove('drop-target');
    marked = el;
    if (el) el.classList.add('drop-target');
  }

  function endDrag() {
    mark(null);
    dragId = null;
    Array.prototype.forEach.call(root.shortcuts.querySelectorAll('.dragging'), function (el) {
      el.classList.remove('dragging');
    });
  }

  function reorder(id, to) {
    var f = findItem(id);
    if (!f) return;
    var items = f.group.items;
    items.splice(f.index, 1);
    items.splice(Math.max(0, Math.min(to, items.length)), 0, f.item);
    save();
    renderShortcuts();
  }

  function bind() {
    root.groups.addEventListener('click', function (e) {
      if (closest(e, '.group-add')) { openGroups(); return; }
      var btn = closest(e, '.group[data-id]');
      if (!btn || btn.dataset.id === state.active || !group(btn.dataset.id)) return;
      state.active = btn.dataset.id;
      save();
      render();
    });

    root.shortcuts.addEventListener('click', function (e) {
      var edit = closest(e, '.edit-dial');
      if (edit) { openShortcut(edit.parentElement.dataset.id); return; }
      if (closest(e, '.dial.add')) openShortcut(null);
    });

    root.shortcuts.addEventListener('keydown', function (e) {
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      var d = closest(e, '.dial[data-id]');
      var f = d && findItem(d.dataset.id);
      if (!f) return;
      var to = f.index + (e.key === 'ArrowLeft' ? -1 : 1);
      if (to < 0 || to >= f.group.items.length) return;
      e.preventDefault();
      reorder(f.item.id, to);
      focusDial(f.item.id);
    });

    root.shortcuts.addEventListener('dragstart', function (e) {
      var d = closest(e, '.dial[data-id]');
      var f = d && findItem(d.dataset.id);
      if (!f) return;
      dragId = f.item.id;
      d.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/uri-list', f.item.url);
          e.dataTransfer.setData('text/plain', f.item.url);
        } catch (err) { /* ignore */ }
      }
    });

    root.shortcuts.addEventListener('dragover', function (e) {
      if (!dragId) return;
      var t = closest(e, '.dial[data-id]') || closest(e, '.dial.add');
      if (!t) { mark(null); return; }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      mark(t.dataset.id === dragId ? null : t);
    });

    root.shortcuts.addEventListener('drop', function (e) {
      if (!dragId) return;
      e.preventDefault();
      var id = dragId;
      var t = closest(e, '.dial[data-id]');
      var target = t && findItem(t.dataset.id);
      endDrag();
      if (t && !target) return;
      if (target && target.item.id === id) return;
      reorder(id, target ? target.index : Infinity);
    });

    root.groups.addEventListener('dragover', function (e) {
      if (!dragId) return;
      var btn = closest(e, '.group[data-id]');
      var f = findItem(dragId);
      if (!btn || !f || btn.dataset.id === f.group.id) { mark(null); return; }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      mark(btn);
    });

    root.groups.addEventListener('drop', function (e) {
      if (!dragId) return;
      e.preventDefault();
      var btn = closest(e, '.group[data-id]');
      var f = findItem(dragId);
      var target = btn && group(btn.dataset.id);
      endDrag();
      if (!f || !target || target === f.group) return;
      f.group.items.splice(f.index, 1);
      target.items.push(f.item);
      save();
      renderShortcuts();
      toast('Moved to ' + target.name);
    });

    document.addEventListener('dragend', endDrag);
    root.groups.addEventListener('dragleave', function (e) {
      if (!root.groups.contains(e.relatedTarget)) mark(null);
    });
    root.shortcuts.addEventListener('dragleave', function (e) {
      if (!root.shortcuts.contains(e.relatedTarget)) mark(null);
    });

    global.addEventListener('storage', function (e) {
      if (e.key !== KEY && e.key !== null) return;
      state = load();
      render();
    });
  }

  /* ---------- public ---------- */

  function init() {
    if (inited) return;
    root.groups = document.getElementById('groups');
    root.shortcuts = document.getElementById('shortcuts');
    if (!root.groups || !root.shortcuts) return;
    if (!root.groups.hasAttribute('aria-label')) root.groups.setAttribute('aria-label', 'Shortcut groups');
    inited = true;
    state = load();
    bind();
    render();
  }

  /* Flat copy of every shortcut across groups; falls back to stored/default data before init. */
  function list() {
    var source = state || load();
    var out = [];
    source.groups.forEach(function (g) {
      g.items.forEach(function (s) { out.push({ title: s.name, url: s.url }); });
    });
    return out;
  }

  global.Dial = { init: init, render: render, list: list };
})(window);
