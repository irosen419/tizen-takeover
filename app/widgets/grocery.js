/*
 * Groceries: the grocery list kept on the Pi (pi/grocery.js, resource
 * "grocery"). Three parts:
 *
 *   window.HUB_GROCERY   shared logic, no DOM: sort, counts, the add-box
 *                        parser and a local copy of the Pi's ops (for the
 *                        optimistic update). Node can require this file too.
 *   renderTouch(el, ctx) the phone and tablet view (app/touch.js).
 *   the TV tile          renderTile / renderPanel (app/hub.js loads this file
 *                        and app/widgets/grocery.css; the touch app never
 *                        loads that CSS, and the TV never loads touch.css).
 *
 * ctx (from app/touch.js): t(key, english, vars), data() -> { items } or null
 * before the first answer, status() -> 'loading' | 'ok' | 'offline',
 * send(ops, optimisticData, done(err)), reduced() -> true for less motion,
 * products() -> { upc: product } for scanned items (brand, size, thumbnail).
 * Scan (app/scan.js) is registered as the 'grocery' destination: a scanned
 * product is added as { op: 'add', upc } and the Pi fills in the name.
 * Item names are what people typed: never translated, never logged.
 * Plain ES5 throughout: the TV's browser is Chromium 63 class.
 *
 * On the TV the Pi's copy is the only copy (nothing in localStorage): the
 * list comes over the live line (ctx.live 'grocery', app/live.js) and each
 * change is posted to the Pi's POST /grocery/ops (the same route as the
 * touch app; server 0.26.1 answers the TV's preflight). A change shows at
 * once (applyLocal over the Pi's list), the Pi's answer replaces it, and a
 * change the Pi refuses or never gets is taken back with a toast. Nothing is
 * queued for later: the phone may have changed the list meanwhile.
 *
 *   tile, 1 column  the count left to get
 *   tile, strip     "3 left · Milk" (the next item)
 *   tile, 2+ rows   the count big, then the first items that fit (to get
 *                   first, ticked ones dimmed), "+N more" and the cart count
 *   panel           an Add box (commas add several), "To get" rows (OK
 *                   ticks; Right moves to the row's Remove, OK twice
 *                   removes), "In the cart" with Clear ticked
 */
(function (root) {
  'use strict';

  var MAX_NAME = 60;
  var tmpSeq = 0;

  function norm(name) {
    return String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }

  function key(name) { return norm(name).toLowerCase(); }

  function find(items, name) {
    var k = key(name);
    for (var i = 0; i < items.length; i++) if (items[i].name.toLowerCase() === k) return items[i];
    return null;
  }

  function byUpc(items, upc) {
    if (!upc) return null;
    for (var i = 0; i < items.length; i++) if (items[i].upc === upc) return items[i];
    return null;
  }

  function byId(items, id) {
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return i;
    return -1;
  }

  // Unticked first, newest first (the Pi's order); then ticked, last ticked first.
  function sorted(items) {
    var left = [], done = [];
    for (var i = 0; i < items.length; i++) (items[i].done ? done : left).push(items[i]);
    done.sort(function (a, b) { return (b.doneAt || 0) - (a.doneAt || 0); });
    return left.concat(done);
  }

  function counts(items) {
    var left = 0;
    for (var i = 0; i < items.length; i++) if (!items[i].done) left++;
    return { left: left, ticked: items.length - left, total: items.length };
  }

  // "milk, Eggs; milk" -> { names: ['milk', 'Eggs'], already: [...], tooLong: [...] }.
  // already: names on the list and not ticked (adding them changes nothing).
  function parseAdd(text, items) {
    var parts = String(text || '').split(/[,;\n]+/);
    var out = { names: [], already: [], tooLong: [] };
    var seen = {};
    for (var i = 0; i < parts.length; i++) {
      var n = norm(parts[i]);
      if (!n || seen[n.toLowerCase()]) continue;
      seen[n.toLowerCase()] = 1;
      if (n.length > MAX_NAME) { out.tooLong.push(n); continue; }
      var hit = find(items || [], n);
      if (hit && !hit.done) out.already.push(hit.name);
      else out.names.push(n);
    }
    return out;
  }

  // The Pi's ops (pi/grocery.js applyOps), applied to a copy for the
  // optimistic view. New items get a temporary id until the Pi answers.
  function applyLocal(items, ops, now) {
    var list = items.slice();
    for (var i = 0; i < ops.length; i++) {
      var o = ops[i], at;
      if (o.op === 'add') {
        // As the Pi (pi/grocery.js applyOps): the same code first; then the
        // same name with no code (it takes this one) or the same code; a
        // different product under the same name gets its own row.
        var hit = byUpc(list, o.upc);
        if (!hit) {
          var k = key(o.name);
          for (var j = 0; j < list.length && !hit; j++) {
            if (list[j].name.toLowerCase() === k && (!o.upc || !list[j].upc || list[j].upc === o.upc)) hit = list[j];
          }
        }
        if (hit) {
          at = byId(list, hit.id);
          if (hit.done) list[at] = copy(list[at], { done: false, doneAt: null });
          if (o.upc && !hit.upc) list[at] = copy(list[at], { upc: o.upc });
        } else {
          tmpSeq += 1;
          var item = { id: 'tmp-' + tmpSeq, name: norm(o.name).slice(0, MAX_NAME), done: false, doneAt: null, addedAt: now, pending: true };
          if (o.upc) item.upc = o.upc;
          list.unshift(item);
        }
      } else if (o.op === 'check') {
        at = byId(list, o.id);
        if (at >= 0) list[at] = copy(list[at], { done: !!o.done, doneAt: o.done ? now : null });
      } else if (o.op === 'remove') {
        at = byId(list, o.id);
        if (at >= 0) list.splice(at, 1);
      } else if (o.op === 'clear') {
        list = list.filter(function (x) { return !x.done; });
      }
    }
    return list;
  }

  function copy(item, over) {
    var o = {}, k;
    for (k in item) if (Object.prototype.hasOwnProperty.call(item, k)) o[k] = item[k];
    for (k in over) if (Object.prototype.hasOwnProperty.call(over, k)) o[k] = over[k];
    return o;
  }

  var Logic = {
    MAX_NAME: MAX_NAME, norm: norm, key: key, find: find, sorted: sorted,
    counts: counts, parseAdd: parseAdd, applyLocal: applyLocal, byUpc: byUpc
  };
  root.HUB_GROCERY = Logic;
  if (typeof module !== 'undefined' && module.exports) module.exports = Logic;
  if (typeof document === 'undefined') return;

  /* ---------- the touch view ---------- */

  var SVG = 'http://www.w3.org/2000/svg';
  var PATHS = {
    check: 'M5 12.5l4.2 4.2L19 7',
    cross: 'M7 7l10 10M17 7L7 17',
    plus: 'M12 5v14M5 12h14',
    camera: 'M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z M12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z',
    edit: 'M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z M14.5 7.5l3 3',
    barcode: 'M3 7V5.5A1.5 1.5 0 0 1 4.5 4H7 M17 4h2.5A1.5 1.5 0 0 1 21 5.5V7 M21 17v1.5a1.5 1.5 0 0 1-1.5 1.5H17 M7 20H4.5A1.5 1.5 0 0 1 3 18.5V17 M7 8.5v7 M9.5 8.5v7 M12 8.5v7 M14 8.5v7 M17 8.5v7',
    bars: 'M5 6v12 M8 6v12 M10.5 6v12 M14 6v12 M16.5 6v12 M19 6v12',
    basket: 'M4 9h16l-1.6 9.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8z M8.5 9l3.5-5 3.5 5 M9.5 13v3 M14.5 13v3'
  };

  function icon(name, cls) {
    var s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'gx-ic ' + (cls || ''));
    var p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', PATHS[name]);
    s.appendChild(p);
    return s;
  }

  // Puts a list's rows in this order without emptying it first: rows that
  // did not change stay the same nodes, so the page keeps its scroll place
  // (an emptied list jumps a phone back to the top). A tapped button that
  // was redrawn gets its focus back on the new copy.
  function syncList(ul, build) {
    var had = document.activeElement, key = '', id = '';
    if (had && had !== ul && ul.contains(had) && had.getAttribute) {
      key = had.getAttribute('data-k') || '';
      var r = had;
      while (r && r.parentNode !== ul) r = r.parentNode;
      id = r && r.getAttribute ? r.getAttribute('data-id') || '' : '';
    }
    // Rows are built only now, after the focus is noted (a redrawn row loses it).
    var nodes = build(), stamp = {}, k;
    for (k = 0; k < nodes.length; k++) nodes[k].__keep = stamp;
    // Rows that leave go first, so the rest never move needlessly.
    for (k = ul.childNodes.length - 1; k >= 0; k--) if (ul.childNodes[k].__keep !== stamp) ul.removeChild(ul.childNodes[k]);
    for (var i = 0; i < nodes.length; i++) {
      var cur = ul.childNodes[i] || null;
      if (cur !== nodes[i]) ul.insertBefore(nodes[i], cur);
    }
    while (ul.childNodes.length > nodes.length) ul.removeChild(ul.lastChild);
    if (key && id && document.activeElement !== had) {
      for (var j = 0; j < nodes.length; j++) {
        if (nodes[j].getAttribute('data-id') !== id) continue;
        var b = nodes[j].querySelector('[data-k="' + key + '"]');
        if (b && !b.disabled) { try { b.focus(); } catch (e) { /* stays */ } }
        break;
      }
    }
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // This device's own memory of names it added (most recent first), for the
  // Buy again chips. Browser storage may be missing; then there are no chips.
  var RECENT_KEY = 'homeHub.grocery.recent';
  function recent() {
    try { var r = JSON.parse(root.localStorage.getItem(RECENT_KEY) || '[]'); return r instanceof Array ? r : []; } catch (e) { return []; }
  }
  function remember(names) {
    var list = recent();
    for (var i = names.length - 1; i >= 0; i--) {
      var k = key(names[i]);
      list = list.filter(function (n) { return key(n) !== k; });
      list.unshift(norm(names[i]));
    }
    try { root.localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 24))); } catch (e) { /* no storage */ }
  }

  // Products this page just scanned, so a new row shows its picture before
  // the next /touch/state brings the Pi's copy.
  var scanned = {};
  function productOf(ctx, upc) {
    if (!upc) return null;
    var all = ctx.products ? ctx.products() || {} : {};
    var mine = scanned[upc], pi = all[upc];
    if (mine && (!pi || (mine.updatedAt || 0) >= (pi.updatedAt || 0))) return mine;
    return pi || mine || null;
  }

  function renderTouch(host, ctx) {
    var T = ctx.t;
    var view = el('div', 'gx');
    host.appendChild(view);

    // Attribute first: the count leads, the words recede.
    var head = el('div', 'gx-head');
    var big = el('span', 'gx-big');
    var bigWord = el('span', 'gx-big-word');
    var cart = el('span', 'gx-cart');
    var lead = el('div', 'gx-lead');
    lead.appendChild(big);
    lead.appendChild(bigWord);
    head.appendChild(lead);
    head.appendChild(cart);
    view.appendChild(head);

    var form = el('form', 'gx-add');
    form.setAttribute('autocomplete', 'off');
    var label = el('label', 'gx-sr', T('grocery.addLabel', 'Add to the list'));
    var input = el('input', 'gx-input');
    input.type = 'text';
    input.id = 'gx-input-' + Math.floor(Math.random() * 1e6);
    label.setAttribute('for', input.id);
    input.setAttribute('enterkeyhint', 'done');
    input.setAttribute('autocapitalize', 'sentences');
    input.placeholder = T('grocery.addPlaceholder', 'Milk, eggs, bread');
    var addBtn = el('button', 'gx-add-btn');
    addBtn.type = 'submit';
    addBtn.appendChild(icon('plus'));
    addBtn.appendChild(el('span', 'gx-add-word', T('grocery.addButton', 'Add')));
    form.appendChild(label);
    form.appendChild(input);
    var scanBtn = null;
    if (root.HUB_SCAN && ctx.call) {
      scanBtn = el('button', 'gx-scan');
      scanBtn.type = 'button';
      scanBtn.setAttribute('aria-label', T('grocery.scanLabel', 'Scan a barcode'));
      scanBtn.appendChild(icon('barcode'));
      scanBtn.appendChild(el('span', 'gx-scan-word', T('grocery.scan', 'Scan')));
      scanBtn.addEventListener('click', function () { root.HUB_SCAN.open(ctx, { destination: 'grocery', destinations: ['grocery', 'pantry'], returnFocus: scanBtn }); });
      form.appendChild(scanBtn);
    }
    form.appendChild(addBtn);
    view.appendChild(form);
    var note = el('p', 'gx-note', T('grocery.addHint', 'Commas add several at once.'));
    note.setAttribute('aria-live', 'polite');
    view.appendChild(note);

    var banner = el('p', 'gx-banner');
    banner.setAttribute('role', 'status');
    view.appendChild(banner);

    // Store filter: chips from the pantry's store list, pick one or more.
    var storeBar = el('div', 'gx-stores');
    storeBar.setAttribute('role', 'group');
    storeBar.setAttribute('aria-label', T('grocery.storeFilter', 'Store'));
    view.appendChild(storeBar);
    var picked = [];

    var again = el('div', 'gx-again');
    view.appendChild(again);

    var list = el('ul', 'gx-list');
    view.appendChild(list);
    var empty = el('div', 'gx-empty');
    view.appendChild(empty);

    var doneHead = el('div', 'gx-done-head');
    var doneLabel = el('span', 'gx-label');
    var clearBtn = el('button', 'gx-clear', T('grocery.clear', 'Clear ticked'));
    clearBtn.type = 'button';
    doneHead.appendChild(doneLabel);
    doneHead.appendChild(clearBtn);
    view.appendChild(doneHead);
    var doneList = el('ul', 'gx-list gx-list-done');
    view.appendChild(doneList);

    var toast = el('div', 'gx-toast');
    toast.setAttribute('role', 'status');
    var toastText = el('span', 'gx-toast-text');
    var undoBtn = el('button', 'gx-undo', T('grocery.undo', 'Undo'));
    undoBtn.type = 'button';
    toast.appendChild(toastText);
    toast.appendChild(undoBtn);
    view.appendChild(toast);

    var noteTimer = null, toastTimer = null, lastRemoved = null, failMsg = '';
    var rows = {}, sigs = {};

    // Where to get an item: the preferred store of its pantry product, found
    // through the pantry's list link, else through its barcode.
    function storeOf(item) {
      var pd = ctx.peek ? ctx.peek('pantry') : null;
      if (!pd || !pd.products) return '';
      var pid = null, i;
      (pd.list || []).forEach(function (l) { if (l.groceryId === item.id) pid = l.productId; });
      for (i = 0; i < pd.products.length; i++) {
        var x = pd.products[i];
        if (x.store && (x.id === pid || (item.upc && x.upc === item.upc))) return x.store;
      }
      return '';
    }

    function paintStores() {
      var pd = ctx.peek ? ctx.peek('pantry') : null;
      var all = pd && pd.stores ? pd.stores : [];
      picked = picked.filter(function (n) { return all.some(function (x) { return x.name === n; }); });
      storeBar.innerHTML = '';
      storeBar.style.display = all.length ? '' : 'none';
      if (!all.length) return;
      storeBar.appendChild(el('span', 'gx-label', T('grocery.storeFilter', 'Store')));
      var wrap = el('div', 'gx-chips');
      function chip(text, on, fn) {
        var b = el('button', 'gx-chip' + (on ? ' is-on' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.appendChild(el('span', '', text));
        b.addEventListener('click', fn);
        wrap.appendChild(b);
      }
      chip(T('grocery.allStores', 'All stores'), !picked.length, function () { picked = []; render(); });
      all.forEach(function (x) {
        chip(x.name, picked.indexOf(x.name) >= 0, function () {
          var i = picked.indexOf(x.name);
          if (i >= 0) picked.splice(i, 1); else picked.push(x.name);
          render();
        });
      });
      storeBar.appendChild(wrap);
    }

    function items() { var d = ctx.data(); return d && d.items ? d.items : []; }

    function send(ops) {
      failMsg = '';
      ctx.send(ops, { items: applyLocal(items(), ops, Date.now()) }, function (err) {
        if (err) { failMsg = T('grocery.saveFailed', 'That didn’t save: {why}', { why: err }); render(); }
      });
    }

    function say(text) {
      note.textContent = text;
      note.className = 'gx-note is-said';
      if (noteTimer) clearTimeout(noteTimer);
      noteTimer = setTimeout(function () {
        note.className = 'gx-note';
        note.textContent = T('grocery.addHint', 'Commas add several at once.');
      }, 4000);
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var p = parseAdd(input.value, items());
      if (p.tooLong.length) { say(T('grocery.tooLong', 'At most {n} characters per item', { n: MAX_NAME })); return; }
      if (p.already.length) say(T('grocery.already', 'Already on the list: {names}', { names: p.already.join(', ') }));
      input.value = '';
      remember(p.names);
      if (p.names.length) send(p.names.slice(0, 20).map(function (n) { return { op: 'add', name: n }; }));
    });

    clearBtn.addEventListener('click', function () { send([{ op: 'clear' }]); });

    undoBtn.addEventListener('click', function () {
      if (lastRemoved) send([{ op: 'add', name: lastRemoved }]);
      hideToast();
    });

    function hideToast() {
      lastRemoved = null;
      toast.className = 'gx-toast';
    }

    function showToast(name) {
      lastRemoved = name;
      toastText.textContent = T('grocery.removed', 'Removed {name}', { name: name });
      toast.className = 'gx-toast is-on';
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(hideToast, 6000);
    }

    function row(item) {
      // Unchanged rows are left as they are (same node, same picture).
      var p = productOf(ctx, item.upc);
      var sig = JSON.stringify([item, p || null, storeOf(item), !!root.HUB_SCAN]);
      if (rows[item.id] && sigs[item.id] === sig) return rows[item.id];
      sigs[item.id] = sig;
      var li = rows[item.id] || el('li', 'gx-row');
      li.innerHTML = '';
      li.className = 'gx-row' + (item.done ? ' is-done' : '') + (item.pending ? ' is-pending' : '');
      li.setAttribute('data-id', item.id);
      var tick = el('button', 'gx-tick');
      tick.type = 'button';
      tick.setAttribute('data-k', 'tick');
      tick.setAttribute('aria-pressed', item.done ? 'true' : 'false');
      tick.setAttribute('aria-label', item.done ? T('grocery.untick', 'Untick {name}', { name: item.name }) : T('grocery.tick', 'Tick {name}', { name: item.name }));
      var box = el('span', 'gx-box');
      box.appendChild(icon('check'));
      tick.appendChild(box);
      if (item.upc) {
        // A scanned product: its picture, then the name, then "Brand · size".
        var th = el('span', 'gx-thumb');
        if (p && p.image) {
          var img = el('img');
          img.alt = '';
          img.loading = 'lazy';
          img.onerror = function () { th.innerHTML = ''; th.className = 'gx-thumb is-none'; th.appendChild(icon('bars')); };
          img.src = p.image;
          th.appendChild(img);
        } else {
          th.className = 'gx-thumb is-none';
          th.appendChild(icon('bars'));
        }
        tick.appendChild(th);
        li.className += ' has-product';
      }
      var text = el('span', 'gx-text');
      text.appendChild(el('span', 'gx-name', item.name));
      // A scanned row always has a second line: "Brand · size", or a hint to add the brand.
      var sub = p ? [p.brand, p.size].filter(function (x) { return x; }).join(' · ') : '';
      if (sub && p.brand) text.appendChild(el('span', 'gx-sub', sub));
      else if (item.upc) text.appendChild(el('span', 'gx-sub is-missing', sub ? sub + ' · ' + T('grocery.noBrand', 'no brand yet') : T('grocery.noBrand', 'no brand yet')));
      // Where to get it, from the pantry's preferred store for this code.
      var store = storeOf(item);
      if (store) text.appendChild(el('span', 'gx-sub gx-store', store));
      tick.appendChild(text);
      var del = el('button', 'gx-del');
      del.type = 'button';
      del.setAttribute('data-k', 'del');
      del.setAttribute('aria-label', T('grocery.remove', 'Remove {name}', { name: item.name }));
      del.appendChild(icon('cross'));
      if (item.pending) { tick.disabled = true; del.disabled = true; }
      tick.addEventListener('click', function () { send([{ op: 'check', id: item.id, done: !item.done }]); });
      del.addEventListener('click', function () {
        send([{ op: 'remove', id: item.id }]);
        showToast(item.name);
      });
      li.appendChild(tick);
      if (item.upc && p && !item.pending && root.HUB_SCAN) {
        var edit = el('button', 'gx-edit');
        edit.type = 'button';
        edit.setAttribute('data-k', 'edit');
        edit.setAttribute('aria-label', T('grocery.editItem', 'Edit {name}', { name: item.name }));
        edit.appendChild(icon('edit'));
        edit.addEventListener('click', function () {
          root.HUB_SCAN.open(ctx, { edit: p, returnFocus: edit, onSaved: function (saved) { scanned[saved.upc] = saved; if (ctx.refresh) ctx.refresh(); } });
        });
        li.appendChild(edit);
      }
      li.appendChild(del);
      rows[item.id] = li;
      return li;
    }

    // Rows that moved glide to their new place (transform only).
    function flip(before) {
      if (ctx.reduced()) return;
      Object.keys(rows).forEach(function (id) {
        var r = rows[id], b = before[id];
        if (!r.parentNode) return;
        var now = r.getBoundingClientRect().top;
        if (b === undefined) {
          r.style.transition = 'none';
          r.style.opacity = '0';
          r.style.transform = 'translateY(-6px)';
        } else if (Math.abs(b - now) > 1) {
          r.style.transition = 'none';
          r.style.transform = 'translateY(' + (b - now) + 'px)';
        } else return;
        r.getBoundingClientRect();
        r.style.transition = '';
        r.style.transform = '';
        r.style.opacity = '';
      });
    }

    function render() {
      var st = ctx.status();
      var data = ctx.data();
      var all = sorted(items());
      var c = counts(all);
      var before = {};
      Object.keys(rows).forEach(function (id) { if (rows[id].parentNode) before[id] = rows[id].getBoundingClientRect().top; });

      big.textContent = data ? String(c.left) : '–';
      bigWord.textContent = T('grocery.toGet', 'to get');
      cart.textContent = c.ticked ? T('grocery.inCart', 'In the cart') + ' · ' + c.ticked : '';

      var msg = failMsg || (st === 'offline' ? T('grocery.offline', 'Can’t reach the hub. Showing the last list; changes won’t save.') : '');
      banner.textContent = msg;
      banner.className = 'gx-banner' + (msg ? ' is-on' : '');
      view.className = 'gx' + (st === 'offline' ? ' is-offline' : '');

      var keep = {};
      paintStores();
      var shownAll = picked.length ? all.filter(function (i) { return picked.indexOf(storeOf(i)) >= 0; }) : all;
      var left = shownAll.filter(function (i) { return !i.done; });
      var done = shownAll.filter(function (i) { return i.done; });
      syncList(list, function () { return left.map(function (i) { keep[i.id] = 1; return row(i); }); });
      syncList(doneList, function () { return done.map(function (i) { keep[i.id] = 1; return row(i); }); });
      Object.keys(rows).forEach(function (id) { if (!keep[id]) { delete rows[id]; delete sigs[id]; } });

      empty.innerHTML = '';
      if (!data) {
        empty.appendChild(el('p', 'gx-empty-text', st === 'offline' ? '' : T('grocery.loading', 'Loading the list…')));
      } else if (!left.length) {
        empty.appendChild(icon('basket', 'gx-empty-ic'));
        empty.appendChild(el('p', 'gx-empty-title', picked.length && !shownAll.length ? T('grocery.noneForStores', 'Nothing for these stores') : done.length ? T('grocery.allDone', 'All in the cart') : T('grocery.emptyTitle', 'Nothing to get')));
        if (!done.length && !picked.length) empty.appendChild(el('p', 'gx-empty-text', T('grocery.emptyText', 'Add what you need above, or ask Claude to add it.')));
      }
      empty.style.display = empty.childNodes.length ? '' : 'none';

      doneHead.style.display = done.length ? '' : 'none';
      doneLabel.textContent = T('grocery.inCart', 'In the cart');

      // Buy again: names this device added before that are not on the list
      // now; one tap adds one back.
      again.innerHTML = '';
      var back = recent().filter(function (n) { var h = find(all, n); return !h || h.done; }).slice(0, 8);
      if (back.length) {
        again.appendChild(el('span', 'gx-label', T('grocery.again', 'Buy again')));
        var chips = el('div', 'gx-chips');
        back.forEach(function (n) {
          var b = el('button', 'gx-chip');
          b.type = 'button';
          b.appendChild(icon('plus'));
          b.appendChild(el('span', '', n));
          b.addEventListener('click', function () { remember([n]); send([{ op: 'add', name: n }]); });
          chips.appendChild(b);
        });
        again.appendChild(chips);
      }
      again.style.display = back.length ? '' : 'none';
      flip(before);
    }

    render();
    return {
      update: render,
      destroy: function () {
        if (noteTimer) clearTimeout(noteTimer);
        if (toastTimer) clearTimeout(toastTimer);
        if (view.parentNode) view.parentNode.removeChild(view);
      }
    };
  }

  // The menu's line for this widget: '7 to get'.
  function summary(data, t) {
    if (!data || !data.items) return '';
    var c = counts(data.items);
    return c.left ? t('grocery.summary', '{n} to get', { n: c.left }) : t('grocery.emptyTitle', 'Nothing to get');
  }

  // Where a scan can go (app/scan.js): onto this list, by code.
  if (root.HUB_SCAN) {
    root.HUB_SCAN.register('grocery', {
      label: function (t) { return t('grocery.destLabel', 'Groceries'); },
      chip: function (t) { return t('grocery.destChip', 'Groceries'); },
      // Pasting a list skips what is on the list and not yet in the cart.
      has: function (product, ctx) {
        var d = ctx.id === 'grocery' ? ctx.data && ctx.data() : ctx.peek && ctx.peek('grocery');
        var hit = byUpc(d && d.items ? d.items : [], product.upc);
        return !!hit && !hit.done;
      },
      // On the list and not ticked: the scan card says so and adds nothing.
      state: function (product, ctx) {
        var d = ctx.id === 'grocery' ? ctx.data && ctx.data() : ctx.peek && ctx.peek('grocery');
        var hit = byUpc(d && d.items ? d.items : [], product.upc);
        return hit && !hit.done ? { listed: true } : null;
      },
      note: function (product, ctx, t) {
        // Opened from another view: its data() is not this list, so peek at the list.
        var d = ctx.id === 'grocery' ? ctx.data && ctx.data() : ctx.peek && ctx.peek('grocery');
        var hit = byUpc(d && d.items ? d.items : [], product.upc);
        if (!hit) return '';
        return hit.done ? t('grocery.scanTicked', 'In the cart already; adding puts it back on the list.') : t('grocery.scanAlready', 'Already on the list.');
      },
      add: function (product, ctx, done) {
        scanned[product.upc] = product;
        if (ctx.id !== 'grocery') {
          // Opened from the pantry: post straight to the list; the next poll shows it.
          ctx.call('POST', '/grocery/ops', { ops: [{ op: 'add', upc: product.upc }] }).then(function (j) {
            if (ctx.refresh) ctx.refresh();
            done(null, answer(j));
          }, function (e) { done(e && e.message ? e.message : 'error'); });
          return;
        }
        var d = ctx.data && ctx.data();
        var items = d && d.items ? d.items : [];
        var name = root.HUB_SCAN.line(product) || product.upc;
        ctx.send([{ op: 'add', upc: product.upc }], { items: applyLocal(items, [{ op: 'add', name: name, upc: product.upc }], Date.now()) }, function (err, j) {
          done(err, err ? null : answer(j));
        });
      }
    });
  }

  // The Pi's answer to one scanned add: was it on the list already (server 0.38.0)?
  function answer(j) {
    var r = j && j.results && j.results[0];
    return { already: !!(r && r.already), listed: true };
  }

  /* ---------- the TV tile and panel ---------- */

  function tr(k, english, vars) {
    var L = root.HUB_I18N;
    if (L && typeof L.t === 'function') {
      try { return String(L.t(k, english, vars)); } catch (e) { /* English below */ }
    }
    return String(english).replace(/\{(\w+)\}/g, function (all, n) {
      return vars && Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : all;
    });
  }

  function svgHTML(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + PATHS[name] + '"/></svg>';
  }

  // The TV's state. server: the Pi's last list (null before the first one);
  // pending: changes posted and not yet answered, drawn over it.
  var tv = {
    C: null, server: null, serverRev: -1, epoch: null, pending: [], panel: null,
    armed: null, armedAt: 0, redrawLater: false, ownAdds: {}, fitTimer: null, fitH: 0, fitCount: 0
  };

  function live() { return tv.C && tv.C.live ? tv.C.live : null; }

  function liveState() {
    var L = live();
    try { return L ? (L.status() || {}).state || 'off' : 'off'; } catch (e) { return 'off'; }
  }

  function cleanItems(list) {
    var out = [];
    if (!(list instanceof Array)) return null;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (it && typeof it.id === 'string' && typeof it.name === 'string') out.push(it);
    }
    return out;
  }

  // What the TV shows: the Pi's list with the changes on their way applied.
  // A new item's temporary id is its name, so its row keeps one key until
  // the Pi gives it a real id.
  function view() {
    if (!tv.server) return null;
    var list = tv.server;
    for (var i = 0; i < tv.pending.length; i++) list = applyLocal(list, tv.pending[i].ops, tv.pending[i].at);
    var out = [];
    for (var j = 0; j < list.length; j++) {
      out.push(list[j].pending ? copy(list[j], { id: 'new:' + key(list[j].name) }) : list[j]);
    }
    return out;
  }

  function addBox() { return tv.panel ? tv.panel.querySelector('input.gt-input') : null; }
  function typing() { var b = addBox(); return !!b && document.activeElement === b; }

  // Redraws the tile, and the open panel unless someone is typing in its Add
  // box (then once the typing stops).
  function refresh() {
    var C = tv.C;
    if (!C) return;
    C.redrawTile();
    if (!C.isOpen()) return;
    if (typing()) { tv.redrawLater = true; return; }
    C.redrawPanel();
  }

  // An item someone else added (the phone, Claude) is news: the tile's
  // arrival chip. Never for the first list, a tick, or this TV's own adds.
  function isNews(before, after) {
    var had = {}, i, now = new Date().getTime();
    for (i = 0; i < before.length; i++) had[before[i].id] = 1;
    for (i = 0; i < after.length; i++) {
      var it = after[i];
      if (it.done || had[it.id]) continue;
      var own = tv.ownAdds[key(it.name)];
      if (own && now - own < 60000) continue;
      return true;
    }
    return false;
  }

  function takeServer(items, rev, fromLive) {
    var list = cleanItems(items);
    if (!list) return;
    if (typeof rev === 'number') {
      var ep = '';
      try { ep = String((tv.C && tv.C.live && tv.C.live.status().epoch) || ''); } catch (e) { /* no epoch */ }
      // A new epoch (the Pi's state was recreated) restarts the revs.
      if (ep === tv.epoch && rev < tv.serverRev) { refresh(); return; }
      tv.epoch = ep;
      tv.serverRev = rev;
    }
    var before = tv.server;
    tv.server = list;
    if (fromLive && before && tv.C && typeof tv.C.activity === 'function' && isNews(before, list)) {
      try { tv.C.activity('grocery'); } catch (e) { /* the rows just show */ }
    }
    refresh();
  }

  function why(err, code) {
    if (!code) return tr('grocery.tvUnreachable', 'the Pi didn’t answer');
    return String(err || ('HTTP ' + code));
  }

  // Posts ops to the Pi. Shown at once; the Pi's answer replaces the view, a
  // refusal or no answer takes the change back with a toast.
  function send(ops) {
    var L = live();
    var C = tv.C;
    if (!tv.server) return;
    if (!L || typeof L.post !== 'function') {
      if (C) C.toast(tr('grocery.saveFailed', 'That didn’t save: {why}', { why: tr('grocery.tvUnreachable', 'the Pi didn’t answer') }), 4500);
      return;
    }
    var entry = { ops: ops, at: new Date().getTime() };
    tv.pending.push(entry);
    refresh();
    L.post('/grocery/ops', { ops: ops }, function (err, data, code) {
      var at = tv.pending.indexOf(entry);
      if (at >= 0) tv.pending.splice(at, 1);
      try {
        if (!err && data && data.items instanceof Array) {
          // The answer's rev is the whole state's, not this list's: never compare it.
          takeServer(data.items, undefined, false);
          return;
        }
        if (window.console && console.warn) console.warn('Groceries: the Pi did not take a change (' + (code || 'no answer') + ')');
        if (C) C.toast(tr('grocery.saveFailed', 'That didn’t save: {why}', { why: why(err, code) }), 4500);
      } catch (e) { /* drawn below */ }
      refresh();
    });
  }

  function div(cls, parent, text) {
    var n = el('div', cls, text);
    if (parent) parent.appendChild(n);
    return n;
  }

  function sizeOf(ctx) {
    try { return ctx.size() || {}; } catch (e) { return {}; }
  }

  /* --- the tile --- */

  function tileRow(item, parent) {
    var r = div('gt-trow' + (item.done ? ' is-done' : '') + (item.pending ? ' is-pending' : ''), parent);
    var box = el('span', 'gt-tbox');
    if (item.done) box.innerHTML = svgHTML('check');
    r.appendChild(box);
    r.appendChild(el('span', 'gt-tname', item.name));
    return r;
  }

  function footText(c, hidden) {
    var parts = [];
    if (hidden) parts.push(tr('grocery.more', '+{n} more', { n: hidden }));
    if (c.ticked) parts.push(tr('grocery.inCartN', '{n} in the cart', { n: c.ticked }));
    if (liveState() !== 'live' && live()) parts.push(tr('grocery.notLive', 'Not live'));
    return parts.join(' · ');
  }

  // Rows leave from the bottom until the foot line fits inside the body.
  function fitRows(body, list, foot, rows, c) {
    var limit = body.getBoundingClientRect().bottom;
    var shown = rows.length;
    while (shown > 0 && foot.getBoundingClientRect().bottom > limit + 0.5) {
      shown -= 1;
      list.removeChild(rows[shown]);
      foot.textContent = footText(c, c.total - shown);
    }
    if (!shown) list.style.display = 'none';
  }

  function refitSoon(body) {
    tv.fitH = body.clientHeight;
    if (tv.fitTimer) clearTimeout(tv.fitTimer);
    tv.fitTimer = setTimeout(function () {
      tv.fitTimer = null;
      try {
        var h = body.clientHeight;
        if (h && Math.abs(h - tv.fitH) > 1 && tv.fitCount < 2 && tv.C) { tv.fitCount += 1; tv.C.redrawTile(); } else tv.fitCount = 0;
      } catch (e) { tv.fitCount = 0; }
    }, 400);
  }

  function renderTile(body, ctx) {
    body.innerHTML = '';
    var s = sizeOf(ctx);
    var tier = s.tier || 'standard';
    var one = s.cols === 1;
    var box = div('gt-tile gt-tile-' + tier + (one ? ' gt-tile-one' : ''), body);
    var items = view();
    if (!items) {
      box.className += ' hub-dormant';
      var wait = live() && liveState() !== 'off' ? tr('grocery.loading', 'Loading the list…') : tr('grocery.noPi', 'The list lives on the Pi');
      div('gt-msg', box, one ? '–' : wait);
      return;
    }
    var all = sorted(items);
    var c = counts(all);
    if (one) {
      div('gt-one-num', box, String(c.left));
      return;
    }
    if (tier === 'strip') {
      var line = div('gt-strip', box);
      if (!c.total) { line.appendChild(el('span', 'gt-strip-word', tr('grocery.listEmpty', 'List is empty'))); return; }
      if (!c.left) { line.appendChild(el('span', 'gt-strip-word', tr('grocery.allDone', 'All in the cart'))); return; }
      line.appendChild(el('span', 'gt-strip-num', tr('grocery.left', '{n} left', { n: c.left })));
      line.appendChild(el('span', 'gt-strip-dot', '·'));
      line.appendChild(el('span', 'gt-strip-next gt-tname', all[0].name));
      return;
    }
    var hero = div('gt-hero', box);
    if (!c.total) {
      hero.appendChild(el('span', 'gt-hero-word', tr('grocery.listEmpty', 'List is empty')));
      div('gt-hint', box, tr('grocery.tvEmptyHint', 'Open it to add, or add from a phone.'));
      return;
    }
    if (!c.left) {
      hero.appendChild(el('span', 'gt-hero-word', tr('grocery.allDone', 'All in the cart')));
    } else {
      hero.appendChild(el('span', 'gt-hero-num', String(c.left)));
      hero.appendChild(el('span', 'gt-hero-cap', tr('grocery.toGet', 'to get')));
    }
    var list = div('gt-tlist', box);
    var rows = [];
    for (var i = 0; i < all.length; i++) rows.push(tileRow(all[i], list));
    var foot = div('gt-foot', box, footText(c, 0));
    fitRows(body, list, foot, rows, c);
    if (!foot.textContent) foot.style.display = 'none';
    refitSoon(body);
  }

  /* --- the panel --- */

  function panelRow(item, parent) {
    var row = div('gt-row' + (item.done ? ' is-done' : '') + (item.pending ? ' is-pending' : ''), parent);
    var main = div('gt-main f', row);
    main.setAttribute('data-key', 'item:' + item.id);
    main.setAttribute('role', 'button');
    main.setAttribute('aria-label', item.done ? tr('grocery.untick', 'Untick {name}', { name: item.name }) : tr('grocery.tick', 'Tick {name}', { name: item.name }));
    var tick = el('span', 'gt-box');
    tick.innerHTML = svgHTML('check');
    main.appendChild(tick);
    main.appendChild(el('span', 'gt-name', item.name));
    var del = div('gt-del f', row);
    del.setAttribute('data-key', 'del:' + item.id);
    del.setAttribute('role', 'button');
    del.setAttribute('aria-label', tr('grocery.remove', 'Remove {name}', { name: item.name }));
    var pill = el('span', 'gt-pill');
    pill.appendChild(el('span', 'gt-pill-label', tr('grocery.removeBtn', 'Remove')));
    pill.appendChild(el('span', 'gt-pill-armed', tr('grocery.removeArmed', 'OK again to remove')));
    del.appendChild(pill);
    var ic = el('span', 'gt-del-ic');
    ic.innerHTML = svgHTML('cross');
    del.appendChild(ic);
    if (tv.armed === item.id) del.className += ' is-armed';
    return row;
  }

  function section(parent, cls, label, n) {
    var sec = div('gt-sec ' + cls, parent);
    var head = div('gt-sec-head', sec);
    head.appendChild(el('span', 'gt-sec-name', label));
    head.appendChild(el('span', 'gt-sec-count', String(n)));
    return { sec: sec, head: head };
  }

  function renderPanel(body, ctx) {
    body.innerHTML = '';
    tv.panel = body;
    var full = ctx.mode() === 'full';
    var box = div('gt-panel' + (full ? ' is-full' : ''), body);
    var items = view();
    if (!items) {
      ctx.setSub('');
      var wait = live() && liveState() !== 'off' ? tr('grocery.loading', 'Loading the list…') : tr('grocery.noPi', 'The list lives on the Pi');
      div('gt-msg gt-panel-msg hub-dormant', box, wait);
      return;
    }
    var all = sorted(items);
    var c = counts(all);
    var sub = c.left ? tr('grocery.summary', '{n} to get', { n: c.left }) : tr('grocery.allDone', 'All in the cart');
    if (!c.total) sub = tr('grocery.listEmpty', 'List is empty');
    if (liveState() !== 'live') sub += ' · ' + tr('grocery.notLive', 'Not live');
    ctx.setSub(sub);

    var add = div('gt-add', box);
    var plus = el('span', 'gt-add-icon');
    plus.innerHTML = svgHTML('plus');
    add.appendChild(plus);
    var input = el('input', 'f gt-input');
    input.setAttribute('type', 'text');
    input.setAttribute('data-key', 'add');
    input.setAttribute('maxlength', '400');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'sentences');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('placeholder', tr('grocery.addPlaceholder', 'Milk, eggs, bread'));
    input.setAttribute('aria-label', tr('grocery.addLabel', 'Add to the list'));
    if (!c.left) input.setAttribute('data-autofocus', '');
    input.addEventListener('blur', function () {
      if (!tv.redrawLater) return;
      tv.redrawLater = false;
      setTimeout(function () {
        try { if (tv.C && tv.C.isOpen() && !typing()) tv.C.redrawPanel(); } catch (e) { /* ignore */ }
      }, 0);
    }, false);
    add.appendChild(input);
    var hint = el('span', 'gt-add-hint');
    hint.appendChild(el('span', 'gt-hint-ok', tr('grocery.hintOk', 'OK to type')));
    hint.appendChild(el('span', 'gt-hint-typing', tr('grocery.hintTyping', 'Commas add several')));
    add.appendChild(hint);
    add.appendChild(el('span', 'gt-add-frame'));

    var left = [], done = [], i;
    for (i = 0; i < all.length; i++) (all[i].done ? done : left).push(all[i]);
    var s1 = section(box, 'gt-sec-left', tr('grocery.secLeft', 'To get'), left.length);
    if (!left.length) div('gt-empty', s1.sec, c.total ? tr('grocery.allDone', 'All in the cart') : tr('grocery.listEmpty', 'List is empty'));
    for (i = 0; i < left.length; i++) {
      var r = panelRow(left[i], s1.sec);
      if (i === 0) r.firstChild.setAttribute('data-autofocus', '');
    }
    if (done.length) {
      var s2 = section(box, 'gt-sec-done', tr('grocery.inCart', 'In the cart'), done.length);
      var clear = el('span', 'gt-clear f', tr('grocery.clear', 'Clear ticked'));
      clear.setAttribute('data-key', 'clear');
      clear.setAttribute('role', 'button');
      s2.head.appendChild(clear);
      for (i = 0; i < done.length; i++) panelRow(done[i], s2.sec);
    }
  }

  /* --- the remote --- */

  function byKey(k) {
    if (!tv.panel) return null;
    var list = tv.panel.querySelectorAll('.f');
    for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-key') === k) return list[i];
    return null;
  }

  function idOf(k, prefix) { return k && k.indexOf(prefix) === 0 ? k.substring(prefix.length) : null; }

  function findItem(id) {
    var items = view() || [];
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }

  function mains() {
    var list = tv.panel ? tv.panel.querySelectorAll('.gt-main') : [];
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }

  function disarm() {
    if (tv.armed === null) return;
    var d = byKey('del:' + tv.armed);
    if (d) d.className = d.className.replace(/\s*is-armed/g, '');
    tv.armed = null;
  }

  // Where focus goes once a row leaves: the row that takes its place, else
  // the one before it, else the Add box.
  function keyAfter(id) {
    var list = mains(), keys = [], at = -1;
    for (var i = 0; i < list.length; i++) {
      var k = list[i].getAttribute('data-key');
      if (k === 'item:' + id) at = keys.length;
      else keys.push(k);
    }
    if (at < 0) return 'add';
    if (at < keys.length) return keys[at];
    return at > 0 ? keys[at - 1] : 'add';
  }

  function onSelect(target, ctx) {
    var k = target.getAttribute('data-key') || '';
    var id = idOf(k, 'item:');
    if (k !== 'del:' + tv.armed) disarm();
    if (id !== null) {
      if (id.indexOf('new:') === 0) return;
      var item = findItem(id);
      if (item) send([{ op: 'check', id: id, done: !item.done }]);
      return;
    }
    id = idOf(k, 'del:');
    if (id !== null) {
      if (id.indexOf('new:') === 0) return;
      var now = new Date().getTime();
      if (tv.armed !== id) {
        tv.armed = id;
        tv.armedAt = now;
        target.className += ' is-armed';
        return;
      }
      // A held OK repeats; the second press has to be a new one.
      if (now - tv.armedAt < 400) return;
      tv.armed = null;
      var next = keyAfter(id);
      send([{ op: 'remove', id: id }]);
      var node = byKey(next) || byKey('add');
      if (node) ctx.focus(node);
      return;
    }
    if (k === 'clear') {
      send([{ op: 'clear' }]);
      var n2 = byKey('add');
      if (n2) ctx.focus(n2);
    }
  }

  function onSubmit(target, ctx) {
    if (target.getAttribute('data-key') !== 'add') return;
    var p = parseAdd(target.value, view() || []);
    if (p.tooLong.length) { ctx.toast(tr('grocery.tooLong', 'At most {n} characters per item', { n: MAX_NAME }), 4500); return; }
    target.value = '';
    if (p.already.length) ctx.toast(tr('grocery.already', 'Already on the list: {names}', { names: p.already.join(', ') }), 4500);
    if (!p.names.length) { refresh(); return; }
    var now = new Date().getTime(), ops = [];
    for (var i = 0; i < p.names.length && i < 20; i++) {
      tv.ownAdds[key(p.names[i])] = now;
      ops.push({ op: 'add', name: p.names[i] });
    }
    send(ops);
  }

  // Up and Down walk one list: the Add box, the rows to get, Clear ticked,
  // the rows in the cart (from a row's Remove too, so Down never jumps to the
  // next Remove). Right from a row goes to its Remove, Left back. Down from
  // the head's Full screen button goes to the Add box. Up from the Add box
  // is left to the hub (to the head).
  function stops() {
    var out = [], b = addBox(), c = byKey('clear');
    if (b) out.push(b);
    var list = mains();
    for (var i = 0; i < list.length; i++) {
      if (c && list[i].parentNode.parentNode.className.indexOf('gt-sec-done') >= 0 && out.indexOf(c) < 0) out.push(c);
      out.push(list[i]);
    }
    if (c && out.indexOf(c) < 0) out.push(c);
    return out;
  }

  function has(node, cls) { return !!node && typeof node.className === 'string' && (' ' + node.className + ' ').indexOf(' ' + cls + ' ') >= 0; }

  function onMove(dir, from, ctx) {
    if (!tv.panel || !from) return undefined;
    if (!tv.panel.contains(from)) return dir === 'down' ? addBox() || undefined : undefined;
    var isDel = has(from, 'gt-del'), isMain = has(from, 'gt-main');
    if (dir === 'left' || dir === 'right') {
      if (isDel && dir === 'left') { disarm(); return from.parentNode.querySelector('.gt-main') || true; }
      if (isMain && dir === 'right') return from.parentNode.querySelector('.gt-del') || true;
      return isDel || isMain ? true : undefined;
    }
    disarm();
    var list = stops();
    var at = list.indexOf(isDel ? from.parentNode.querySelector('.gt-main') : from);
    if (at < 0) return undefined;
    if (dir === 'up') return at > 0 ? list[at - 1] : undefined;
    return at < list.length - 1 ? list[at + 1] : true;
  }

  var tvWidget = {
    id: 'grocery',
    titleKey: 'grocery.title',
    icon: 'basket',               // HUB_ICONS (app/icons.js) on the TV
    touchIcon: PATHS.basket,      // a path for app/touch.js
    resource: 'grocery',
    summary: summary,
    renderTouch: renderTouch,
    expandable: true,
    activity: 'grocery',
    stagger: '.gt-add, .gt-sec',

    init: function (ctx) {
      tv.C = ctx;
      var L = ctx.live;
      if (L) {
        try {
          var d = L.get('grocery');
          if (d && d.items) takeServer(d.items, undefined, false);
          L.on('grocery', function (data, rev) {
            if (data && data.items) takeServer(data.items, rev, true);
          });
        } catch (e) { /* the tile says it waits */ }
      }
      var I = root.HUB_I18N;
      if (I && typeof I.onChange === 'function') {
        I.onChange(function () {
          try {
            if (typeof ctx.retitle === 'function') ctx.retitle();
            refresh();
          } catch (e) { /* next draw */ }
        });
      }
    },
    renderTile: renderTile,
    renderPanel: renderPanel,
    onSelect: onSelect,
    onSubmit: onSubmit,
    onMove: onMove,
    onMode: function (mode, ctx) { ctx.redrawPanel(); },
    onStatus: function (ctx) { ctx.redrawTile(); },
    onClose: function () { disarm(); tv.panel = null; tv.redrawLater = false; }
  };
  try {
    Object.defineProperty(tvWidget, 'title', { get: function () { return tr('grocery.title', 'Groceries'); }, enumerable: true, configurable: true });
    Object.defineProperty(tvWidget, 'shortTitle', { get: function () { return tr('grocery.titleShort', 'Grocery'); }, enumerable: true, configurable: true });
  } catch (e) {
    tvWidget.title = 'Groceries';
  }

  // For the tests (dev/grocery-test.js).
  root.HUB_GROCERY_TV = { state: tv, view: view };

  (root.HUB_WIDGETS = root.HUB_WIDGETS || []).push(tvWidget);
})(typeof window !== 'undefined' ? window : this);
