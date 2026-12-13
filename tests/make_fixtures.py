#!/usr/bin/env python3
"""Made-up data for the Zone checks. Nothing here is copied from real pages.

The app reads its data through Notion fetches (window.claude in the desktop app).
The checks answer those fetches from tests/out/cache.json, written by this script.
Usage: make_fixtures.py <day YYYY-MM-DD> <out cache.json>
The day is the index's top row, so a clock on that day shows the normal layout and a clock
on the next day shows the late-brief state.
"""
import datetime as dt, hashlib, json, sys

WEEKDAY, OUT = sys.argv[1], sys.argv[2]
INDEX_PAGE = "3f4ef44532cf81e881d7f26e66698eb6"   # page ids the app asks for (public in index.html)
USWEEK_PAGE = "3ffef44532cf8183b142f35deea1fc68"
IDEAS_PAGE = "3edef44532cf8108818beacc24050e9a"

def fid(*parts):
    """A stable fake 32-hex id."""
    return hashlib.md5("|".join(parts).encode()).hexdigest()

def page(props, title="x"):
    return {"metadata": {"type": "page"}, "title": title, "url": "https://example.invalid/" + fid(title),
            "text": "<page>\n<properties>\n" + json.dumps(props) + "\n</properties>\n</page>"}

top = WEEKDAY
d_top = dt.date.fromisoformat(top)
rows = []
for i in range(21):
    d = (d_top - dt.timedelta(days=i)).isoformat()
    rows.append({"d": d, "id": fid("day", d), "w": ["Park loop"]})

def item(n, k, a, s, **kw):
    x = {"id": fid("item", n), "n": n, "k": k, "a": a, "s": s, "due": "", "star": False,
         "c": WEEKDAY + "T14:00:00.000Z", "done": "", "src": "List"}
    x.update(kw)
    return x

lst = [
    item("Finish the template folder", "To-do", "Work", "Open", est=45, star=True),
    item("Add a summary card to the deck", "To-do", "Work", "Open", est=30),
    item("Ask four teammates to test the tool", "To-do", "Work", "Open", est=20, due=WEEKDAY),
    item("Book the furnace check", "To-do", "Home", "Open", est=15),
    item("Call the plumber about the drip", "To-do", "Home", "Open", est=15, f=WEEKDAY),  # picked in Plan (Focus today), not in the Top 3 text: switch tasks1 adds it to the priorities
    item("Return the library books", "To-do", "Personal", "Open", due=WEEKDAY),
    item("Water the plants", "To-do", "Home", "Open", est=10, rp="Weekly"),
    item("Plan the weekend hike", "To-do", "Us", "Open", est=20),
    item("Call about the car registration", "Reminder", "Personal", "Open", due=WEEKDAY),
    item("Ideas for the spare room", "Note", "Home", "Open"),
    item("Try the new bread recipe", "To-do", "Personal", "Someday"),
    item("Sort the photo folder", "To-do", "Personal", "Done", done=WEEKDAY + "T16:00:00.000Z"),
    item("Send the meeting notes", "To-do", "Work", "Done", done=WEEKDAY + "T15:00:00.000Z"),
]
books = [
    {"i": fid("book", "1"), "t": "The Long Orchard", "s": "Reading", "who": "Claire", "st": WEEKDAY},
    {"i": fid("book", "2"), "t": "Small Hours", "s": "Finished", "who": "Claire", "st": "2026-11-02"},
    {"i": fid("book", "3"), "t": "North of Nowhere", "s": "Reading", "who": "Victoria", "st": WEEKDAY},
]
index_value = {"at": top + "T15:00:00.000Z", "rows": rows, "list": lst,
               "rec": [{"i": fid("rec", "1"), "n": "Air filter", "t": "2026-10-23T14:08:00.000+00:00"}],
               "books": books}
cache = {"Notion|notion-fetch|" + INDEX_PAGE: page({"Setting": "Zone Index", "Check": "", "Value": json.dumps(index_value)}, "Zone Index")}

def day_props(D, weekend):
    work = "" if weekend else (
        f"{D}|09:00|09:30|One to one<br />{D}|10:00|10:50|Office hours<br />{D}|11:00|11:30|Sync<br />"
        f"{D}|13:30|15:30|Planning session<br />{D}|14:30|15:00|Team hour")
    ev = [f"{D}|11:30am-12:30pm|🎯 Add a summary card to the deck|event|me|x1",
          f"{D}|4-5pm|🐕 Birdie's afternoon walk|event|me|x3",
          f"{D}|6-6:15pm|Pick up the gift|event|fam|x4"]
    if not weekend:
        ev.append(f"{D}|work|💼 4 work blocks · 3.5 hrs|work")
    else:
        ev.append(f"{D}|10am-12pm|🥾 Hike at the state park|event|fam|x6")
    return {
        "Name": "Day", "date:Date:start": D,
        "Top 3": "1. Add a summary card to the deck<br />2. Ask four teammates to test the tool<br />3. Finish the template folder",
        "Forecast": "<b>Meetings fill the middle, three focus blocks fit around them, and Birdie's walk is at 4pm.</b><br />9-9:30am · 💼 One to one<br />10-10:50am · 💼 Office hours<br />4-5pm · 🐕 Birdie's afternoon walk",
        "Week Events": "<br />".join(ev), "Work Week": work,
        "Weather Now": json.dumps({"date": D, "t": 52, "feels": 48, "emoji": "☁️", "desc": "cloudy", "hi": 56, "lo": 39,
                                   "paw": "paw-safe the rest of the day", "pawState": "safe", "pave": 60, "uvNow": 1, "uvMax": 4, "updated": "9:04am"}),
        "Weather": "<b>Cool start, milder afternoon, so dress in layers.</b><br />🌅 Sunrise 7:15am · sunset 5:30pm",
        "Vibe": "A full one, and you've got the legs for it.", "Mantra": "the weather moves on, my footing stays",
        "Word": "steadiness", "Moon": "New Moon",
        "Horizon": "<b>Midweek is the pressure point, then the week eases off.</b><br />Wed · heaviest work day<br />Fri · lighter work day",
        "Evening": "<b>The evening is all yours.</b><br />⏳ Still ahead tonight: gift pickup at 6pm",
        "Tomorrow": "1. Finish the template folder<br />2. Add a summary card to the deck",
        "Tomorrow Weather": "High 64° · low 45° · 24% rain",
        "World": "<b>A quiet news day.</b><br />1. A made-up headline for testing.<br />2. Another made-up headline.",
        "Sports": "<b>The Comets play tonight.</b><br />🏀 Comets · won 81-74 over the Pilots · next at Harbor tonight 7:30pm",
        "Episodes": "<b>Queue the short one first.</b><br />🎧 Example Show · Episode 5 · 32m · A test episode.",
        "Readiness": 67, "Sleep Score": 67, "HRV": 57, "Steps": 5947, "Walks": 1,
        "Birdie Walks": "6:56am|Park loop", "High": 56, "Low": 39, "Card": "tree",
    }

for D, we in ((WEEKDAY, dt.date.fromisoformat(WEEKDAY).weekday() >= 5),):
    cache["Notion|notion-fetch|" + fid("day", D)] = page(day_props(D, we), "Day")

d0 = dt.date.fromisoformat(WEEKDAY)
# made-up games for the game card and the Us page (scores: hidden on the day in Claire's Zone, tap to show)
GAMES = [
    {"name": "Comets at Harbor", "e": "🏀", "state": "in", "s": 1170, "score": "Comets 41, Harbor 38", "detail": "Q3 4:12", "tv": "Channel 5", "lg": "League One", "mc": True, "mv": False, "mine": True},
    {"name": "Lanterns vs Pilots", "e": "⚽", "state": "post", "s": 1200, "score": "Lanterns 2, Pilots 1", "tv": "", "lg": "League Two", "mc": False, "mv": True, "mine": False},
    {"name": "Foxes at Juniper", "e": "🏈", "state": "pre", "s": 1380, "score": "", "tv": "Channel 9", "lg": "League Three", "mc": False, "mv": False, "mine": False},
]
sts = ["both free", "together", "claire busy", "both free", "both busy", "victoria busy", "both free"]
days = [{"date": (d0 + dt.timedelta(days=i)).isoformat(), "label": (d0 + dt.timedelta(days=i)).strftime("%a"), "status": sts[i],
         "shared": ([{"title": "Dinner with friends", "s": 1140}] if sts[i] == "together" else [])} for i in range(7)]
cache["Notion|notion-fetch|" + USWEEK_PAGE] = page({"Value": json.dumps({"days": days, "list": [], "today": WEEKDAY, "tonight": GAMES}, ensure_ascii=False), "Check": ""})
d3 = (d0 + dt.timedelta(days=3)).isoformat()
cache["Notion|notion-fetch|" + IDEAS_PAGE] = page({"Value": "\n".join([
    f"IDEA|{d3}|event|Holiday lights walk|City park|7:00pm|$10|Easy and close|https://example.invalid",
    f"IDEA|{WEEKDAY}|place|New wine bar|Downtown|any evening|$$|Small plates|",
    f"IDEA|{WEEKDAY}|easy|Puzzle and takeout|Home|any|$|Low effort|"]), "Check": ""})
cache["__default"] = {"title": "x", "text": "<properties>\n{}\n</properties>"}
json.dump(cache, open(OUT, "w"), ensure_ascii=False)
print("fixtures:", len(cache) - 1, "pages")
