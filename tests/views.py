#!/usr/bin/env python3
"""The fixed view set for the Zone checks. Prints JSON to stdout.

Both Zones x desktop 1440 and phone 390 x Today, Plan, Us, Me x weekday and Saturday x
10:30am and 9:30pm, plus phone To do and For me, phone landscape Today, and the late-brief state.
"""
import json
WEEKDAY, SATURDAY, LATE = "2026-12-10", "2026-12-12", "2026-12-11"
TABS = [("today", ""), ("plan", "#tab-ahead"), ("us", "#tab-us"), ("me", "#tab-you")]
DEV = [("d", 1440, 900), ("p", 390, 844)]
v = []
def add(id, who, w, h, date, time, click="", data=None):
    v.append({"id": id, "who": who, "w": w, "h": h, "date": date, "time": time, "click": click, "data": data or date})
for who in ("claire", "victoria"):
    for dname, date in (("wk", WEEKDAY), ("sat", SATURDAY)):
        for t in ("10:30", "21:30"):
            tn = t.replace(":", "")
            for dev, w, h in DEV:
                for tab, click in TABS:
                    add(f"{who}-{dev}-{dname}-{tab}-{tn}", who, w, h, date, t, click)
        add(f"{who}-p-{dname}-todo-1030", who, 390, 844, date, "10:30", "?.zn-ztab[data-k=todo]")
        add(f"{who}-p-{dname}-forme-1030", who, 390, 844, date, "10:30", "?.zn-ztab[data-k=forme]")
    add(f"{who}-l-wk-today-1030", who, 844, 390, WEEKDAY, "10:30")
for dev, w, h in DEV:
    add(f"claire-{dev}-late-today-1030", "claire", w, h, LATE, "10:30", "", WEEKDAY)
if __name__ == "__main__":
    print(json.dumps(v, indent=1))
