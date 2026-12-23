/* =====================================================================
   VISTECTUS — the Grid Map (one copy for every system and chronicle)
   ---------------------------------------------------------------------
   A battle map: the Storyteller / Dungeon Master uploads the layout of a
   place, the page lays a grid over it (100 pixels = 1 square = 5 ft) and
   tokens go on the squares:
     - the players' characters, from their portraits;
     - named NPCs, chosen from the NPCs shown to the players;
     - unnamed NPCs, named on the spot, with a generic figure;
     - vehicles: a motorcycle (1 x 2 squares), a car (2 x 3) or a truck
       or van (2 x 4), turned in steps of 90 degrees.
   Creatures take 1 square (Small, Medium), 2 x 2 (Large), 3 x 3 (Huge)
   or 4 x 4 and more (Gargantuan).

   The page is a thin shell. It holds the breadcrumb
   (<nav class="crumbs">), loads the chronicle's players and NPCs data
   files when it has them, supabase-js, builders/config.js, /gate.js,
   /content.js, grid-map.css and this file, and says on <body>:
     data-chronicle       the chronicle's id (as in the database)
     data-chronicle-name  its name
     data-dm-label        "Storyteller" / "Dungeon Master"
     data-party-label     "cell" / "coterie" / "party"
     data-system-label    the game, over the title
     data-players         the players list's global ("HUNTER_PLAYERS")
     data-npcs            the NPCs list's global ("HUNTER_NPCS")
     data-site            the way back to the chronicle's folder ("../"),
                          for the pictures named in its data files

   The data lives in Supabase (shared/grid/setup.sql): the grid_maps
   table and the private 'grid-maps' bucket. The chronicle's Storyteller
   sees and changes every map; players see the maps shown to them, which
   refresh by themselves every few seconds while the page is open.

   This file holds no chronicle content. Keep it that way: it is public.
   ===================================================================== */
(function () {
  "use strict";

  var body = document.body;
  function attr(n, d) { var v = body.getAttribute(n); return v && v.trim() ? v.trim() : d; }
  var CHRONICLE = attr("data-chronicle", "") || attr("data-campaign", "");
  var CHRONICLE_NAME = attr("data-chronicle-name", "") || attr("data-campaign-name", CHRONICLE);
  var DM = attr("data-dm-label", "Storyteller");
  var PARTY = attr("data-party-label", "players");
  var SYSTEM = attr("data-system-label", "");
  var SITE = attr("data-site", "../");
  var PLAYERS_VAR = attr("data-players", ""), NPCS_VAR = attr("data-npcs", "");

  var TABLE = "grid_maps", BUCKET = "grid-maps";
  var CELL = 100;          // pixels per square
  var FEET = 5;            // feet per square
  var MAX_SQUARES = 80;    // the most squares across or down (400 ft)
  var POLL_MS = 4000;      // players: how often the map is read again
  var MAX_BYTES = 10 * 1024 * 1024;

  var SIZES = [
    { key: "small",         label: "Small",      n: 1 },
    { key: "medium",        label: "Medium",     n: 1 },
    { key: "large",         label: "Large",      n: 2 },
    { key: "huge",          label: "Huge",       n: 3 },
    { key: "gargantuan",    label: "Gargantuan", n: 4 },
    { key: "gargantuan-5",  label: "Gargantuan", n: 5 },
    { key: "gargantuan-6",  label: "Gargantuan", n: 6 }
  ];
  function sizeOf(key) { for (var i = 0; i < SIZES.length; i++) if (SIZES[i].key === key) return SIZES[i]; return SIZES[1]; }
  function sizeText(s) { var ft = s.n * FEET; return s.label + " · " + ft + " × " + ft + " ft"; }

  var SIDES = {
    party:   { label: "The " + PARTY, ring: "" },
    ally:    { label: "Ally",         ring: "var(--gm-ally)" },
    neutral: { label: "Neutral",      ring: "var(--gm-neutral)" },
    hostile: { label: "Hostile",      ring: "var(--gm-hostile)" }
  };
  var VEHICLES = {
    small:  { label: "Motorcycle",   kind: "small",  w: 1, h: 2 },
    medium: { label: "Car",          kind: "medium", w: 2, h: 3 },
    large:  { label: "Truck or van", kind: "large",  w: 2, h: 4 }
  };
  var COLOURS = {
    black: "#22262c", white: "#e4e2dc", grey: "#7a7f87", red: "#9b2226",
    blue: "#1f4a86", green: "#2f6a3e", yellow: "#c9a227", brown: "#6b4a2b"
  };

  var S = {
    db: null, isST: false, maps: [], cur: null, sel: null, tab: "party",
    players: [], npcs: [], npcError: false, listsLoaded: false,
    urls: {}, view: { x: 0, y: 0, z: 1 }, viewFor: null, grid: "dark",
    saving: false, again: null, saveT: null, setupMissing: false
  };
  try { S.grid = localStorage.getItem("gm-grid-style") || "dark"; } catch (e) { /* private mode */ }

  /* ------------------------------------------------------------ helpers */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function uid(prefix) { return (prefix || "t") + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function initials(name) {
    var w = String(name || "?").replace(/[^\p{L}\p{N}\s'-]/gu, " ").trim().split(/\s+/).filter(Boolean);
    if (!w.length) return "?";
    return (w.length === 1 ? w[0].slice(0, 2) : w[0].charAt(0) + w[w.length - 1].charAt(0)).toUpperCase();
  }
  // A picture named in a data file (relative to the chronicle's folder)
  // or a full https link; anything else is refused.
  function picUrl(p) {
    p = String(p || "").trim();
    if (!p) return "";
    if (/^https:\/\//i.test(p)) return p;
    if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.charAt(0) === "/" || p.indexOf("..") >= 0 || p.indexOf("\\") >= 0) return "";
    if (!/\.(jpe?g|png|webp|gif)$/i.test(p)) return "";
    // Members-only pictures come from the private store as short-lived links.
    var C = window.ChronicleContent;
    if (C && C.fileUrl) { var r = C.fileUrl(p); if (r !== p && /^https:\/\//i.test(r)) return r; }
    if (/^chronicle-files\//.test(p)) return "";
    return SITE + encodeURI(p);
  }
  function current() { for (var i = 0; i < S.maps.length; i++) if (S.maps[i].id === S.cur) return S.maps[i]; return null; }
  function tokenById(m, id) { if (!m) return null; for (var i = 0; i < m.tokens.length; i++) if (m.tokens[i].id === id) return m.tokens[i]; return null; }
  function withTimeout(p, ms) { return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error("The database did not answer in time.")); }, ms); })]); }
  function errText(e) { return (e && (e.message || e.error_description || e.details)) || String(e || "Something went wrong."); }
  function isMissing(e) { var m = errText(e); return (e && (e.code === "42P01" || e.code === "PGRST205")) || /grid_maps|relation .* does not exist|schema cache/i.test(m); }
  function feet(n) { return n * FEET; }

  /* ------------------------------------------------------------ pictures */
  var FIGURE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.2" r="4.2"/><path d="M3.6 21.5c.4-5 3.9-8 8.4-8s8 3 8.4 8z"/></svg>';
  function vehicleSvg(kind, colour) {
    var c = COLOURS[colour] || COLOURS.black;
    var glass = "#1d2a38", tyre = "#0d0d0d", edge = "rgba(0,0,0,.55)";
    if (kind === "small") {
      return '<svg viewBox="0 0 100 200" aria-hidden="true">' +
        '<rect x="38" y="6" width="24" height="44" rx="11" fill="' + tyre + '"/>' +
        '<rect x="38" y="150" width="24" height="44" rx="11" fill="' + tyre + '"/>' +
        '<rect x="8" y="46" width="84" height="9" rx="4.5" fill="#2b2b2b"/>' +
        '<rect x="28" y="40" width="44" height="122" rx="20" fill="' + c + '" stroke="' + edge + '" stroke-width="3"/>' +
        '<ellipse cx="50" cy="66" rx="13" ry="11" fill="' + glass + '"/>' +
        '<rect x="35" y="92" width="30" height="56" rx="13" fill="rgba(0,0,0,.4)"/></svg>';
    }
    if (kind === "large") {
      return '<svg viewBox="0 0 200 400" aria-hidden="true">' +
        '<rect x="6" y="52" width="20" height="50" rx="6" fill="' + tyre + '"/><rect x="174" y="52" width="20" height="50" rx="6" fill="' + tyre + '"/>' +
        '<rect x="6" y="290" width="20" height="54" rx="6" fill="' + tyre + '"/><rect x="174" y="290" width="20" height="54" rx="6" fill="' + tyre + '"/>' +
        '<rect x="22" y="10" width="156" height="120" rx="26" fill="' + c + '" stroke="' + edge + '" stroke-width="4"/>' +
        '<path d="M40 38 L160 38 L150 78 L50 78 Z" fill="' + glass + '"/>' +
        '<rect x="34" y="14" width="22" height="9" rx="3" fill="#f3e6b0"/><rect x="144" y="14" width="22" height="9" rx="3" fill="#f3e6b0"/>' +
        '<rect x="16" y="134" width="168" height="256" rx="8" fill="' + c + '" stroke="' + edge + '" stroke-width="4"/>' +
        '<rect x="16" y="134" width="168" height="256" rx="8" fill="rgba(255,255,255,.12)"/>' +
        '<path d="M30 180 H170 M30 230 H170 M30 280 H170 M30 330 H170" stroke="rgba(0,0,0,.25)" stroke-width="4"/></svg>';
    }
    return '<svg viewBox="0 0 200 300" aria-hidden="true">' +
      '<rect x="12" y="44" width="22" height="52" rx="7" fill="' + tyre + '"/><rect x="166" y="44" width="22" height="52" rx="7" fill="' + tyre + '"/>' +
      '<rect x="12" y="204" width="22" height="52" rx="7" fill="' + tyre + '"/><rect x="166" y="204" width="22" height="52" rx="7" fill="' + tyre + '"/>' +
      '<rect x="24" y="10" width="152" height="280" rx="44" fill="' + c + '" stroke="' + edge + '" stroke-width="4"/>' +
      '<path d="M44 96 L156 96 L146 132 L54 132 Z" fill="' + glass + '"/>' +
      '<rect x="54" y="132" width="92" height="92" rx="10" fill="rgba(0,0,0,.18)"/>' +
      '<path d="M54 224 L146 224 L154 252 L46 252 Z" fill="' + glass + '"/>' +
      '<rect x="40" y="16" width="26" height="10" rx="4" fill="#f3e6b0"/><rect x="134" y="16" width="26" height="10" rx="4" fill="#f3e6b0"/>' +
      '<rect x="40" y="276" width="26" height="8" rx="3" fill="#b3261e"/><rect x="134" y="276" width="26" height="8" rx="3" fill="#b3261e"/></svg>';
  }

  // How many squares a token covers, and its unturned size (vehicles).
  function dims(t) {
    if (t.kind === "vehicle") {
      var v = VEHICLES[t.vehicle] || VEHICLES.medium;
      var turned = ((t.rot || 0) % 180) !== 0;
      return { w: turned ? v.h : v.w, h: turned ? v.w : v.h, bw: v.w, bh: v.h };
    }
    var n = sizeOf(t.size).n;
    return { w: n, h: n, bw: n, bh: n };
  }
  function describe(t) {
    if (t.kind === "vehicle") { var v = VEHICLES[t.vehicle] || VEHICLES.medium; return v.label + " · " + feet(v.w) + " × " + feet(v.h) + " ft"; }
    var who = t.kind === "player" ? "The " + PARTY : t.kind === "npc" ? "NPC" : "Unnamed NPC";
    return who + " · " + sizeText(sizeOf(t.size));
  }
  function ringOf(t) {
    var side = SIDES[t.side] || (t.kind === "player" ? SIDES.party : SIDES.neutral);
    return side.ring;
  }

  // The small round picture used in the panel's lists.
  function avatar(t) {
    var el = document.createElement("span");
    el.className = "gm-av";
    if (t.kind === "vehicle") { el.className += " veh"; el.innerHTML = vehicleSvg(t.vehicle, t.colour); return el; }
    var ring = ringOf(t); if (ring) el.style.setProperty("--ring", ring);
    fillFace(el, t, true);
    return el;
  }
  // A portrait, or the generic figure, or the initials.
  function fillFace(el, t, lazy) {
    var src = t.kind === "generic" ? "" : picUrl(t.pic);
    if (src) {
      var img = document.createElement("img");
      img.alt = ""; img.decoding = "async"; img.draggable = false;
      if (lazy) img.loading = "lazy";
      img.onerror = function () { img.remove(); fallback(); };
      img.src = src;
      el.appendChild(img);
    } else fallback();
    function fallback() {
      if (t.kind === "generic") { el.insertAdjacentHTML("beforeend", FIGURE); return; }
      var s = document.createElement("span"); s.className = "ini"; s.textContent = initials(t.name); el.appendChild(s);
    }
  }

  /* ------------------------------------------------------------ the page */
  var app, stage, world, img, gridEl, tokensEl, emptyEl, panel, statusEl, zlabel, modal, toastEl;
  function build() {
    app = document.createElement("div");
    app.id = "gm-app";
    app.innerHTML =
      '<div id="gm-stage" aria-label="Grid map">' +
        '<div id="gm-world"><img id="gm-img" alt=""><div id="gm-grid"></div><div id="gm-tokens"></div></div>' +
        '<div class="gm-empty" id="gm-empty"><p class="eyebrow">Grid map</p><h2>Opening…</h2></div>' +
        '<div class="gm-hud status" id="gm-status" hidden></div>' +
        '<div class="gm-hud scale" id="gm-scale" hidden><span class="sq"></span>1 square = ' + FEET + ' ft</div>' +
        '<div class="gm-hud zoom" id="gm-zoom" hidden>' +
          '<button type="button" class="gm-zbtn" data-z="out" title="Zoom out">−</button>' +
          '<span id="gm-zlabel">100%</span>' +
          '<button type="button" class="gm-zbtn" data-z="in" title="Zoom in">+</button>' +
          '<button type="button" class="gm-zbtn" data-z="fit" title="Fit the whole map">Fit</button>' +
          '<button type="button" class="gm-zbtn" data-z="one" title="Actual size: 100 pixels per square">1:1</button>' +
        '</div>' +
      '</div>' +
      '<aside id="gm-panel" aria-label="Grid map controls"></aside>';
    body.appendChild(app);
    modal = document.createElement("div"); modal.className = "gm-modal"; modal.hidden = true; body.appendChild(modal);
    toastEl = document.createElement("div"); toastEl.className = "gm-toast"; toastEl.hidden = true; toastEl.setAttribute("role", "status"); body.appendChild(toastEl);
    stage = $("gm-stage"); world = $("gm-world"); img = $("gm-img"); gridEl = $("gm-grid"); tokensEl = $("gm-tokens");
    emptyEl = $("gm-empty"); panel = $("gm-panel"); statusEl = $("gm-status"); zlabel = $("gm-zlabel");
    $("gm-zoom").addEventListener("click", function (e) {
      var b = e.target.closest("[data-z]"); if (!b) return;
      var z = b.getAttribute("data-z"), r = stage.getBoundingClientRect();
      if (z === "fit") fit();
      else if (z === "one") zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / S.view.z);
      else zoomAt(r.left + r.width / 2, r.top + r.height / 2, z === "in" ? 1.25 : 0.8);
    });
    wireStage();
    panel.addEventListener("click", onPanelClick);
    panel.addEventListener("change", onPanelChange);
    panel.addEventListener("input", onPanelInput);
    document.addEventListener("keydown", onKey);
  }

  var toastT = null;
  function toast(msg) {
    toastEl.textContent = msg; toastEl.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.hidden = true; }, 3200);
  }
  function status(msg, isError) {
    if (!msg) { statusEl.hidden = true; return; }
    statusEl.textContent = msg; statusEl.hidden = false;
    statusEl.classList.toggle("is-error", !!isError);
  }
  function showEmpty(eyebrow, title, html) {
    emptyEl.hidden = false;
    emptyEl.innerHTML = '<p class="eyebrow">' + esc(eyebrow) + '</p><h2>' + esc(title) + '</h2>' + (html || "");
    world.classList.remove("is-on");
    $("gm-zoom").hidden = true; $("gm-scale").hidden = true;
  }

  /* ------------------------------------------------------------ loading */
  async function start() {
    build();
    if (!CHRONICLE) return showEmpty("Grid map", "No chronicle", "<p>This page does not say which chronicle it belongs to.</p>");
    var g;
    try { g = await window.Gate.ready; } catch (e) { return; }
    S.db = (g && g.db) || window.Gate.db;
    try {
      var r = await withTimeout(S.db.rpc("is_chronicle_storyteller", { p_chronicle: CHRONICLE }), 10000);
      S.isST = !r.error && r.data === true;
    } catch (e) { S.isST = g && g.role === "storyteller"; }
    if (!S.isST && g && g.role === "storyteller") S.isST = true;
    body.classList.toggle("gm-st", S.isST);
    await loadMaps(true);
    if (S.isST) loadLists();
    else setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden && !S.isST) poll(); });
  }

  async function loadMaps(first) {
    try {
      var r = await withTimeout(S.db.from(TABLE).select("*").eq("chronicle", CHRONICLE).order("created_at", { ascending: true }), 12000);
      if (r.error) throw r.error;
      S.setupMissing = false;
      S.maps = (r.data || []).map(normalise);
    } catch (e) {
      console.error(e);
      if (isMissing(e)) {
        S.setupMissing = true;
        renderPanel();
        return showEmpty("Grid map", "Not set up yet",
          "<p>The Grid Map needs its table in the database. " + (S.isST ? "Run <code>shared/grid/setup.sql</code> in the Supabase SQL Editor once, then open this page again." : "Ask your " + esc(DM) + " to finish setting it up.") + "</p>");
      }
      if (first) { renderPanel(); return showEmpty("Grid map", "Could not open", "<p>The grid maps could not be read just now. Try again in a moment.</p>"); }
      return;
    }
    if (!current()) S.cur = pickDefault();
    renderAll();
  }
  function normalise(m) {
    m.tokens = Array.isArray(m.tokens) ? m.tokens.filter(function (t) { return t && typeof t === "object" && t.id; }) : [];
    return m;
  }
  function pickDefault() {
    var want = "";
    try { want = localStorage.getItem("gm-map:" + CHRONICLE) || ""; } catch (e) { /* */ }
    if (want && S.maps.some(function (m) { return m.id === want; })) return want;
    if (!S.maps.length) return null;
    // Players follow the map most recently changed.
    var best = S.maps[0];
    S.maps.forEach(function (m) { if (String(m.updated_at) > String(best.updated_at)) best = m; });
    return S.isST ? S.maps[S.maps.length - 1].id : best.id;
  }

  // Players: read the maps again, and redraw only what changed.
  var lastSeen = "";
  async function poll() {
    if (document.hidden || S.isST || !S.db) return;
    var r;
    try { r = await withTimeout(S.db.from(TABLE).select("*").eq("chronicle", CHRONICLE).order("created_at", { ascending: true }), 8000); }
    catch (e) { return; }
    if (r.error) return;
    var rows = (r.data || []).map(normalise);
    var stamp = rows.map(function (m) { return m.id + "@" + m.updated_at + "@" + m.revealed; }).join("|");
    if (stamp === lastSeen) return;
    lastSeen = stamp;
    var before = current();
    var newest = null;
    rows.forEach(function (m) { if (!newest || String(m.updated_at) > String(newest.updated_at)) newest = m; });
    S.maps = rows;
    // Follow the Storyteller to whichever map they last changed.
    if (newest && (!before || String(newest.updated_at) > String(before.updated_at)) && newest.id !== S.cur) { S.cur = newest.id; S.viewFor = null; }
    if (!current()) S.cur = pickDefault();
    renderAll();
  }

  // The Storyteller's lists: the players, and the NPCs shown to them.
  async function loadLists() {
    var CC = window.ChronicleContent;
    var players = (PLAYERS_VAR && Array.isArray(window[PLAYERS_VAR])) ? window[PLAYERS_VAR] : [];
    var npcs = (NPCS_VAR && Array.isArray(window[NPCS_VAR])) ? window[NPCS_VAR] : [];
    try {
      if (CC && CC.merge) {
        var got = await Promise.all([CC.merge("player", players, CHRONICLE), CC.merge("npc", npcs, CHRONICLE)]);
        players = got[0]; npcs = got[1];
      }
    } catch (e) { console.warn(e); }
    var hidden = null;
    try {
      var r = await withTimeout(S.db.from("archive_hidden").select("item").eq("chronicle", CHRONICLE).eq("kind", "npcs"), 10000);
      if (r.error) throw r.error;
      hidden = {};
      (r.data || []).forEach(function (x) { hidden[x.item] = true; });
    } catch (e) { console.error(e); }
    S.players = players.filter(function (p) { return p && p.name; });
    S.npcError = !hidden;
    S.npcs = hidden ? npcs.filter(function (n) { return n && n.name && !hidden[n.name]; }) : [];
    S.listsLoaded = true;
    renderPanel();
  }

  /* ------------------------------------------------------------ drawing */
  function renderAll() { renderMap(); renderPanel(); }

  async function signedUrl(path) {
    var c = S.urls[path];
    if (c && c.until > Date.now()) return c.url;
    var r = await S.db.storage.from(BUCKET).createSignedUrl(path, 6 * 3600);
    if (r.error || !r.data) throw r.error || new Error("No address for the picture.");
    S.urls[path] = { url: r.data.signedUrl, until: Date.now() + 5 * 3600 * 1000 };
    return r.data.signedUrl;
  }

  var shownPath = "";
  async function renderMap() {
    var m = current();
    if (S.setupMissing) return;
    if (!m) {
      shownPath = "";
      tokensEl.textContent = "";
      img.removeAttribute("src");
      if (S.isST) return showEmpty("Grid map", "No grid maps yet",
        "<p>Upload the layout of a place. A grid is laid over it at 100 pixels per square, each square " + FEET + " ft, and you can place the " + esc(PARTY) + ", NPCs and vehicles on it.</p>" +
        '<p><button type="button" class="gm-btn primary" id="gm-empty-new">＋ Upload a layout</button></p>');
      return showEmpty("Grid map", "Nothing on the table yet", "<p>The " + esc(DM) + " has not shown a grid map to the " + esc(PARTY) + " yet. This page will show it as soon as they do.</p>");
    }
    emptyEl.hidden = true;
    world.classList.add("is-on");
    $("gm-zoom").hidden = false; $("gm-scale").hidden = false;
    var W = m.cols * CELL, H = m.rows * CELL;
    world.style.width = W + "px"; world.style.height = H + "px";
    gridEl.style.width = W + "px"; gridEl.style.height = H + "px";
    gridEl.className = S.grid === "light" ? "gl-light" : S.grid === "off" ? "gl-off" : "";
    img.style.width = W + "px";
    if (shownPath !== m.image_path) {
      shownPath = m.image_path;
      img.removeAttribute("src");
      try {
        var url = await signedUrl(m.image_path);
        if (shownPath === m.image_path) img.src = url;
      } catch (e) { console.error(e); status("The picture could not be opened.", true); }
    }
    if (S.viewFor !== m.id) { S.viewFor = m.id; fit(); }
    renderTokens();
  }

  function renderTokens() {
    var m = current();
    tokensEl.textContent = "";
    if (!m) return;
    // Vehicles underneath, then the largest creatures, the smallest on top.
    m.tokens.map(function (t, i) { return { t: t, i: i, k: t.kind === "vehicle" ? 0 : 11 - sizeOf(t.size).n }; })
      .sort(function (a, b) { return a.k === b.k ? a.i - b.i : a.k - b.k; })
      .forEach(function (o) { tokensEl.appendChild(tokenEl(o.t)); });
  }
  function placeEl(el, t) {
    var d = dims(t);
    el.style.left = (t.x * CELL) + "px"; el.style.top = (t.y * CELL) + "px";
    el.style.width = (d.w * CELL) + "px"; el.style.height = (d.h * CELL) + "px";
  }
  function tokenEl(t) {
    var d = dims(t);
    var el = document.createElement("div");
    el.className = "gm-token gm-" + (t.kind || "generic") + (t.id === S.sel ? " is-selected" : "");
    el.setAttribute("data-id", t.id);
    el.title = (t.name ? t.name + " — " : "") + describe(t);
    placeEl(el, t);
    if (t.kind === "vehicle") {
      var v = document.createElement("div");
      v.className = "gm-veh";
      v.style.width = (d.bw * CELL) + "px"; v.style.height = (d.bh * CELL) + "px";
      v.style.left = ((d.w - d.bw) * CELL / 2) + "px"; v.style.top = ((d.h - d.bh) * CELL / 2) + "px";
      v.style.transform = "rotate(" + (t.rot || 0) + "deg)";
      v.innerHTML = vehicleSvg(t.vehicle, t.colour);
      el.appendChild(v);
    } else {
      var disc = document.createElement("div");
      disc.className = "gm-disc";
      var n = sizeOf(t.size).n, inset = t.size === "small" ? 16 : 6 + (n - 1) * 4;
      disc.style.left = disc.style.top = inset + "px";
      disc.style.width = disc.style.height = (n * CELL - inset * 2) + "px";
      disc.style.borderWidth = Math.round(6 + (n - 1) * 3) + "px";
      var ring = ringOf(t); if (ring) disc.style.setProperty("--ring", ring);
      fillFace(disc, t);
      disc.style.setProperty("--ini", Math.round(n * 38) + "px");
      el.appendChild(disc);
    }
    if (t.name) {
      var lab = document.createElement("div");
      lab.className = "gm-label";
      lab.textContent = t.name;
      el.appendChild(lab);
    }
    return el;
  }

  /* ------------------------------------------------------------ panning and zooming */
  function applyView() {
    world.style.transform = "translate(" + S.view.x + "px," + S.view.y + "px) scale(" + S.view.z + ")";
    zlabel.textContent = Math.round(S.view.z * 100) + "%";
  }
  function fit() {
    var m = current(); if (!m) return;
    var r = stage.getBoundingClientRect();
    var W = m.cols * CELL, H = m.rows * CELL;
    var z = clamp(Math.min((r.width - 40) / W, (r.height - 40) / H), 0.05, 1.5);
    S.view = { z: z, x: (r.width - W * z) / 2, y: (r.height - H * z) / 2 };
    applyView();
  }
  function zoomAt(cx, cy, f) {
    var r = stage.getBoundingClientRect();
    var z = clamp(S.view.z * f, 0.05, 4);
    var px = cx - r.left, py = cy - r.top;
    S.view.x = px - (px - S.view.x) * (z / S.view.z);
    S.view.y = py - (py - S.view.y) * (z / S.view.z);
    S.view.z = z;
    applyView();
  }
  function toWorld(cx, cy) {
    var r = stage.getBoundingClientRect();
    return { x: (cx - r.left - S.view.x) / S.view.z, y: (cy - r.top - S.view.y) / S.view.z };
  }
  function centreOn(t) {
    var d = dims(t), r = stage.getBoundingClientRect();
    S.view.x = r.width / 2 - (t.x + d.w / 2) * CELL * S.view.z;
    S.view.y = r.height / 2 - (t.y + d.h / 2) * CELL * S.view.z;
    applyView();
  }

  function wireStage() {
    var pts = {}, g = null;
    // The wheel: a mouse wheel zooms at the pointer; a trackpad's
    // two-finger swipe moves the map and its pinch zooms (the browser
    // sends a pinch as Ctrl + wheel); Shift + wheel moves it sideways.
    stage.addEventListener("wheel", function (e) {
      if (!current()) return;
      e.preventDefault();
      var unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? stage.clientHeight : 1;
      var dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) { zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.01)); return; }
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      var swipe = e.shiftKey || dx !== 0 || (e.deltaMode === 0 && Math.abs(dy) < 40 && !Number.isInteger(dy));
      if (swipe) { S.view.x -= dx; S.view.y -= dy; applyView(); return; }
      zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0015));
    }, { passive: false });

    // Space held: drag the map from anywhere, tokens included.
    var space = false;
    document.addEventListener("keydown", function (e) {
      if (e.code !== "Space" || !modal.hidden || /INPUT|TEXTAREA|SELECT|BUTTON/.test((e.target && e.target.tagName) || "")) return;
      e.preventDefault();
      if (!space) { space = true; stage.classList.add("is-space"); }
    });
    document.addEventListener("keyup", function (e) { if (e.code === "Space") { space = false; stage.classList.remove("is-space"); } });
    window.addEventListener("blur", function () { space = false; stage.classList.remove("is-space"); });
    // Right- or middle-button drags move the map: no menu, no autoscroll.
    stage.addEventListener("contextmenu", function (e) { if (current()) e.preventDefault(); });
    stage.addEventListener("mousedown", function (e) { if (e.button === 1) e.preventDefault(); });

    stage.addEventListener("pointerdown", function (e) {
      if (e.target.closest(".gm-hud") || e.target.closest(".gm-empty")) return;
      if (!current()) return;
      var grabMap = space || (e.pointerType === "mouse" && e.button !== 0);
      if (e.pointerType === "mouse" && e.button > 2) return;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      try { stage.setPointerCapture(e.pointerId); } catch (x) { /* */ }
      var ids = Object.keys(pts);
      if (ids.length === 2) {
        if (g && g.type === "token") endToken(g, true);
        var a = pts[ids[0]], b = pts[ids[1]];
        g = { type: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: S.view.z, x0: S.view.x, y0: S.view.y,
              mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (ids.length > 2) return;
      var tokEl = grabMap ? null : e.target.closest(".gm-token");
      if (tokEl && S.isST) {
        var t = tokenById(current(), tokEl.getAttribute("data-id"));
        if (!t) return;
        select(t.id);
        var p = toWorld(e.clientX, e.clientY);
        g = { type: "token", t: t, el: tokEl, ox: p.x - t.x * CELL, oy: p.y - t.y * CELL, sx: e.clientX, sy: e.clientY, x0: t.x, y0: t.y, moved: false };
        tokEl.classList.add("is-dragging");
        return;
      }
      g = { type: "pan", sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y, moved: false, quiet: grabMap, tok: tokEl ? tokEl.getAttribute("data-id") : null };
      stage.classList.add("is-panning");
    });

    stage.addEventListener("pointermove", function (e) {
      if (!pts[e.pointerId] || !g) return;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (g.type === "pinch") {
        var ids = Object.keys(pts); if (ids.length < 2) return;
        var a = pts[ids[0]], b = pts[ids[1]];
        var f = (Math.hypot(a.x - b.x, a.y - b.y) || 1) / g.d0;
        var z = clamp(g.z0 * f, 0.05, 4), r = stage.getBoundingClientRect();
        var mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top, m0x = g.mx - r.left, m0y = g.my - r.top;
        S.view.z = z;
        S.view.x = mx - (m0x - g.x0) * (z / g.z0);
        S.view.y = my - (m0y - g.y0) * (z / g.z0);
        applyView();
        return;
      }
      if (Math.abs(e.clientX - g.sx) + Math.abs(e.clientY - g.sy) > 4) g.moved = true;
      if (g.type === "pan") {
        S.view.x = g.vx + (e.clientX - g.sx); S.view.y = g.vy + (e.clientY - g.sy);
        applyView();
      } else if (g.type === "token" && g.moved) {
        var m = current(), d = dims(g.t), p = toWorld(e.clientX, e.clientY);
        var nx = clamp(Math.round((p.x - g.ox) / CELL), 0, Math.max(0, m.cols - d.w));
        var ny = clamp(Math.round((p.y - g.oy) / CELL), 0, Math.max(0, m.rows - d.h));
        if (nx !== g.t.x || ny !== g.t.y) { g.t.x = nx; g.t.y = ny; placeEl(g.el, g.t); }
      }
    });

    function up(e) {
      if (!pts[e.pointerId]) return;
      delete pts[e.pointerId];
      if (!g) return;
      if (g.type === "pinch") { if (!Object.keys(pts).length) g = null; return; }
      if (g.type === "token") endToken(g, e.type === "pointercancel");
      else if (g.type === "pan") {
        stage.classList.remove("is-panning");
        if (!g.moved && !g.quiet) {
          if (g.tok) select(g.tok);
          else if (S.sel) select(null);
        }
      }
      g = null;
    }
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    window.addEventListener("resize", function () { if (current() && S.view.z) applyView(); });

    // The "Upload a layout" button on the empty board.
    emptyEl.addEventListener("click", function (e) { if (e.target.id === "gm-empty-new") openUpload(null); });
  }
  function endToken(gs, cancel) {
    gs.el.classList.remove("is-dragging");
    if (cancel) { gs.t.x = gs.x0; gs.t.y = gs.y0; placeEl(gs.el, gs.t); return; }
    if (gs.t.x !== gs.x0 || gs.t.y !== gs.y0) changed();
  }

  /* ------------------------------------------------------------ choosing a token */
  function select(id) {
    S.sel = id;
    tokensEl.querySelectorAll(".gm-token").forEach(function (el) { el.classList.toggle("is-selected", el.getAttribute("data-id") === id); });
    renderPanel();
  }

  var PAN_KEYS = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], a: [1, 0], d: [-1, 0], w: [0, 1], s: [0, -1] };
  function onKey(e) {
    if (!modal.hidden) return;
    var tag = (e.target && e.target.tagName) || "";
    if (/INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Without a chosen token, the arrow keys (and W A S D) move the map.
    var pk = PAN_KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (pk && current() && !(S.isST && S.sel && /^Arrow/.test(e.key))) {
      var step = e.shiftKey ? 400 : 120;
      e.preventDefault();
      S.view.x += pk[0] * step; S.view.y += pk[1] * step; applyView();
      return;
    }
    if (!S.isST || !S.sel) return;
    var m = current(), t = tokenById(m, S.sel); if (!t) return;
    var d = dims(t), moved = false;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeToken(t.id); return; }
    if (e.key === "Escape") { select(null); return; }
    if ((e.key === "r" || e.key === "R") && t.kind === "vehicle") { e.preventDefault(); rotate(t, e.shiftKey ? -90 : 90); return; }
    if (e.key === "ArrowLeft")  { t.x = clamp(t.x - 1, 0, m.cols - d.w); moved = true; }
    if (e.key === "ArrowRight") { t.x = clamp(t.x + 1, 0, m.cols - d.w); moved = true; }
    if (e.key === "ArrowUp")    { t.y = clamp(t.y - 1, 0, m.rows - d.h); moved = true; }
    if (e.key === "ArrowDown")  { t.y = clamp(t.y + 1, 0, m.rows - d.h); moved = true; }
    if (moved) { e.preventDefault(); renderTokens(); changed(); }
  }

  /* ------------------------------------------------------------ changing tokens */
  // Where a new token goes: the middle of what is on screen, or the
  // nearest free spot around it.
  function freeSpot(m, w, h) {
    var r = stage.getBoundingClientRect();
    var c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
    var cx = clamp(Math.round(c.x / CELL - w / 2), 0, Math.max(0, m.cols - w));
    var cy = clamp(Math.round(c.y / CELL - h / 2), 0, Math.max(0, m.rows - h));
    function free(x, y) {
      if (x < 0 || y < 0 || x + w > m.cols || y + h > m.rows) return false;
      return !m.tokens.some(function (t) { var d = dims(t); return x < t.x + d.w && t.x < x + w && y < t.y + d.h && t.y < y + h; });
    }
    for (var rad = 0; rad <= 12; rad++) {
      for (var dy = -rad; dy <= rad; dy++) for (var dx = -rad; dx <= rad; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
        if (free(cx + dx, cy + dy)) return { x: cx + dx, y: cy + dy };
      }
    }
    return { x: cx, y: cy };
  }
  function addToken(t) {
    var m = current(); if (!m) return;
    var d = dims(t);
    if (d.w > m.cols || d.h > m.rows) { toast("That is larger than this map."); return; }
    var at = freeSpot(m, d.w, d.h);
    t.id = uid("t"); t.x = at.x; t.y = at.y;
    m.tokens.push(t);
    S.sel = t.id;
    renderTokens(); renderPanel(); changed();
  }
  function removeToken(id) {
    var m = current(); if (!m) return;
    m.tokens = m.tokens.filter(function (t) { return t.id !== id; });
    if (S.sel === id) S.sel = null;
    renderTokens(); renderPanel(); changed();
  }
  function rotate(t, by) {
    var m = current();
    t.rot = (((t.rot || 0) + by) % 360 + 360) % 360;
    var d = dims(t);
    t.x = clamp(t.x, 0, Math.max(0, m.cols - d.w)); t.y = clamp(t.y, 0, Math.max(0, m.rows - d.h));
    renderTokens(); changed();
  }
  function fitInside(t) {
    var m = current(), d = dims(t);
    t.x = clamp(t.x, 0, Math.max(0, m.cols - d.w)); t.y = clamp(t.y, 0, Math.max(0, m.rows - d.h));
  }

  // Saving: every change is written a moment later; one write at a time.
  function changed() {
    status("Saving…");
    clearTimeout(S.saveT);
    var m = current();
    S.saveT = setTimeout(function () { save(m); }, 450);
  }
  async function save(m) {
    if (!m) return;
    if (S.saving) { S.again = m; return; }
    S.saving = true;
    var stamp = new Date().toISOString();
    try {
      var r = await withTimeout(S.db.from(TABLE).update({ tokens: m.tokens, updated_at: stamp }).eq("id", m.id), 12000);
      if (r.error) throw r.error;
      m.updated_at = stamp;
      status("Saved");
      setTimeout(function () { if (statusEl.textContent === "Saved") status(""); }, 1500);
    } catch (e) {
      console.error(e);
      status("Not saved: " + errText(e), true);
    }
    S.saving = false;
    if (S.again) { var next = S.again; S.again = null; save(next); }
  }
  function flush() {
    if (S.saveT) { clearTimeout(S.saveT); S.saveT = null; var m = current(); if (m) save(m); }
  }

  /* ------------------------------------------------------------ the panel */
  function sizeOptions(sel) {
    return SIZES.map(function (s) { return '<option value="' + s.key + '"' + (s.key === sel ? " selected" : "") + ">" + esc(sizeText(s)) + "</option>"; }).join("");
  }
  function sideOptions(sel, withParty) {
    return Object.keys(SIDES).filter(function (k) { return withParty || k !== "party"; }).map(function (k) {
      return '<option value="' + k + '"' + (k === sel ? " selected" : "") + ">" + esc(SIDES[k].label) + "</option>";
    }).join("");
  }
  function colourOptions(sel) {
    return Object.keys(COLOURS).map(function (k) { return '<option value="' + k + '"' + (k === sel ? " selected" : "") + ">" + k.charAt(0).toUpperCase() + k.slice(1) + "</option>"; }).join("");
  }
  var MOVE_HINT = '<p class="gm-note">Moving the map: drag it, or hold Space (or the right mouse button) and drag from anywhere, tokens included. Arrow keys or W A S D move it too; on a trackpad, swipe with two fingers. Zoom with the mouse wheel, a pinch, or the buttons; Fit brings the whole map back.</p>';
  var pending = { npcSize: "medium", npcSide: "neutral", genName: "", genCount: 1, genSize: "medium", genSide: "hostile", vehColour: "black", vehName: "", npcQuery: "" };

  function renderPanel() {
    if (!panel) return;
    var m = current();
    var h = '<h1 class="gm-title">Grid Map</h1><p class="gm-sub">' + esc((SYSTEM ? SYSTEM + " · " : "") + CHRONICLE_NAME) + "</p>";
    if (S.setupMissing) { panel.innerHTML = h + '<section class="gm-sec"><p>Waiting for the database to be set up.</p></section>'; return; }

    // The maps
    h += '<section class="gm-sec"><h2>Grid maps</h2>';
    if (S.maps.length) {
      h += '<select class="gm-select" id="gm-map-select" aria-label="Choose a grid map">' +
        S.maps.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === S.cur ? " selected" : "") + ">" + esc(x.name) + (S.isST && !x.revealed ? " (hidden)" : "") + "</option>"; }).join("") + "</select>";
    } else if (!S.isST) h += "<p>None shown yet.</p>";
    if (m) {
      h += '<p class="gm-meta">' + m.cols + " × " + m.rows + " squares · " + feet(m.cols) + " × " + feet(m.rows) + " ft" +
        (S.isST ? ' &nbsp;<span class="gm-tag' + (m.revealed ? " on" : "") + '">' + (m.revealed ? "The " + esc(PARTY) + " see it" : "Hidden from the " + esc(PARTY)) + "</span>" : "") + "</p>";
    }
    if (S.isST) {
      h += '<div class="gm-row"><button type="button" class="gm-btn primary" data-a="new">＋ New grid map</button>';
      if (m) h += '<button type="button" class="gm-btn" data-a="reveal">' + (m.revealed ? "Hide from the " : "Show to the ") + esc(PARTY) + "</button>";
      h += "</div>";
      if (m) h += '<div class="gm-row"><button type="button" class="gm-btn" data-a="rename">Rename</button><button type="button" class="gm-btn" data-a="replace">Replace picture</button><button type="button" class="gm-btn danger" data-a="delete">Delete</button></div>';
    }
    if (m) {
      h += '<label class="gm-field"><span>Grid lines</span><select id="gm-grid-style">' +
        [["dark", "Dark"], ["light", "Light"], ["off", "Hidden"]].map(function (o) { return '<option value="' + o[0] + '"' + (S.grid === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") +
        "</select></label>";
    }
    h += "</section>";

    if (m && S.isST) {
      var t = tokenById(m, S.sel);
      if (t) h += editorHtml(t);
      h += addHtml(m);
    }
    if (m) h += onMapHtml(m);
    if (!S.isST && m) h += '<section class="gm-sec"><p class="gm-note">This map follows the ' + esc(DM) + ": it updates by itself while the page is open.</p>" + MOVE_HINT + "</section>";
    if (S.isST && m) h += '<section class="gm-sec"><p class="gm-note">Drag a token to move it; it snaps to the squares. With a token chosen: arrow keys move it a square, R turns a vehicle, Delete takes it off. Changes save by themselves.</p>' + MOVE_HINT + '</section>';

    var keepScroll = panel.scrollTop;
    var focusId = document.activeElement && panel.contains(document.activeElement) ? document.activeElement.id : "";
    var caret = focusId && document.activeElement.selectionStart;
    panel.innerHTML = h;
    fillLists(m);
    panel.scrollTop = keepScroll;
    if (focusId && $(focusId)) { var f = $(focusId); f.focus(); try { if (caret != null && f.setSelectionRange) f.setSelectionRange(caret, caret); } catch (e) { /* */ } }
  }

  function editorHtml(t) {
    var h = '<section class="gm-sec"><h2>Chosen</h2><div class="gm-list"><div class="gm-item is-selected" id="gm-chosen-face"><span class="nm">' + esc(t.name || (t.kind === "vehicle" ? (VEHICLES[t.vehicle] || VEHICLES.medium).label : "Unnamed")) + "<small>" + esc(describe(t)) + "</small></span></div></div>";
    h += '<label class="gm-field"><span>Name on the map</span><input type="text" id="gm-ed-name" maxlength="60" value="' + esc(t.name || "") + '"></label>';
    if (t.kind === "vehicle") {
      h += '<div class="gm-two"><label class="gm-field"><span>Colour</span><select id="gm-ed-colour">' + colourOptions(t.colour) + "</select></label>" +
        '<div class="gm-field"><span>Turn</span><div class="gm-row" style="margin:0"><button type="button" class="gm-btn" data-a="rot-left" title="Turn left (Shift+R)">↺</button><button type="button" class="gm-btn" data-a="rot-right" title="Turn right (R)">↻</button></div></div></div>';
    } else {
      h += '<div class="gm-two"><label class="gm-field"><span>Size</span><select id="gm-ed-size">' + sizeOptions(t.size) + "</select></label>" +
        '<label class="gm-field"><span>Side</span><select id="gm-ed-side">' + sideOptions(t.side || (t.kind === "player" ? "party" : "neutral"), true) + "</select></label></div>";
    }
    h += '<div class="gm-row"><button type="button" class="gm-btn" data-a="centre">Show on the map</button><button type="button" class="gm-btn" data-a="dup">Duplicate</button><button type="button" class="gm-btn danger" data-a="remove">Take off the map</button></div></section>';
    return h;
  }

  function addHtml(m) {
    var tabs = [["party", "The " + PARTY], ["npcs", "NPCs"], ["others", "Unnamed"], ["vehicles", "Vehicles"]];
    var h = '<section class="gm-sec"><h2>Add to the map</h2><div class="gm-tabs" role="tablist">' +
      tabs.map(function (x) { return '<button type="button" role="tab" data-tab="' + x[0] + '" aria-selected="' + (S.tab === x[0]) + '">' + esc(x[1]) + "</button>"; }).join("") + "</div>";
    if (S.tab === "party") {
      if (!S.listsLoaded) h += "<p>Reading the " + esc(PARTY) + "…</p>";
      else if (!S.players.length) h += "<p>No characters in this chronicle yet.</p>";
      else h += '<p class="gm-hint">Click a character to put them on the map.</p><div class="gm-list" id="gm-list-party"></div>';
    } else if (S.tab === "npcs") {
      h += '<div class="gm-two"><label class="gm-field"><span>Size</span><select id="gm-npc-size">' + sizeOptions(pending.npcSize) + "</select></label>" +
        '<label class="gm-field"><span>Side</span><select id="gm-npc-side">' + sideOptions(pending.npcSide, false) + "</select></label></div>";
      if (!S.listsLoaded) h += "<p>Reading the NPCs…</p>";
      else if (S.npcError) h += '<p>Could not check which NPCs are hidden from the ' + esc(PARTY) + ', so none are offered just now. <button type="button" class="gm-btn" data-a="reload-lists">Try again</button></p>';
      else if (!S.npcs.length) h += "<p>No NPCs are shown to the " + esc(PARTY) + " yet.</p>";
      else h += '<label class="gm-field"><span>Find</span><input type="search" id="gm-npc-q" placeholder="Search the NPCs…" value="' + esc(pending.npcQuery) + '" autocomplete="off"></label><div class="gm-list" id="gm-list-npcs"></div>' +
        '<p class="gm-note">Only the NPCs shown to the ' + esc(PARTY) + ' are listed.</p>';
    } else if (S.tab === "others") {
      h += '<label class="gm-field"><span>Name</span><input type="text" id="gm-gen-name" maxlength="50" placeholder="e.g. Thug, Ghoul, Guard" value="' + esc(pending.genName) + '"></label>' +
        '<div class="gm-two"><label class="gm-field"><span>Size</span><select id="gm-gen-size">' + sizeOptions(pending.genSize) + "</select></label>" +
        '<label class="gm-field"><span>Side</span><select id="gm-gen-side">' + sideOptions(pending.genSide, false) + "</select></label></div>" +
        '<label class="gm-field"><span>How many</span><input type="number" id="gm-gen-count" min="1" max="20" value="' + pending.genCount + '"></label>' +
        '<p class="gm-note">More than one are numbered: Thug 1, Thug 2…</p>' +
        '<div class="gm-row"><button type="button" class="gm-btn primary" data-a="add-generic">Add to the map</button></div>';
    } else {
      h += '<div class="gm-vehs">' + ["small", "medium", "large"].map(function (k) {
        var v = VEHICLES[k];
        return '<button type="button" data-a="add-vehicle" data-v="' + k + '">' + vehicleSvg(k, pending.vehColour) + "<span>" + esc(v.label) + "<br><small>" + feet(v.w) + " × " + feet(v.h) + " ft</small></span></button>";
      }).join("") + "</div>" +
        '<div class="gm-two"><label class="gm-field"><span>Colour</span><select id="gm-veh-colour">' + colourOptions(pending.vehColour) + "</select></label>" +
        '<label class="gm-field"><span>Label (optional)</span><input type="text" id="gm-veh-name" maxlength="40" placeholder="e.g. Payne’s van" value="' + esc(pending.vehName) + '"></label></div>';
    }
    return h + "</section>";
  }

  function onMapHtml(m) {
    return '<section class="gm-sec"><h2>On this map (' + m.tokens.length + ")</h2>" +
      (m.tokens.length ? '<div class="gm-list" id="gm-list-on"></div>' : "<p>Nothing placed yet.</p>") + "</section>";
  }

  // The lists with pictures are built as elements, so no name or picture
  // address is ever read as markup.
  function itemButton(t, sub, attrs) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "gm-item";
    Object.keys(attrs).forEach(function (k) { b.setAttribute(k, attrs[k]); });
    b.appendChild(avatar(t));
    var nm = document.createElement("span"); nm.className = "nm"; nm.textContent = t.name || "";
    if (sub) { var s = document.createElement("small"); s.textContent = sub; nm.appendChild(s); }
    b.appendChild(nm);
    return b;
  }
  function fillLists(m) {
    var on = $("gm-list-on");
    if (on && m) m.tokens.forEach(function (t) {
      var b = itemButton(t, describe(t), { "data-a": "pick", "data-id": t.id });
      if (t.id === S.sel) b.classList.add("is-selected");
      on.appendChild(b);
    });
    var face = $("gm-chosen-face"), cur = m && tokenById(m, S.sel);
    if (face && cur) face.insertBefore(avatar(cur), face.firstChild);
    var party = $("gm-list-party");
    if (party) S.players.forEach(function (p, i) {
      var here = m && m.tokens.some(function (t) { return t.kind === "player" && t.name === p.name; });
      party.appendChild(itemButton({ kind: "player", name: p.name, pic: p.portrait }, here ? "On the map: click to find" : (p.role || ""), { "data-a": "add-player", "data-i": String(i) }));
    });
    fillNpcs();
  }
  function fillNpcs() {
    var npcs = $("gm-list-npcs");
    if (!npcs) return;
    npcs.textContent = "";
    var q = pending.npcQuery.trim().toLowerCase();
    S.npcs.forEach(function (n, i) {
      if (q && (n.name + " " + (n.role || "")).toLowerCase().indexOf(q) < 0) return;
      npcs.appendChild(itemButton({ kind: "npc", name: n.name, pic: n.portrait, side: pending.npcSide }, n.role || "", { "data-a": "add-npc", "data-i": String(i) }));
    });
  }

  function onPanelInput(e) {
    var id = e.target.id;
    if (id === "gm-npc-q") {
      pending.npcQuery = e.target.value;
      fillNpcs();
      return;
    }
    if (id === "gm-gen-name") pending.genName = e.target.value;
    if (id === "gm-veh-name") pending.vehName = e.target.value;
    if (id === "gm-gen-count") pending.genCount = clamp(parseInt(e.target.value, 10) || 1, 1, 20);
  }

  function onPanelChange(e) {
    var id = e.target.id, v = e.target.value, m = current(), t = tokenById(m, S.sel);
    if (id === "gm-map-select") { flush(); S.cur = v; S.sel = null; S.viewFor = null; try { localStorage.setItem("gm-map:" + CHRONICLE, v); } catch (x) { /* */ } renderAll(); return; }
    if (id === "gm-grid-style") { S.grid = v; try { localStorage.setItem("gm-grid-style", v); } catch (x) { /* */ } renderMap(); return; }
    if (id === "gm-npc-size") pending.npcSize = v;
    if (id === "gm-npc-side") { pending.npcSide = v; renderPanel(); }
    if (id === "gm-gen-size") pending.genSize = v;
    if (id === "gm-gen-side") pending.genSide = v;
    if (id === "gm-veh-colour") { pending.vehColour = v; renderPanel(); }
    if (!t) return;
    if (id === "gm-ed-name") { t.name = v.trim().slice(0, 60); renderTokens(); renderPanel(); changed(); }
    if (id === "gm-ed-size") { t.size = sizeOf(v).key; fitInside(t); renderTokens(); renderPanel(); changed(); }
    if (id === "gm-ed-side") { t.side = SIDES[v] ? v : "neutral"; renderTokens(); renderPanel(); changed(); }
    if (id === "gm-ed-colour") { t.colour = COLOURS[v] ? v : "black"; renderTokens(); renderPanel(); changed(); }
  }

  function onPanelClick(e) {
    var tab = e.target.closest("[data-tab]");
    if (tab) { S.tab = tab.getAttribute("data-tab"); renderPanel(); return; }
    var b = e.target.closest("[data-a]"); if (!b) return;
    var a = b.getAttribute("data-a"), m = current(), t = tokenById(m, S.sel);
    if (a === "new") return openUpload(null);
    if (a === "replace" && m) return openUpload(m);
    if (a === "rename" && m) return openRename(m);
    if (a === "delete" && m) return openDelete(m);
    if (a === "reveal" && m) return toggleReveal(m);
    if (a === "reload-lists") { S.listsLoaded = false; renderPanel(); loadLists(); return; }
    if (a === "pick") { var p = tokenById(m, b.getAttribute("data-id")); if (p) { select(p.id); centreOn(p); } return; }
    if (a === "add-player") {
      var pl = S.players[+b.getAttribute("data-i")]; if (!pl) return;
      var there = m.tokens.filter(function (x) { return x.kind === "player" && x.name === pl.name; })[0];
      if (there) { select(there.id); centreOn(there); return; }
      return addToken({ kind: "player", name: pl.name, pic: pl.portrait || "", size: "medium", side: "party" });
    }
    if (a === "add-npc") {
      var n = S.npcs[+b.getAttribute("data-i")]; if (!n) return;
      return addToken({ kind: "npc", name: n.name, pic: n.portrait || "", size: pending.npcSize, side: pending.npcSide });
    }
    if (a === "add-generic") {
      var base = pending.genName.trim().slice(0, 50) || "Unnamed";
      var count = clamp(pending.genCount, 1, 20);
      for (var i = 1; i <= count; i++) addToken({ kind: "generic", name: count > 1 ? base + " " + i : base, size: pending.genSize, side: pending.genSide });
      return;
    }
    if (a === "add-vehicle") {
      var k = b.getAttribute("data-v");
      return addToken({ kind: "vehicle", vehicle: VEHICLES[k] ? k : "medium", colour: pending.vehColour, name: pending.vehName.trim().slice(0, 40), rot: 0 });
    }
    if (!t) return;
    if (a === "remove") return removeToken(t.id);
    if (a === "centre") return centreOn(t);
    if (a === "rot-left") return rotate(t, -90);
    if (a === "rot-right") return rotate(t, 90);
    if (a === "dup") {
      var copy = JSON.parse(JSON.stringify(t)); delete copy.id;
      return addToken(copy);
    }
  }

  /* ------------------------------------------------------------ maps: add, replace, rename, show, delete */
  function dialog(html) {
    modal.innerHTML = '<div class="gm-dialog" role="dialog" aria-modal="true">' + html + "</div>";
    modal.hidden = false;
    var first = modal.querySelector("input,select,button");
    if (first) first.focus();
    modal.onclick = function (e) { if (e.target === modal || e.target.closest("[data-close]")) closeDialog(); };
  }
  function closeDialog() { modal.hidden = true; modal.innerHTML = ""; }
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !modal.hidden) closeDialog(); });

  function readImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () { res({ img: im, url: url }); };
      im.onerror = function () { URL.revokeObjectURL(url); rej(new Error("That file is not a picture this browser can open.")); };
      im.src = url;
    });
  }
  // The layout as a JPEG exactly `cols` squares wide (100 px each);
  // the last row of squares is filled out if the picture stops short.
  function toJpeg(im, cols) {
    var w = cols * CELL, s = w / im.naturalWidth;
    var h = Math.max(1, Math.round(im.naturalHeight * s));
    var rows = Math.max(1, Math.ceil(h / CELL - 0.02));
    if (rows > MAX_SQUARES) return Promise.reject(new Error("That would be " + rows + " squares down; the most is " + MAX_SQUARES + ". Use fewer squares across."));
    var c = document.createElement("canvas");
    c.width = w; c.height = rows * CELL;
    var x = c.getContext("2d");
    x.fillStyle = "#1b1b1b"; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = "high";
    x.drawImage(im, 0, 0, w, Math.min(h, rows * CELL));
    var qs = [0.88, 0.8, 0.7, 0.6, 0.5];
    return new Promise(function (res, rej) {
      (function attempt(i) {
        c.toBlob(function (blob) {
          if (!blob) return rej(new Error("The picture could not be prepared."));
          if (blob.size > MAX_BYTES && i + 1 < qs.length) return attempt(i + 1);
          if (blob.size > MAX_BYTES) return rej(new Error("The picture is too large even when compressed. Use fewer squares across."));
          res({ blob: blob, cols: cols, rows: rows });
        }, "image/jpeg", qs[i]);
      })(0);
    });
  }

  function openUpload(replacing) {
    var picked = null;
    dialog('<h3>' + (replacing ? "Replace the picture" : "New grid map") + "</h3>" +
      (replacing ? "<p>The tokens stay where they are; any that would fall off the new picture are moved inside it.</p>"
                 : "<p>Upload the layout of a place: a floor plan, a street, a clearing. The grid is drawn over it at 100 pixels per square, each square " + FEET + " ft.</p>") +
      (replacing ? "" : '<label class="gm-field"><span>Name</span><input type="text" id="gm-up-name" maxlength="120" placeholder="e.g. The warehouse, ground floor"></label>') +
      '<label class="gm-field"><span>The picture (JPEG, PNG or WebP)</span><input type="file" id="gm-up-file" accept="image/jpeg,image/png,image/webp"></label>' +
      '<label class="gm-field"><span>Squares across</span><input type="number" id="gm-up-cols" min="1" max="' + MAX_SQUARES + '" disabled></label>' +
      '<p id="gm-up-info" class="gm-hint">Choose a picture to see how many squares it makes.</p>' +
      (replacing ? "" : '<label class="gm-check"><input type="checkbox" id="gm-up-show"> Show it to the ' + esc(PARTY) + " now</label>") +
      '<div class="gm-row"><button type="button" class="gm-btn" data-close>Cancel</button><button type="button" class="gm-btn primary" id="gm-up-go" disabled>' + (replacing ? "Replace" : "Upload") + "</button></div>");
    var fileIn = $("gm-up-file"), colsIn = $("gm-up-cols"), info = $("gm-up-info"), go = $("gm-up-go");
    function describeSize() {
      if (!picked) return;
      var cols = clamp(parseInt(colsIn.value, 10) || 1, 1, MAX_SQUARES);
      var h = picked.img.naturalHeight * (cols * CELL / picked.img.naturalWidth);
      var rows = Math.max(1, Math.ceil(h / CELL - 0.02));
      info.textContent = "The picture is " + picked.img.naturalWidth + " × " + picked.img.naturalHeight + " px. At " + cols + " squares across it makes " +
        cols + " × " + rows + " squares (" + feet(cols) + " × " + feet(rows) + " ft)" +
        (picked.img.naturalWidth === cols * CELL ? ", at the picture's own scale." : ", resized to 100 pixels per square.") +
        (rows > MAX_SQUARES ? " That is too many squares down; use fewer across." : "");
      go.disabled = rows > MAX_SQUARES;
    }
    fileIn.addEventListener("change", async function () {
      go.disabled = true; colsIn.disabled = true;
      if (picked) { URL.revokeObjectURL(picked.url); picked = null; }
      var f = fileIn.files && fileIn.files[0]; if (!f) return;
      try { picked = await readImage(f); }
      catch (e) { info.textContent = errText(e); return; }
      colsIn.value = clamp(Math.round(picked.img.naturalWidth / CELL), 1, MAX_SQUARES);
      colsIn.disabled = false;
      var nameIn = $("gm-up-name");
      if (nameIn && !nameIn.value.trim()) nameIn.value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 120);
      describeSize();
    });
    colsIn.addEventListener("input", describeSize);
    go.addEventListener("click", async function () {
      if (!picked) return;
      var nameIn = $("gm-up-name");
      var name = nameIn ? nameIn.value.trim().slice(0, 120) : "";
      if (nameIn && !name) { info.textContent = "Give the map a name."; nameIn.focus(); return; }
      go.disabled = true; go.textContent = "Working…";
      try {
        var out = await toJpeg(picked.img, clamp(parseInt(colsIn.value, 10) || 1, 1, MAX_SQUARES));
        var id = replacing ? replacing.id : uid("grid");
        var path = CHRONICLE + "/" + id + "-" + Date.now().toString(36) + ".jpg";
        var up = await withTimeout(S.db.storage.from(BUCKET).upload(path, out.blob, { contentType: "image/jpeg", upsert: false }), 120000);
        if (up.error) throw up.error;
        if (replacing) {
          var old = replacing.image_path;
          var row = { image_path: path, cols: out.cols, rows: out.rows, updated_at: new Date().toISOString() };
          replacing.cols = out.cols; replacing.rows = out.rows;
          replacing.tokens.forEach(function (t) {
            var d = dims(t);
            if (d.w > out.cols || d.h > out.rows) return;
            t.x = clamp(t.x, 0, out.cols - d.w); t.y = clamp(t.y, 0, out.rows - d.h);
          });
          row.tokens = replacing.tokens;
          var u = await S.db.from(TABLE).update(row).eq("id", replacing.id);
          if (u.error) { await S.db.storage.from(BUCKET).remove([path]); throw u.error; }
          replacing.image_path = path; replacing.updated_at = row.updated_at;
          try { await S.db.storage.from(BUCKET).remove([old]); } catch (x) { console.warn(x); }
          S.viewFor = null;
          toast("Picture replaced");
        } else {
          var ins = await S.db.from(TABLE).insert({ id: id, chronicle: CHRONICLE, name: name, image_path: path, cols: out.cols, rows: out.rows, tokens: [], revealed: !!($("gm-up-show") && $("gm-up-show").checked) }).select().single();
          if (ins.error) { await S.db.storage.from(BUCKET).remove([path]); throw ins.error; }
          S.maps.push(normalise(ins.data));
          S.cur = id; S.sel = null; S.viewFor = null;
          try { localStorage.setItem("gm-map:" + CHRONICLE, id); } catch (x) { /* */ }
          toast("Grid map added");
        }
        URL.revokeObjectURL(picked.url);
        closeDialog();
        renderAll();
      } catch (e) {
        console.error(e);
        info.textContent = "Not saved: " + errText(e);
        go.disabled = false; go.textContent = replacing ? "Replace" : "Upload";
      }
    });
  }

  function openRename(m) {
    dialog('<h3>Rename</h3><label class="gm-field"><span>Name</span><input type="text" id="gm-rn" maxlength="120" value="' + esc(m.name) + '"></label>' +
      '<p id="gm-rn-msg" class="gm-hint"></p><div class="gm-row"><button type="button" class="gm-btn" data-close>Cancel</button><button type="button" class="gm-btn primary" id="gm-rn-go">Save</button></div>');
    $("gm-rn-go").addEventListener("click", async function () {
      var v = $("gm-rn").value.trim().slice(0, 120);
      if (!v) { $("gm-rn-msg").textContent = "Give the map a name."; return; }
      var r = await S.db.from(TABLE).update({ name: v, updated_at: new Date().toISOString() }).eq("id", m.id);
      if (r.error) { $("gm-rn-msg").textContent = "Not saved: " + errText(r.error); return; }
      m.name = v; closeDialog(); renderPanel();
    });
  }

  async function toggleReveal(m) {
    var to = !m.revealed;
    var r = await S.db.from(TABLE).update({ revealed: to, updated_at: new Date().toISOString() }).eq("id", m.id);
    if (r.error) { toast("Not changed: " + errText(r.error)); return; }
    m.revealed = to;
    toast(to ? "The " + PARTY + " can see this map" : "Hidden from the " + PARTY);
    renderPanel();
  }

  function openDelete(m) {
    dialog("<h3>Delete this grid map?</h3><p>“" + esc(m.name) + "” and every token on it will be deleted for good. This cannot be undone.</p>" +
      '<p id="gm-del-msg" class="gm-hint"></p><div class="gm-row"><button type="button" class="gm-btn" data-close>Cancel</button><button type="button" class="gm-btn primary" id="gm-del-go">Delete</button></div>');
    $("gm-del-go").addEventListener("click", async function () {
      clearTimeout(S.saveT); S.saveT = null;
      var r = await S.db.from(TABLE).delete().eq("id", m.id);
      if (r.error) { $("gm-del-msg").textContent = "Not deleted: " + errText(r.error); return; }
      try { await S.db.storage.from(BUCKET).remove([m.image_path]); } catch (x) { console.warn(x); }
      S.maps = S.maps.filter(function (x) { return x.id !== m.id; });
      S.cur = S.maps.length ? S.maps[S.maps.length - 1].id : null; S.sel = null; S.viewFor = null;
      closeDialog(); toast("Grid map deleted"); renderAll();
    });
  }

  window.addEventListener("beforeunload", function (e) {
    if (S.saveT || S.saving) { flush(); e.preventDefault(); e.returnValue = ""; }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
