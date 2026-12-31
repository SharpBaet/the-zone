# Zone checks

Every pull request to `main` runs `.github/workflows/zone-checks.yml`:

1. **Build stamp**: `tests/stamp.py check` (an unstamped branch passes; a stamp must follow main's number).
2. **Fixture scan**: the made-up data must not look private (this repo is public).
3. **Syntax**: every inline script in the changed `index.html` must parse.
4. **Renders**: `tests/render.js` draws 76 views (`tests/views.py`) of main and of the change with made-up data
   (`tests/make_fixtures.py`) and no network: Claire and Victoria, desktop 1440, phone 390 and phone landscape,
   Today, Plan, Us, Me, weekday and Saturday, 10:30am and 9:30pm, phone To do and For me, and the late-brief state.
5. **Compare**: `tests/compare.py` fails on new page errors, console errors, failed clicks or blank views.
   Changed pictures never fail the run; they are listed so the chat can match them to its impact list.

6. **Layout after a change**: `tests/layout.js` opens Claire's Today, then resizes the window, presses a button, lets a switch
   that turned on since the last visit arrive late, and turns each switch off by itself (weekday, Saturday and night). Every card
   must sit where it sits on the same page opened fresh, with nothing missing, overlapping or sticking out. A difference fails the run. It also scrolls the planning desk and fails if a column runs out while the others go on.

Run locally (needs Playwright and Pillow): `tests/run.sh <main index.html> <changed index.html> /tmp/zc`,
then open `/tmp/zc/report/index.html`.

## Switches (rule 18)

A risky change ships behind `znOn("name")`. While its pull request is open, put the name in `tests/switches.txt`
(one per line): the checks then also render every view with `?on=name` and compare that with main. The switch list
itself is the Zone Settings row "Switches" (name | claire | victoria | remove by | note). Remove the name from
`switches.txt` when the switch is removed.

## Shipping a build

On Claire's "ship it": claim the gate, merge main into the branch, run
`python3 tests/stamp.py write <main's build.txt>`, commit as "Build YYYY-MM-DD.N: ...", push, wait for
zone-checks to pass, merge the pull request (squash), publish the master copy from main, write the Log, release the gate.
If another build merged first, GitHub asks for the branch to be updated: merge main again and stamp again.

## What the checks do not cover

Real data, real devices, the installed desktop app frame, the signed-in web path to Supabase, the backend, and any
feature the made-up data does not reach. When a feature reads new data, add it to `make_fixtures.py`.
