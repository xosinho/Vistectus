/* =====================================================================
   HUNTER CHRONICLES — the chronicle wiki (wiki.html)
   ---------------------------------------------------------------------
   Draws the wiki from window.HUNTER_WIKI: a list of pages built by
   tools/build-wiki.py from the Markdown files in private/<chronicle>/wiki/.

     HunterWiki.render("wiki");

   Where the list comes from:
   - Members only (the default): gate.js is given data-files="wiki" and
     reads <chronicle>/data/wiki.json from the private bucket once a
     member is let in. Portraits and pictures get short-lived links
     there; this script asks for the map links itself.
   - Public: build with  python tools/build-wiki.py --public  and load
     assets/data/wiki.js on the page instead (see the note in wiki.html).
     If HUNTER_WIKI is already there when the page loads, the wiki is
     drawn at once without waiting for a sign-in.

   Addresses: wiki.html#gary-hollis opens a page, wiki.html#c=People a
   category, wiki.html on its own the front page. Links inside a page
   are plain #slug links, so the back button works as expected.
   ===================================================================== */
(function () {
  "use strict";

  var CATEGORIES = ["The cell", "Sessions", "People", "Places", "Groups", "Objects", "Lore"];
  var BLURB = {
    "The cell": "The seven hunters, as the others know them.",
    "Sessions": "What happened, night by night.",
    "People": "Everyone the cell has crossed paths with.",
    "Places": "Where it happened, and where it might again.",
    "Groups": "Families, orders, agencies and gangs.",
    "Objects": "Relics, papers and evidence.",
    "Lore": "What the cell has pieced together."
  };

  var pages = [], bySlug = {}, root, side, pane, list, search, maps = {};

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function norm(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  // A path from the data -> a link the page can use (short-lived for members' files).
  function fileUrl(p) {
    if (!p) return "";
    if (maps[p]) return maps[p];
    var C = window.ChronicleContent;
    var u = (C && C.fileUrl) ? C.fileUrl(p) : p;
    return /^https?:/i.test(u) ? u : encodeURI(u);
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function byCategory(cat) {
    return pages.filter(function (p) { return p.category === cat; });
  }

  /* ----------------------------------------------------------- sidebar */
  function drawSide() {
    side.innerHTML = "";
    var label = el("label", "wiki-search-label", "Search the wiki");
    label.setAttribute("for", "wiki-q");
    search = el("input", "wiki-search");
    search.type = "search"; search.id = "wiki-q"; search.autocomplete = "off";
    search.placeholder = "A name, a place, a word…";
    side.appendChild(label); side.appendChild(search);

    var nav = el("nav", "wiki-cats");
    nav.setAttribute("aria-label", "Wiki sections");
    var home = el("a", "wiki-cat", "Front page");
    home.href = "#"; home.dataset.cat = "";
    nav.appendChild(home);
    CATEGORIES.forEach(function (c) {
      var n = byCategory(c).length;
      if (!n) return;
      var a = el("a", "wiki-cat");
      a.href = "#c=" + encodeURIComponent(c); a.dataset.cat = c;
      a.appendChild(document.createTextNode(c + " "));
      a.appendChild(el("span", "wiki-count", String(n)));
      nav.appendChild(a);
    });
    side.appendChild(nav);
    list = el("ol", "wiki-results");
    list.setAttribute("aria-live", "polite");
    side.appendChild(list);

    search.addEventListener("input", function () { drawResults(search.value); });
    search.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var first = list.querySelector("a");
        if (first) { e.preventDefault(); location.hash = first.getAttribute("href"); search.value = ""; drawResults(""); }
      }
    });
  }

  function drawResults(q) {
    list.innerHTML = "";
    q = norm(q).trim();
    if (!q) return;
    var words = q.split(/\s+/);
    var hits = pages.map(function (p) {
      var title = norm(p.title), names = norm([p.title].concat(p.aliases || []).join(" ")), body = norm(p.text);
      var score = 0;
      for (var i = 0; i < words.length; i++) {
        var w = words[i];
        if (names.indexOf(w) >= 0) score += title.indexOf(w) === 0 ? 6 : 4;
        else if (body.indexOf(w) >= 0) score += 1;
        else return null;
      }
      return { p: p, score: score };
    }).filter(Boolean).sort(function (a, b) { return b.score - a.score || a.p.title.localeCompare(b.p.title); });
    if (!hits.length) { list.appendChild(el("li", "wiki-none", "Nothing in the notes for that.")); return; }
    hits.slice(0, 25).forEach(function (h) {
      var li = el("li"), a = el("a", "", h.p.title);
      a.href = "#" + h.p.slug;
      li.appendChild(a);
      li.appendChild(el("span", "wiki-result-cat", h.p.category));
      list.appendChild(li);
    });
  }

  function markCurrent(cat) {
    side.querySelectorAll(".wiki-cat").forEach(function (a) {
      if (a.dataset.cat === cat) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
  }

  /* -------------------------------------------------------- page lists */
  function entryList(items) {
    var ul = el("ul", "wiki-list");
    items.forEach(function (p) {
      var li = el("li");
      var a = el("a", "wiki-list-link");
      a.href = "#" + p.slug;
      if (p.portrait) {
        var img = el("img", "wiki-thumb");
        img.alt = ""; img.loading = "lazy"; img.src = fileUrl(p.portrait);
        a.appendChild(img);
      }
      var t = el("span", "wiki-list-text");
      t.appendChild(el("span", "wiki-list-title", p.title));
      var meta = [p.date || p.group, p.status].filter(Boolean).join(" · ");
      if (meta) t.appendChild(el("span", "wiki-list-meta", meta));
      if (p.lead) t.appendChild(el("span", "wiki-list-lead", p.lead));
      a.appendChild(t);
      li.appendChild(a);
      ul.appendChild(li);
    });
    return ul;
  }

  function drawHome() {
    pane.innerHTML = "";
    var head = el("header", "wiki-head");
    head.appendChild(el("p", "kicker", "The cell's notes"));
    head.appendChild(el("h2", "wiki-title", "What we know"));
    head.appendChild(el("p", "wiki-intro",
      "Everything the cell has learned, as of the end of Act II. Pick a section, search for a name, " +
      "or follow the links inside each page. If it is not in here, nobody has found it out yet."));
    pane.appendChild(head);
    var grid = el("div", "wiki-sections");
    CATEGORIES.forEach(function (c) {
      var items = byCategory(c);
      if (!items.length) return;
      var box = el("section", "wiki-section");
      var h = el("h3"), a = el("a", "", c);
      a.href = "#c=" + encodeURIComponent(c);
      h.appendChild(a); h.appendChild(el("span", "wiki-count", String(items.length)));
      box.appendChild(h);
      box.appendChild(el("p", "wiki-section-blurb", BLURB[c] || ""));
      var ul = el("ul", "wiki-section-list");
      items.forEach(function (p) {
        var li = el("li"), l = el("a", "", p.title);
        l.href = "#" + p.slug; li.appendChild(l); ul.appendChild(li);
      });
      box.appendChild(ul);
      grid.appendChild(box);
    });
    pane.appendChild(grid);
    markCurrent("");
    document.title = "Wiki · The Dead Hand · VisTectus";
  }

  function drawCategory(cat) {
    var items = byCategory(cat);
    if (!items.length) return drawHome();
    pane.innerHTML = "";
    var head = el("header", "wiki-head");
    head.appendChild(el("p", "kicker", "Wiki"));
    head.appendChild(el("h2", "wiki-title", cat));
    if (BLURB[cat]) head.appendChild(el("p", "wiki-intro", BLURB[cat]));
    pane.appendChild(head);
    // People and places fall into groups; sessions stay in order.
    if (cat === "Sessions" || cat === "The cell") {
      pane.appendChild(entryList(items));
    } else {
      var groups = {}, order = [];
      items.forEach(function (p) {
        var g = p.group || "Other";
        if (!groups[g]) { groups[g] = []; order.push(g); }
        groups[g].push(p);
      });
      order.sort(function (a, b) { return a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b); });
      order.forEach(function (g) {
        if (order.length > 1) pane.appendChild(el("h3", "wiki-group", g));
        pane.appendChild(entryList(groups[g]));
      });
    }
    markCurrent(cat);
    document.title = cat + " · Wiki · The Dead Hand · VisTectus";
  }

  /* ---------------------------------------------------------- one page */
  function drawPage(p) {
    pane.innerHTML = "";
    var art = el("article", "wiki-article");

    var crumbs = el("p", "wiki-crumbs");
    var c1 = el("a", "", "Wiki"); c1.href = "#";
    var c2 = el("a", "", p.category); c2.href = "#c=" + encodeURIComponent(p.category);
    crumbs.appendChild(c1); crumbs.appendChild(document.createTextNode(" / ")); crumbs.appendChild(c2);
    art.appendChild(crumbs);

    var head = el("header", "wiki-article-head");
    var text = el("div", "wiki-article-headtext");
    text.appendChild(el("h2", "wiki-title", p.title));
    var facts = el("dl", "wiki-facts");
    [["Date", p.date], ["Group", p.group], ["Status", p.status], ["Known as", (p.aliases || []).join(", ")], ["As of", p.asOf]]
      .forEach(function (f) {
        if (!f[1]) return;
        facts.appendChild(el("dt", "", f[0]));
        facts.appendChild(el("dd", "", f[1]));
      });
    if (facts.childNodes.length) text.appendChild(facts);
    head.appendChild(text);
    if (p.portrait) head.insertBefore(zoomable(p.portrait, p.title, "wiki-portrait"), text);
    art.appendChild(head);

    var body = el("div", "prose wiki-body");
    body.innerHTML = p.html;          // built and escaped by tools/build-wiki.py
    art.appendChild(body);

    if (p.image) {
      var fig = el("figure", "wiki-figure");
      fig.appendChild(zoomable(p.image, p.title, "wiki-image"));
      art.appendChild(fig);
    }
    if (p.maps && p.maps.length) {
      art.appendChild(el("h3", "wiki-subhead", p.maps.length > 1 ? "Maps and plans" : "Map"));
      var gal = el("div", "wiki-maps");
      p.maps.forEach(function (m) {
        var name = decodeURIComponent(m.split("/").pop()).replace(/\.[a-z0-9]+$/i, "");
        var fig = el("figure", "wiki-map");
        fig.appendChild(zoomable(m, name, "wiki-map-img"));
        fig.appendChild(el("figcaption", "", name));
        gal.appendChild(fig);
      });
      art.appendChild(gal);
    }

    var see = (p.seeAlso || []).map(function (s) { return bySlug[s]; }).filter(Boolean);
    if (see.length) {
      art.appendChild(el("h3", "wiki-subhead", "See also"));
      var chips = el("p", "wiki-see");
      see.forEach(function (s) {
        var a = el("a", "wiki-chip", s.title); a.href = "#" + s.slug; chips.appendChild(a);
      });
      art.appendChild(chips);
    }

    // Previous / next session.
    if (p.category === "Sessions") {
      var sess = byCategory("Sessions"), i = sess.indexOf(p);
      var nav = el("nav", "wiki-pager");
      nav.setAttribute("aria-label", "Sessions");
      if (sess[i - 1]) { var pr = el("a", "btn btn--ghost", "‹ " + sess[i - 1].title); pr.href = "#" + sess[i - 1].slug; nav.appendChild(pr); }
      if (sess[i + 1]) { var nx = el("a", "btn btn--ghost wiki-next", sess[i + 1].title + " ›"); nx.href = "#" + sess[i + 1].slug; nav.appendChild(nx); }
      art.appendChild(nav);
    }

    pane.appendChild(art);
    markCurrent(p.category);
    document.title = p.title + " · Wiki · The Dead Hand · VisTectus";
  }

  /* --------------------------------------------------------- pictures */
  var box;
  function zoomable(path, label, cls) {
    var b = el("button", "wiki-zoom");
    b.type = "button";
    b.setAttribute("aria-label", "Open " + label + " full size");
    var img = el("img", cls);
    img.alt = label; img.loading = "lazy"; img.src = fileUrl(path);
    b.appendChild(img);
    b.addEventListener("click", function () { openBox(img.src, label); });
    return b;
  }
  function openBox(src, label) {
    if (!box) {
      box = el("div", "lightbox");
      box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true");
      var close = el("button", "lightbox__close", "×");
      close.setAttribute("aria-label", "Close");
      box.appendChild(close); box.appendChild(el("img"));
      box.addEventListener("click", function (e) { if (e.target === box || e.target === close) shut(); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape") shut(); });
      document.body.appendChild(box);
    }
    var img = box.querySelector("img");
    img.src = src; img.alt = label;
    box.setAttribute("aria-label", label);
    box.classList.add("open");
    box.querySelector(".lightbox__close").focus();
  }
  function shut() { if (box) box.classList.remove("open"); }

  /* ------------------------------------------------------------ routes */
  function route() {
    var h = decodeURIComponent(location.hash.replace(/^#/, ""));
    if (h === "main" && pane.childNodes.length) return;   // the "Skip to content" link
    if (h.indexOf("c=") === 0) drawCategory(h.slice(2));
    else if (bySlug[h]) drawPage(bySlug[h]);
    else drawHome();
    if (search && search.value) { search.value = ""; drawResults(""); }
    var top = root.getBoundingClientRect().top + window.scrollY - 80;
    if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
  }

  // Short-lived links for the map files (gate.js signs portraits and pictures).
  async function signMaps() {
    var C = window.ChronicleContent, G = window.Gate;
    if (!C || !C.memberKey || !G || !G.db) return;
    var paths = [], keys = [];
    pages.forEach(function (p) {
      (p.maps || []).forEach(function (m) {
        var k = C.memberKey(m);
        if (k && paths.indexOf(m) < 0) { paths.push(m); keys.push(k); }
      });
    });
    for (var i = 0; i < keys.length; i += 100) {
      var r = await G.db.storage.from("chronicle-files").createSignedUrls(keys.slice(i, i + 100), 3600);
      if (r.error) { console.warn("Map links could not be made:", r.error.message || r.error); return; }
      (r.data || []).forEach(function (x, j) { if (x && x.signedUrl && !x.error) maps[paths[i + j]] = x.signedUrl; });
    }
  }

  function start(id) {
    root = document.getElementById(id);
    if (!root) return;
    pages = (Array.isArray(window.HUNTER_WIKI) ? window.HUNTER_WIKI : []).filter(function (p) { return p && p.slug; });
    if (!pages.length) {
      root.innerHTML = "";
      root.appendChild(el("p", "wiki-empty", "The wiki could not be loaded just now. Try again in a moment."));
      return;
    }
    pages.forEach(function (p) { bySlug[p.slug] = p; });
    root.innerHTML = "";
    side = el("aside", "wiki-side");
    pane = el("div", "wiki-pane");
    root.appendChild(side); root.appendChild(pane);
    drawSide();
    window.addEventListener("hashchange", route);
    route();
  }

  function render(id) {
    if (Array.isArray(window.HUNTER_WIKI) && window.HUNTER_WIKI.length) return start(id);
    if (window.Gate && window.Gate.ready) {
      window.Gate.ready.then(function () {
        return signMaps().catch(function (e) { console.warn(e); });
      }).then(function () { start(id); });
    } else {
      start(id);
    }
  }

  window.HunterWiki = { render: render };
})();
