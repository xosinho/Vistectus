"""Build a chronicle's player wiki from its Markdown pages.

Run from the site's folder:

    python tools/build-wiki.py                  (The Dead Hand, members only)
    python tools/build-wiki.py --public         (also writes a public copy)

It reads every page in
    private/<chronicle>/wiki/*.md
and writes
    private/chronicle-files/<chronicle>/data/wiki.json
which is uploaded to the Supabase bucket "chronicle-files" like the other
members-only lists (Storage > chronicle-files > <chronicle>/data/). The
wiki page (htr/brooklyn/dead-hand/wiki.html) reads it once a member signs in.

--public also writes <chronicle folder>/assets/data/wiki.js, for a wiki
anyone can read (see the comment at the top of wiki.html for the switch).
Only do that if every page is fit for the open web.

A page looks like this:

    ---
    title: Gary Hollis
    category: People            (The cell, People, Places, Groups, Objects, Lore, Sessions)
    group: St. Jude's Hospital  (a sub-heading in the index)
    status: Alive
    as-of: End of Act II
    portrait: Gary Hollis.jpg   (in assets/img/npcs/; "players/x.jpg" for a hunter)
    image: Obol of the Silent Toll.jpg   (in assets/resources/Documents/, or a /site/path.jpg)
    maps: St Judes GF.jpg, St Judes Basement.jpg   (in assets/resources/Maps/)
    aliases: Hollis, Gary            (other names that link here)
    order: 3                         (Sessions: their order)
    date: Wed 16 Nov 2022            (Sessions: when)
    ---

    **One bold line that sums the page up.**

    ## A heading
    - bullets, **bold**, *italics*; indent two spaces for a sub-bullet

    **See also:** Page title · Another page

A **bold** name that is the title (or an alias) of another page becomes a
link to it, as do the names after "See also". Nothing else is needed.
No packages required: plain Python 3.
"""
import html
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHRONICLE = "dead-hand"
SITE_FOLDER = "htr/brooklyn/dead-hand"
CATEGORIES = ["The cell", "People", "Places", "Groups", "Objects", "Lore", "Sessions"]


def norm(s):
    s = s.lower().replace("’", "'").strip()
    s = re.sub(r"^the\s+", "", s)
    return re.sub(r"[^a-z0-9']+", " ", s).strip()


def read_page(path):
    text = path.read_text(encoding="utf-8").replace("\r\n", "\n")
    meta, body = {}, text
    m = re.match(r"^---\n(.*?)\n---\n?(.*)$", text, re.S)
    if m:
        for line in m.group(1).split("\n"):
            if ":" in line:
                k, v = line.split(":", 1)
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                    v = v[1:-1]
                meta[k.strip().lower()] = v
        body = m.group(2)
    return meta, body.strip()


# ---------------------------------------------------------------- Markdown
def inline(s, links, here):
    s = html.escape(s, quote=False)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)

    def bold(m):
        inner = m.group(1)
        slug = links.get(norm(html.unescape(re.sub(r"<[^>]+>", "", inner))))
        if slug and slug != here:
            return '<a class="wiki-link" href="#' + slug + '"><strong>' + inner + "</strong></a>"
        return "<strong>" + inner + "</strong>"

    s = re.sub(r"\*\*\*(.+?)\*\*\*", lambda m: "<strong><em>" + m.group(1) + "</em></strong>", s)
    s = re.sub(r"\*\*(.+?)\*\*", bold, s)
    s = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<em>\1</em>", s)
    return s


def to_html(body, links, here):
    out, para, stack = [], [], []   # stack: list of (indent, tag)

    def flush_para():
        if para:
            out.append("<p>" + inline(" ".join(para), links, here) + "</p>")
            para.clear()

    def close_lists(to_indent=-1):
        while stack and stack[-1][0] > to_indent:
            out.append("</li></" + stack.pop()[1] + ">")

    for raw in body.split("\n"):
        line = raw.rstrip()
        m = re.match(r"^(\s*)([-*]|\d+\.)\s+(.*)$", line)
        if m:
            flush_para()
            indent = len(m.group(1).replace("\t", "  "))
            tag = "ol" if m.group(2)[0].isdigit() else "ul"
            if stack and indent == stack[-1][0]:
                out.append("</li>")
            elif stack and indent < stack[-1][0]:
                close_lists(indent)
                if stack and stack[-1][0] == indent:
                    out.append("</li>")
                else:
                    out.append("<" + tag + ">"); stack.append((indent, tag))
            else:
                out.append("<" + tag + ">"); stack.append((indent, tag))
            out.append("<li>" + inline(m.group(3), links, here))
            continue
        if stack and line.strip() and raw.startswith(" "):
            out[-1] += " " + inline(line.strip(), links, here)
            continue
        if not line.strip():
            flush_para(); close_lists(); continue
        close_lists()
        h = re.match(r"^(#{2,4})\s+(.*)$", line)
        if h:
            flush_para()
            level = len(h.group(1)) + 1   # ## -> h3 (the page title is the h2)
            out.append("<h%d>%s</h%d>" % (level, inline(h.group(2), links, here), level))
            continue
        para.append(line.strip())
    flush_para(); close_lists()
    return "\n".join(out)


def plain(s):
    s = re.sub(r"[*`#>_]", "", s)
    return re.sub(r"\s+", " ", s).strip()


# ---------------------------------------------------------------- build
def asset(value, folder):
    value = (value or "").strip()
    if not value:
        return ""
    if value.startswith("/") or re.match(r"^https?:", value):
        return value
    if value.startswith("assets/"):
        return value
    return folder + "/" + value


def main():
    src = ROOT / "private" / CHRONICLE / "wiki"
    pages = sorted(src.glob("*.md"))
    if not pages:
        sys.exit("No pages in " + str(src))
    raw = []
    for p in pages:
        meta, body = read_page(p)
        meta["slug"] = p.stem
        raw.append((meta, body))

    links = {}
    for meta, _ in raw:
        title = meta.get("title", meta["slug"])
        names = [title] + [a for a in meta.get("aliases", "").split(",") if a.strip()]
        if ":" in title:                      # "Session 1: St. Jude's" also answers to "Session 1"
            names.append(title.split(":", 1)[0])
        for n in names:
            links.setdefault(norm(n), meta["slug"])

    items, missing = [], set()
    for meta, body in raw:
        slug = meta["slug"]
        see = []
        m = re.search(r"^\*\*See also:\*\*\s*(.+)$", body, re.M)
        if m:
            for name in [x.strip() for x in m.group(1).split("·") if x.strip()]:
                target = links.get(norm(name))
                if target and target != slug:
                    see.append(target)
                elif not target:
                    missing.add(name)
            body = body[:m.start()] + body[m.end():]
        body = body.strip()
        first = next((b for b in body.split("\n\n") if b.strip() and not b.startswith("#")), "")
        portrait = meta.get("portrait", "")
        if portrait and "/" not in portrait:
            portrait = "npcs/" + portrait
        item = {
            "slug": slug,
            "title": meta.get("title", slug),
            "category": meta.get("category", "Lore"),
            "group": meta.get("group", ""),
            "status": meta.get("status", ""),
            "asOf": meta.get("as-of", ""),
            "date": meta.get("date", ""),
            "order": int(meta["order"]) if meta.get("order", "").isdigit() else None,
            "aliases": [a.strip() for a in meta.get("aliases", "").split(",") if a.strip()],
            "portrait": asset(portrait, "assets/img") if portrait else "",
            "image": asset(meta.get("image", ""), "assets/resources/Documents"),
            "maps": [asset(x, "assets/resources/Maps") for x in meta.get("maps", "").split(",") if x.strip()],
            "lead": plain(first),
            "html": to_html(body, links, slug),
            "seeAlso": see,
            "text": plain(body)[:4000],
        }
        if item["category"] not in CATEGORIES:
            print("  note: %s has an unknown category, %r" % (slug, item["category"]))
        items.append(item)

    items.sort(key=lambda i: (CATEGORIES.index(i["category"]) if i["category"] in CATEGORIES else 99,
                              i["order"] if i["order"] is not None else 0, norm(i["title"])))
    data = {"global": "HUNTER_WIKI", "kind": "wiki", "items": items}
    out = ROOT / "private" / "chronicle-files" / CHRONICLE / "data" / "wiki.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print("%d pages -> %s" % (len(items), out.relative_to(ROOT).as_posix()))
    if missing:
        print("  'See also' names with no page (left out): " + ", ".join(sorted(missing)))
    if "--public" in sys.argv:
        pub = ROOT / SITE_FOLDER / "assets" / "data" / "wiki.js"
        pub.parent.mkdir(parents=True, exist_ok=True)
        pub.write_text("/* Built by tools/build-wiki.py. Do not edit by hand. */\nwindow.HUNTER_WIKI = " +
                       json.dumps(items, ensure_ascii=False) + ";\n", encoding="utf-8")
        print("public copy -> " + pub.relative_to(ROOT).as_posix())


if __name__ == "__main__":
    main()
