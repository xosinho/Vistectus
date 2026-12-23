/* =====================================================================
   VISTECTUS — content kept in the database (the World Builder)
   ---------------------------------------------------------------------
   Worlds, factions and a chronicle's NPCs, adventurers' cards, handouts,
   maps and reference links can live in Supabase as well as in the
   site's files (builders/sql/world-builder.sql). This file reads them
   back in the same shape as the data files, so the existing pages can
   show both:

     ChronicleContent.merge("npc", window.VAMPIRE_NPCS, "crown-of-ice-and-bone")
       .then(function (list) { ...render list... });

   kinds: "player", "npc", "document", "map", "resource".
   Pictures and files are stored in the public bucket "world-media" as
   paths ("<world>/<chronicle>/npcs/....jpg"); these helpers turn them
   into links. Load after supabase-js and builders/config.js (and after
   gate.js on members-only pages, whose client it reuses).

   Members-only files (the private bucket "chronicle-files")
   ---------------------------------------------------------
   A chronicle's people, players, handouts, maps and their pictures are
   not on the public site. They sit in the private bucket
   "chronicle-files", one folder per chronicle:

     <chronicle>/data/npcs.json        (and players, documents, maps,
                                        resources: {global, kind, items})
     <chronicle>/assets/img/...        portraits
     <chronicle>/assets/resources/...  handouts and maps
     <chronicle>/workshop/...          files added in the Builder workshop

   Only the chronicle's members can read them (admin/sql/
   chronicle-files.sql). gate.js calls loadMemberData() once it has let
   a member in; the entries keep their paths as written ("assets/img/
   npcs/X.jpg"), so hidden-item lists and saved boards keep working, and
   anything that shows a file asks fileUrl(path) for a short-lived link
   (an hour). Handouts written as web pages open through /handout.html,
   since the file store hands HTML back as plain text.

   Never fails loudly: if the database cannot be reached, the page shows
   what is in its files.
   ===================================================================== */
(function () {
  "use strict";

  var cfg = window.BUILDERS_CONFIG || {};
  var BUCKET = "world-media";
  var PRIVATE = "chronicle-files";
  var PREFIX = PRIVATE + "/";          // how a workshop file in the private bucket is stored
  var LINK_LIFE = 3600;                // seconds a short-lived link works
  var anon = null;
  var current = "";                    // the chronicle whose files are loaded
  var signed = {};                     // "<chronicle>/<path>" -> short-lived link
  var memberLists = {};                // kind -> the entries read from the bucket

  function client() {
    if (window.Gate && window.Gate.db) return window.Gate.db;
    if (!anon && cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase) anon = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    return anon;
  }

  // A stored path -> its public link. Full links pass through; a file in
  // the private bucket gets its short-lived link (see fileUrl below).
  function mediaUrl(path) {
    if (!path) return "";
    if (/^https?:\/\//i.test(path) || String(path).indexOf(PREFIX) === 0) return fileUrl(path);
    return String(cfg.supabaseUrl || "").replace(/\/+$/, "") + "/storage/v1/object/public/" + BUCKET + "/" +
      String(path).split("/").map(encodeURIComponent).join("/");
  }

  /* ---------------------------------------------- members-only files */

  // Older entries hold a full link to a file that used to be public
  // ("https://vistectus.com/htr/brooklyn/dead-hand/assets/..."). The
  // folder tells which chronicle it belongs to.
  var OLD_LINK = /^https?:\/\/(?:www\.)?vistectus\.com\/((?:htr|vtda|dnd)\/[^\/]+\/[^\/]+)\/(assets\/(?:img|resources)\/[^?#]+)/i;
  var OLD_FOLDERS = {
    "htr/brooklyn/dead-hand": "dead-hand",
    "vtda/hungary-1242/crown-of-ice-and-bone": "crown-of-ice-and-bone",
    "dnd/shrouded/the-wheel-of-time": "shrouded-campaign-one",
    "dnd/the-last-garden/last-garden": "the-last-garden-campaign-one"
  };

  // Any way a members-only file may be written -> its place in the
  // private bucket ("<chronicle>/assets/..."), or "" if it is not one.
  //   "assets/img/npcs/X.jpg", "../assets/img/npcs/X%20Y.jpg"  (data files, saved boards)
  //   "chronicle-files/<chronicle>/workshop/..."                (workshop uploads)
  //   an earlier short-lived link to the same file
  //   an old public link to it (OLD_LINK above)
  function memberKey(p) {
    p = String(p == null ? "" : p).trim();
    if (!p) return "";
    var m = /\/storage\/v1\/object\/sign\/chronicle-files\/([^?#]+)/i.exec(p);
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return ""; } }
    m = OLD_LINK.exec(p);
    if (m && OLD_FOLDERS[m[1].toLowerCase()]) {
      try { m[2] = decodeURIComponent(m[2]); } catch (e) { return ""; }
      return (m[2].indexOf("..") >= 0 || m[2].indexOf("\\") >= 0) ? "" : OLD_FOLDERS[m[1].toLowerCase()] + "/" + m[2];
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return "";
    while (/^\.{1,2}\//.test(p)) p = p.replace(/^\.{1,2}\//, "");
    try { p = decodeURI(p); } catch (e) { /* keep as written */ }
    if (p.indexOf("..") >= 0 || p.indexOf("\\") >= 0) return "";
    if (p.indexOf(PREFIX) === 0) return p.slice(PREFIX.length);
    if (current && /^assets\/(img|resources)\//.test(p)) return current + "/" + p;
    return "";
  }
  function isPage(key) { return /\.html?$/i.test(key); }
  function handoutUrl(key) {
    var i = key.indexOf("/");
    return new URL("/handout.html?c=" + encodeURIComponent(key.slice(0, i)) + "&f=" + encodeURIComponent(key.slice(i + 1)),
      window.location.href).href;
  }
  // A path from a data file or the workshop -> a link the page can use.
  // Files that are not members-only come back as they were.
  function fileUrl(p) {
    var key = memberKey(p);
    if (!key) return p;
    if (isPage(key)) return handoutUrl(key);
    return signed[key] || p;
  }
  // Ask for short-lived links to these bucket paths, a hundred at a time.
  async function signKeys(db, keys) {
    var want = keys.filter(function (k, i) { return k && !isPage(k) && !signed[k] && keys.indexOf(k) === i; });
    for (var i = 0; i < want.length; i += 100) {
      var r = await db.storage.from(PRIVATE).createSignedUrls(want.slice(i, i + 100), LINK_LIFE);
      if (r.error) throw r.error;
      (r.data || []).forEach(function (x) { if (x && x.signedUrl && !x.error) signed[x.path] = x.signedUrl; });
    }
  }
  var FILE_FIELDS = ["portrait", "file", "pdf", "image", "sheetPdf", "href"];
  function keysIn(list) {
    var keys = [];
    (list || []).forEach(function (e) {
      FILE_FIELDS.forEach(function (f) { var k = e && memberKey(e[f]); if (k) keys.push(k); });
    });
    return keys;
  }
  // Read a chronicle's lists from the private bucket (members only) and
  // get links for every picture and file they name. Each list also goes
  // into its usual global (window.HUNTER_NPCS...), for the pages that
  // read those directly.
  async function loadMemberData(db, chronicle, names) {
    current = chronicle;
    var all = [];
    await Promise.all(names.map(async function (name) {
      var r = await db.storage.from(PRIVATE).download(chronicle + "/data/" + name + ".json");
      if (r.error) { console.warn("Members' file " + name + ".json could not be read:", r.error.message || r.error); return; }
      var d = JSON.parse(await r.data.text());
      var list = Array.isArray(d.items) ? d.items : [];
      if (d.kind) memberLists[d.kind] = list;
      if (d.global && /^[A-Z_]+$/.test(d.global)) window[d.global] = list;
      all = all.concat(list);
    }));
    await signKeys(db, keysIn(all));
  }
  // One members-only file, for /handout.html: its text, or a link to it.
  async function memberText(db, key) {
    var r = await db.storage.from(PRIVATE).download(key);
    if (r.error) throw r.error;
    return r.data.text();
  }

  // A database row -> the shape of an entry in the matching data file.
  // Workshop files in the private bucket keep their stored path (shown
  // through fileUrl); files in the public bucket become their link.
  function link(p) { return (p && (String(p).indexOf(PREFIX) === 0 || /^https?:\/\//i.test(p))) ? p : mediaUrl(p); }
  function shape(kind, row) {
    var d = {};
    Object.keys(row.data || {}).forEach(function (k) { d[k] = row.data[k]; });
    d._id = row.id; d._db = true;
    if ((kind === "npc" || kind === "player") && d.portrait) d.portrait = link(d.portrait);
    if (kind === "document") { if (d.file) d.file = link(d.file); if (d.pdf) d.pdf = link(d.pdf); }
    if (kind === "map" && d.image) d.image = link(d.image);
    if (kind === "resource" && d.href && !/^https?:\/\//i.test(d.href)) d.href = link(d.href);
    return d;
  }

  async function items(db, chronicle, kind) {
    var r = await db.from("chronicle_items").select("id,kind,data,sort,created_at")
      .eq("chronicle", chronicle).eq("kind", kind).order("sort", { ascending: true }).order("created_at", { ascending: true });
    if (r.error) throw r.error;
    var list = (r.data || []).map(function (x) { return shape(kind, x); });
    try { await signKeys(db, keysIn(list)); } catch (e) { console.warn("Links to the workshop's files are unavailable.", e); }
    return list;
  }

  // What the page's data file has, followed by what was added on the site.
  async function merge(kind, list, chronicle) {
    list = Array.isArray(list) ? list.slice() : [];
    try {
      if (window.Gate && window.Gate.ready) await window.Gate.ready;
      // The page's own list now comes from the private bucket.
      if (!list.length && memberLists[kind]) list = memberLists[kind].slice();
      var db = client();
      if (!db || !chronicle) return list;
      return list.concat(await items(db, chronicle, kind));
    } catch (e) {
      console.warn("Content from the site's database is unavailable; showing the files only.", e);
      return list;
    }
  }

  function shapeFaction(f) {
    return { _id: f.id, _db: true, name: f.name, chip: f.chip, epithet: f.epithet, goals: f.goals || [],
             figures: f.figures || [], prose: f.prose, image: mediaUrl(f.image), sort: f.sort };
  }
  async function factions(world) {
    try {
      var db = client();
      if (!db) return [];
      var r = await db.from("world_factions").select("*").eq("world", world).order("sort", { ascending: true }).order("created_at", { ascending: true });
      if (r.error) throw r.error;
      return (r.data || []).map(shapeFaction);
    } catch (e) { console.warn("Factions from the database are unavailable.", e); return []; }
  }

  async function world(id) {
    var db = client();
    if (!db) return null;
    var r = await db.from("worlds").select("*").eq("id", id).maybeSingle();
    if (r.error) throw r.error;
    return r.data;
  }
  async function chronicles(worldId) {
    var db = client();
    if (!db) return [];
    var r = await db.from("chronicles").select("id,name,game,world,path,status,tagline,premise,card_image").eq("world", worldId).order("name", { ascending: true });
    if (r.error) throw r.error;
    return r.data || [];
  }

  /* Upload a picture or file; returns its stored path.
     where: [world] or [world, chronicle]; folder: "npcs", "maps"... */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function safeName(s) {
    return String(s || "file").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "file";
  }
  // A chronicle's files ([world, chronicle]) go into the private bucket,
  // under "<chronicle>/workshop/", and are stored as "chronicle-files/...";
  // a world's own art ([world]) stays in the public one.
  async function upload(where, folder, blob, name) {
    var db = client();
    if (!db) throw new Error("Not connected.");
    var type = blob.type || "application/octet-stream";
    var ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf",
                 "text/plain": "txt", "text/markdown": "md" })[type];
    if (!ext) throw new Error("That kind of file cannot be uploaded (pictures, PDF, plain text or Markdown only).");
    var base = safeName(String(name || "").replace(/\.[a-z0-9]+$/i, ""));
    var file = folder + "/" + uid() + "-" + base + "." + ext;
    var r;
    if (where[1]) {
      var key = where[1] + "/workshop/" + file;
      r = await db.storage.from(PRIVATE).upload(key, blob, { contentType: type, upsert: false });
      if (r.error) throw r.error;
      try { await signKeys(db, [key]); } catch (e) { console.warn(e); }
      return PREFIX + key;
    }
    var path = where.filter(Boolean).join("/") + "/" + file;
    r = await db.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false });
    if (r.error) throw r.error;
    return path;
  }
  async function remove(path) {
    var db = client();
    if (!db || !path || /^https?:/i.test(path)) return;
    try {
      if (String(path).indexOf(PREFIX) === 0) await db.storage.from(PRIVATE).remove([String(path).slice(PREFIX.length)]);
      else await db.storage.from(BUCKET).remove([path]);
    } catch (e) { console.warn(e); }
  }

  window.ChronicleContent = {
    BUCKET: BUCKET, client: client, mediaUrl: mediaUrl, items: items, merge: merge,
    factions: factions, world: world, chronicles: chronicles, upload: upload, remove: remove,
    fileUrl: fileUrl, memberKey: memberKey, loadMemberData: loadMemberData, memberText: memberText
  };
})();
