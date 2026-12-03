# Hard-won notes

Things that cost real debugging time. Read before touching the share
pipeline or anything touch-related on iOS.

---

## The share pipeline, in one paragraph

`navigator.share()` needs a `File` **synchronously**, inside the event
handler — any `await` before the call throws away the user activation it
requires. So the app can't build the image when you swipe; it keeps one
eagerly built ahead of time in `currentShareFile` (plus `meaningShareFile`
for the down-swipe composite and `fallbackShareFile` as a guaranteed
plain-card backstop). `refreshShareFile()` rebuilds them; the gesture only
ever hands over what is already sitting there.

---

## The bug that took four attempts: "first swipe after a draw does nothing"

**Symptom.** On a freshly drawn card, neither three-finger swipe did
anything. Long-press into the meanings and back out, and both worked.

**Why that workaround worked** — this was the whole clue, and it was
missed three times. `openInfoOverlay`/`closeInfoOverlay` toggle a `muted`
class on the `<img>`. The MutationObserver watches that element, so the
toggle simply caused *another* `refreshShareFile()`. The build was never
broken. **Only the trigger was.**

**The actual mechanism.** A draw fires two mutations in quick succession
(`src` changes, then `dimmed` drops), each restarting a 120 ms debounce.
`showingBack` clears in that frame — but `drawing` does not clear for
another 260 ms (or until the whole glitch finishes on a reversal). So the
debounced rebuild landed while `drawing` was still true, hit the guard,
**nulled the file and returned** — and no further mutation ever came.

**What did NOT fix it** (all three were reasonable, all three failed):

1. Correcting the observer phase.
2. Correcting the debounce timing.
3. Retrying on a timer once `drawing` clears.

Each repaired *when* the rebuild fires. The chain still had a way to miss
on the device, in a way not reproducible in any desktop browser.

**What fixed it.** Stop repairing the chain; guarantee the outcome. A
500 ms heartbeat (`shareHeartbeat`) notices a face-up card with no matching
share file and rebuilds it. The share no longer depends on
MutationObserver delivery, debounce timing, or `drawing` clearing on cue.

It exits in two comparisons when there is nothing to do, and never runs
while hidden, mid-draw, on the card back, or while a build is in flight.
Measured: 0 rebuilds in steady state, 0 on the back, 0 mid-draw.

**The rule worth keeping:** when a cache is only refreshed by events, a
single missed event strands it forever. If correctness depends on an event
chain you cannot observe on the failing device, add a cheap idempotent
check that repairs the state instead of adding a fourth fix to the chain.

**How to verify a fix like this properly:** disable the trigger chain
outright (stub `scheduleShareRefresh` to a no-op) and confirm the file
still appears. If it only works with the chain intact, the chain is still
load-bearing and the bug can come back.

---

## iOS / WebKit gotchas already paid for

- **iOS grants user activation for a TAP, and not for a multi-finger
  gesture.** This note used to say activation comes from `touchend`, which
  was wrong and cost several rounds of chasing: it made the three-finger
  share look like something a handler could fix. It cannot. Measured on the
  device, `navigator.share()` from a three-finger `touchend` is refused with
  `NotAllowedError`, while *several* swipes in a row succeed if they follow
  a tap — so the activation was never granted by the swipe, only borrowed
  from the tap before it (drawing the card, leaving the meanings), which is
  also why "open the meanings and come back" appeared to revive it.
  Dropping the handlers' `preventDefault` changed nothing. The swipe
  therefore arms the share and the following tap sends it.
  A gesture handed to a native scroller still ends in `touchcancel`, which
  grants nothing either — that part stands, and is why the meanings overlay
  needs `touch-action: none` and hand-rolled scrolling like the card has.

- **Right-click DOES grant activation in Chrome/macOS.** Verified on the
  real browser: `userActivation.isActive` is true on the secondary button's
  mousedown, contextmenu, mouseup and auxclick. An earlier note here
  claimed Chrome/macOS had no `navigator.share` at all — that was measured
  in an embedded Chromium preview shell, not Chrome, and was wrong.

- **A `File` handed to `share()` is single-use on iOS**; rebuild after every
  share or the next one silently fails.

- **CSS `transform` on an SVG element overrides its `transform` attribute**
  (same property, CSS wins). Animating a group that carries `translate()`
  collapses it to the origin — put placement on an outer `<g>`, animation on
  an inner one.

- **Don't animate CSS filters per frame.** `feTurbulence`/
  `feDisplacementMap` render in software on iOS and re-rasterise the whole
  viewport every frame; even stepped `blur()` writes cost a full-layer
  re-render. Transform + opacity composite for free — everything else is a
  budget decision.

- **Ending a transform animation:** clear the inline transform *while
  transitions are still disabled*, force a reflow, then restore transition
  control. Clearing both in one batch lets the base 240 ms transition
  interpolate `rotate(720deg) → none` and whip the card backwards.

---

## Testing limits in this repo's preview pane

The pane frequently reports `document.hidden === true`, which:

- pauses `requestAnimationFrame` (so a real draw never completes, and
  animations can't be screenshotted mid-flight),
- clamps `setTimeout` to ~1 s (so timing measurements read far too slow),
- suppresses the share heartbeat (by design).

Force it with `Object.defineProperty(document, 'hidden', {get:()=>false})`
before trusting any timing or visibility-dependent result. Several
"regressions" during development were this, not the code.

---

## Deployment

GitHub Pages lags a commit by ~40–80 s. Twice, "the fix didn't work" was
simply the old build still being served. Check before debugging:

```bash
gh api repos/carbonsf/randomtarot/pages/builds/latest --jq '{status,commit}'
```

Every script tag carries `?v=<date>-<n>`; **bump it on every deploy** or
installed PWAs keep running stale code. An iOS home-screen app caches far
harder than Safari — delete and re-add it to be certain. One session was
spent chasing a bug on a device that turned out to be running a build from
months earlier (identified by a green debug HUD that had long since been
deleted from the source).

---

## The deck grid (deckGrid.js)

Hold the meanings (same 600 ms charge / 2.2 s commit as the card's own
long-press) to sink into a grid of all 78 cards; tap a card to lift it full
screen; hold the grid to rise back into the meanings. Escape does the same
on desktop.

It is deliberately **bolted on, not woven in**: one file plus `thumbs/`,
reading Randomizer.js's globals without changing any of them. To switch it
off, set `DECK_GRID_ENABLED = false` at the top of deckGrid.js, or delete its
`<script>` line in index.html. Re-run `_gen_thumbs.py` after re-sourcing any
deck art.

Two things it has to get right, both learned from the share bug above:

- **The release after a committed hold is not a tap.** The finger is still
  down when the screen changes underneath it, so its `click` would close the
  meanings (or open a card). A capture-phase click swallower covers the
  release, and only that release.
- **The grid moves with transforms only.** The water writes one transform
  per card per frame; the single filter is the flying card's mute/clear,
  the same one `img.muted` already transitions.

---

## Animation phases belong on the frame clock, not the wall clock

The deck-grid sweep (`deckGrid.js`) moves 78 cards through phases — struck,
sliding off, waiting, flying back. The first version read `performance.now()`
to decide when each phase began, while the motion integrated `dt`, which
`tick` clamps to 34 ms so the water stays stable.

Those are two different clocks, and they diverge the moment frames get
scarce. Below ~29 fps the clamp bites: wall time runs on while motion
advances in slow steps, so a card's fade "completes" before it has gone
anywhere. It vanishes in place instead of being swept off.

The fix is one accumulator. `g.sim` sums the frame steps actually taken, and
every phase boundary is read off that, so motion and timing cannot drift
apart. On a slow device the whole flourish plays in slow motion, which is
coherent; the alternative is cards teleporting, which is not.

What still needs the wall clock is the watchdog. Phases that advance only
with frames stop dead if the loop does — a backgrounded tab, a suspended
PWA — so a timer watches `g.sim` itself and, if it has stopped moving,
calls `finishSweep` to put the new deck on the table. Same discipline as the
share heartbeat: when the frame loop is load-bearing for correctness,
something off that loop has to guarantee the outcome.

Note for testing: the preview pane never fires `requestAnimationFrame` at
all (0 fps, even with `document.hidden` forced false). Shim it —
`window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)`
— *before* the grid opens, since its loop re-registers through whatever
`requestAnimationFrame` is at the time. Expect it to run several times
slower than real, and measure convergence rather than wall-clock durations.

### A safety net must never fire on a living animation

The first version of the sweep ended on a fixed timer: 1700 ms after the
last card was due to arrive, `finishSweep` put everything in its place. But
the arrival spring is soft — from ~760 px out it needs three or four
seconds to look at rest — so when the timer fired most cards were still
well short of home and got snapped there in one frame. The handful already
within the 24 px threshold drifted in normally. What that looks like is
about 80% of the deck locking rigidly while the rest settles, which is
exactly how it was reported.

Two mistakes, and the second is the general one.

A fixed duration was deciding when motion was finished, instead of the
motion deciding. The sweep now simply stops being a sweep: the extra spring
authority decays to nothing over ~700 ms, after which an arriving card is
by definition an ordinary floating card, and dropping its record changes
not one pixel. There is no end moment to get wrong.

And a mechanism built for a dead frame loop was running on a live one.
`finishSweep` exists only for the case where there is no spring left to
carry a card — a suspended PWA, a backgrounded tab. On a running loop it
can only do harm. It now has exactly two callers, both genuine
catastrophes, and the watchdog that detects a stalled loop requires sim
time to be frozen across two full checks before acting, because a phone
decoding 78 fresh thumbnails can lose a second of frames without being
dead at all — and intervening there would cause the very lock it exists to
prevent.

Worth generalising: a guarantee-the-outcome backstop needs a trigger that
fires *only* in the failure it was written for. A heartbeat that repairs a
missing file is safe to run always, because repairing an already-correct
state is a no-op. Forcing 78 cards into position is not a no-op, so that
one has to be sure.

### A hold threshold is a property of the input, not of the gesture

The grid's holds cancelled if the pointer moved more than 9 px. That
number exists to tell a hold from a *scroll*, which is a finger problem: a
held mouse button has nothing competing with it. But 2.2 s is a long time
for a hand resting on a mouse or trackpad to stay inside nine pixels, so
on a desktop the hold essentially never committed — measured, 6 px of
drift survived and 12 px did not. The slop is now chosen by
`e.pointerType`: 9 px for a finger, 48 px for a mouse.

Worth remembering whenever a threshold is tuned on one input and then
shared by another. The same applies to timing: the card opens its meanings
at ~600 ms, the grid commits at 2200 ms, and the longer a hold must be
held the more the input's own noise floor matters.

### A guarantee must not depend on a flag that can latch

The share heartbeat is the thing that guarantees a face-up card always has
a share File. It skipped while a build was in flight, and that skip was a
boolean — `shareBuilding` — which could latch true and switch the whole
guarantee off.

`refreshShareFile()` bumps `shareFileToken` on entry, then has two early
returns that start no build: mid-draw, and card-face-down. If either fired
while an earlier build was running, that build eventually landed, found the
token had moved on, and therefore declined to clear the flag. Nothing else
ever cleared it. From then on the heartbeat returned at its first line
forever, and the share worked only as long as the old trigger chain
happened to deliver — which is how it came to "work for a few seconds after
a draw and then stop", recoverable only by opening the meanings, the same
workaround as the original bug.

Reproduced by slowing the build and setting the card down mid-build;
measured afterwards, the heartbeat rebuilt nothing across seven ticks.

The flag is now a token: `shareBuildingToken` holds the token whose build
is running, and the heartbeat skips only while `shareBuildingToken ===
shareFileToken`. A claim cannot outlive the refresh that made it, because
any newer refresh moves the token and retires it automatically. Same test
afterwards: the file comes back on the next tick with nothing touching the
DOM.

The general shape, twice over now in this file: when something exists to
guarantee an outcome, check what can stop it running. A heartbeat that can
be silently disabled is not a guarantee, and it fails exactly where it was
supposed to help — invisibly, and only on the device.


### Two bugs wearing one face

The share failing after a draw was two independent faults with the same
symptom, and fixing one left the other looking like a regression.

One was the cache: the eagerly-built File went missing and nothing
rebuilt it. That was the stranded trigger chain, then the heartbeat, then
the latched `shareBuilding` flag that switched the heartbeat off.

The other was user activation, above: the swipe never had any.

Both produced "it works right after a draw and then stops", and both were
relieved by the same workaround — opening the meanings and coming back —
because that does two things at once: it toggles a class, which rebuilds
the cache, AND it is a tap, which grants activation. Every time a cache
fix landed, the activation half remained and the bug "came back".

The lesson is about evidence, not about iOS. A workaround that fixes a
symptom is not a diagnosis, and when one does two things, it will confirm
whichever theory you already hold. What actually ended it was getting the
platform's own error message off the device — one line of instrumentation,
which should have come several rounds earlier than it did.

### A fetch with no timeout is a latch

Two people on other networks reported the app "gets dark and doesn't go
anywhere". That is `drawCard` exactly: it adds the `dimmed` class and then
awaits the entropy.

`getCosmicBytes` cascades NIST beacon -> random.org -> local crypto, and
every error is caught, so a source that REFUSES falls through properly.
But `fetch` has no timeout, and a source that simply never ANSWERS — a
captive portal, a filtering ISP, a blackholed route — never settles. The
await never returns, the card stays dim, and because `newPage` had already
set `drawing = true`, every later tap returned at its gate. One stalled
request bricked the app until a reload.

It worked here because beacon.nist.gov answers this machine in 0.45s.
Nothing was wrong with the code's error handling; the case it missed was
the absence of an error.

Both fetches now race a 2500ms deadline (raced AND aborted, since without
AbortController the fetch itself can still hang), and a host that times out
is skipped for 60s so every draw on that network does not pay the timeout
twice. The real calls are untouched: on a healthy network both beacon
requests still happen per draw, which is the point of them.

`newPage` also wraps the draw in try/catch now and clears the dim and the
gate if anything throws. That is the same shape as the latched
`shareBuilding` flag above: a piece of state that only ever gets cleared on
the success path will eventually be left set, and the failure is always
"the app does nothing and I can't tell why".

Worth checking for elsewhere: every `await` on the network inside a path
that has already raised a busy flag.

### Hardening pass: five places state could be stranded (tag PREFIXWORKING is the version before)

An audit for "set on the way in, cleared only on success". None of these
changes what the app does when things work; each only decides what
happens when something fails. Every one was tested by injecting the fault.

1. **Card image.** `preloadImage` takes a deadline (8s) and reports
   success. If the picture fails or stalls, the card goes back in the deck
   and the draw is abandoned cleanly, so the tap can be repeated. Before: a
   stall held the card dark, a failure "drew" a broken image.
2. **Reversal glitch.** It runs in a detached timer, outside newPage's
   try/catch. A throw now lands the card reversed without the theatre
   (`landReversedPlainly`) and the gate reopens either way.
3. **Grid opening.** If `openGrid` throws mid-build the half-built grid is
   discarded (`abandonGrid`) and the reading gets its words back. And if
   the arrival chain breaks after the grid is on screen, a backstop 4s
   later stands the grid up; normally it finds the grid idle and does
   nothing.
4. **Grid frame loop.** The next frame is requested even if `tick` throws.
5. **Deck-switch warps.** Each warp's frame function is guarded and lands
   the target card plainly on a throw; a failure during setup is caught at
   the call site. `deckSwitching` always clears.

Not done, by choice: deadlines on the share builders' fetch and font
waits, and ignoring deck gestures mid-draw (items 6 and 7 of the audit).

### The card log (dailyLog.js) — tag PRE-LOG is the version before it

Every card drawn, kept in localStorage on this device. Two views, switched by
tapping ☉ (daily: one line per day) and ☿ (all: every pull, grouped by day,
the daily marked). A day's daily is its first card unless another is held in
the ALL view. Days split at local midnight, as it was at the draw.

Built so it cannot touch what already works:
- Its only link to the app is one guarded call in drawCard
  (`window.onTarotDraw`), which also reads the deck from the drawn picture's
  path. Without the file the call is a no-op.
- On the card screen it listens passively (capture phase, never
  preventDefault, never stopPropagation). The open stroke — two fingers,
  lower-left to upper-right — is a straight diagonal slide with steady finger
  spacing, which no existing gesture uses. Tested: zigzag, circle and pinch
  all still work and never open it; the stroke changes neither deck nor zoom,
  even when finger drift has already started a Thoth zoom preview (it
  cancels that preview, then the card's own handler finds nothing to do).
- The meanings are rendered by renderInfoOverlay into the log's own
  container with mirrored CSS; the real #info-overlay is never touched, so
  the grid's hold-on-meanings cannot fire from the log.
- While open it sets an empty shareOverride, so the swipe-and-tap cannot
  send the card hidden underneath; and it swallows the desktop deck keys so
  the deck cannot change behind it.
- Storage failures (private mode, quota) keep the log in memory for the
  session; a stored log that will not parse is kept aside, not overwritten.
- CARD_LOG_ENABLED = false, or removing its script tag, turns it off.

REMOTE: not built. LogStore.load()/save() is the seam a sync backend would
sit behind. The home-screen app is exempt from Safari's 7-day storage
deletion, and any visit resets that clock, so a daily user is not at risk;
the real case for remote storage is backup and multiple devices.

Testing gotcha found here: leaving the grid with Escape arms its click
swallow for up to 8 s (no finger-lift arrives to clear it), so a scripted
click inside that window does nothing. Real touch never hits this.
