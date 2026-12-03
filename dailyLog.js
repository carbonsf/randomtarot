// --- The card log ------------------------------------------------------
//
// Every card this browser draws, kept on this device, in two views:
//
//   ☉  DAILY  one line per day: the date and that day's card.
//   ☿  ALL    every card drawn, grouped by day; the daily is marked.
//
// A day's daily is its first card unless another card from that day is
// chosen in its place. Days run midnight to midnight, local time, as it was
// when the card was drawn.
//
// In and out (the card screen only, back or face-up):
//   two fingers, lower-left to upper-right ........ open
//   two fingers, upper-right to lower-left ........ close
//   desktop: L opens and closes, Escape steps back
//
// Inside:
//   tap a symbol ................. switch view
//   tap a line ................... the card rises from it
//   hold the risen card .......... its meanings, as on the card screen
//   tap .......................... back out, to the same place
//   hold a line in ALL ........... make it that day's daily
//   swipe a line sideways ........ its notes (a stub: see openNote)
//
// Self-contained, like deckGrid.js. Its only link to the rest of the app is
// one guarded call in Randomizer.js's drawCard (window.onTarotDraw) plus
// reads of that file's globals. On the card screen it listens passively: it
// never calls preventDefault there and never stops an event, so every
// existing gesture sees exactly what it saw before. The open stroke is a
// movement none of them use (see isStroke); when it is recognised, any
// half-started Thoth zoom preview is cancelled so the stroke cannot double
// as a zoom step. CARD_LOG_ENABLED = false, or removing the script tag,
// returns the app to exactly what it was.

(function () {
  "use strict";

  const CARD_LOG_ENABLED = true;
  if (!CARD_LOG_ENABLED) return;
  if (typeof DECKS === "undefined" || typeof cardDisplayName !== "function" ||
      typeof renderInfoOverlay !== "function") return;

  // The two view symbols, forced to text presentation (U+FE0E) so no
  // platform turns them into emoji.
  const GLYPH_DAILY = "☉︎";   // ☉ the Sun: the day's card
  const GLYPH_ALL   = "☿︎";   // ☿ Mercury, i.e. Hermes and Thoth: the scribe's record

  const DEEP  = "cubic-bezier(0.16, 1, 0.3, 1)";
  const FIRM  = "cubic-bezier(0.4, 0, 0.2, 1)";
  const SOFT  = "cubic-bezier(0.45, 0, 0.35, 1)";
  const MUTED = "brightness(0.18) blur(3px) saturate(0.6)";   // = img.muted
  const CLEAR = "brightness(1) blur(0px) saturate(1)";

  // Holding the risen card keeps the card screen's own rhythm: the charge
  // shows at 600 ms and the meanings arrive at 2.2 s, exactly as there.
  const CHARGE_MS = 600, COMMIT_MS = 2200;
  const DAILY_HOLD_MS = 560;          // hold a line to make it the daily
  const SLOP_TOUCH = 9, SLOP_MOUSE = 24;
  const SWIPE_MIN = 56;               // sideways travel that opens a line's notes
  const STROKE_MIN = 60;              // each way, for the open and close strokes

  const ASPECT = { rw: 350 / 600, thoth: 465 / 805, marseille: 744 / 1456 };
  const DECK_NAMES = { rw: "Rider–Waite", thoth: "Thoth", marseille: "Tarot de Marseille" };
  const KEY_RE = /^(maj\d\d|(wands|cups|swords|pents)\d\d)$/;
  const ID_RE = /^[a-z0-9]+$/;

  const reduceMotion = !!(window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const buzz = (ms) => { try { if (typeof haptic === "function") haptic(ms); } catch (_e) { /* none */ } };

  // --- Storage ----------------------------------------------------------
  // Everything the log keeps goes through LogStore.load() and .save(), so
  // where it lives can change without touching the rest of this file.
  //
  // REMOTE STUB. Today the log is localStorage on this device only, and
  // nothing in this file talks to a network. A remote copy would sit behind
  // these same two calls: save() also sends the state to a small server,
  // load() merges in what the server holds. That needs a server, and some
  // way to say whose log is whose without typing: an account, or a private
  // key made on the device and carried to another by link or QR code.
  const STORE_KEY = "tarot.cardlog.v1";
  const blank = () => ({ v: 1, pulls: [], daily: {} });
  let memory = null, saveFailed = false, keptUnreadable = false;
  const LogStore = {
    load() {
      if (saveFailed && memory) return memory;
      let raw = null;
      try { raw = window.localStorage.getItem(STORE_KEY); }
      catch (_e) { return memory || blank(); }           // storage blocked: this session only
      if (!raw) return memory || blank();
      try {
        const s = JSON.parse(raw);
        if (s && Array.isArray(s.pulls) && s.daily && typeof s.daily === "object") return s;
      } catch (_e) { /* unreadable */ }
      // Unreadable. Keep a copy aside rather than overwrite it on the next save.
      if (!keptUnreadable) {
        keptUnreadable = true;
        try { window.localStorage.setItem(STORE_KEY + ".unreadable-" + Date.now(), raw); } catch (_e) { /* full */ }
      }
      return memory || blank();
    },
    save(state) {
      memory = state;
      try { window.localStorage.setItem(STORE_KEY, JSON.stringify(state)); saveFailed = false; }
      catch (_e) { saveFailed = true; }                   // full or blocked: keep it in memory
    },
  };

  function validPull(p) {
    return !!p && typeof p.id === "string" && ID_RE.test(p.id) && typeof p.t === "number" &&
      typeof p.day === "string" && /^\d{4}-\d\d-\d\d$/.test(p.day) &&
      !!DECKS[p.deck] && KEY_RE.test(p.key);
  }

  const pad2 = (n) => String(n).padStart(2, "0");
  function dayKeyOf(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function dayLabel(k) {
    const [y, m, d] = k.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    const opts = { weekday: "long", day: "numeric", month: "long" };
    if (y !== new Date().getFullYear()) opts.year = "numeric";
    try { return date.toLocaleDateString(undefined, opts); } catch (_e) { return k; }
  }
  function timeLabel(t) {
    try { return new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
    catch (_e) { return ""; }
  }

  // --- Recording ----------------------------------------------------------
  // Called from drawCard the moment a drawn card turns face up. Reads the
  // stored log fresh each time, so a second open tab can't overwrite a
  // draw made in the first.
  function record(d) {
    if (!d || !KEY_RE.test(d.key)) return;
    const deck = DECKS[d.deck] ? d.deck
      : (typeof currentDeck === "string" && DECKS[currentDeck] ? currentDeck : "rw");
    const now = new Date();
    const state = LogStore.load();
    state.pulls.push({
      id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 7),
      t: now.getTime(), day: dayKeyOf(now), deck, key: d.key, rev: !!d.reversed, note: "",
    });
    LogStore.save(state);
  }
  window.onTarotDraw = function (d) {
    try { record(d); } catch (_e) { /* the log must never affect a draw */ }
  };

  function setDaily(id) {
    const state = LogStore.load();
    const p = state.pulls.find((x) => validPull(x) && x.id === id);
    if (!p) return false;
    state.daily[p.day] = id;
    LogStore.save(state);
    return true;
  }

  // Days newest first; each day's cards in the order they were drawn.
  function buildModel() {
    const state = LogStore.load();
    const byDay = new Map();
    for (const p of state.pulls) {
      if (!validPull(p)) continue;
      if (!byDay.has(p.day)) byDay.set(p.day, []);
      byDay.get(p.day).push(p);
    }
    return [...byDay.keys()].sort().reverse().map((day) => {
      const pulls = byDay.get(day).sort((a, b) => a.t - b.t);
      const chosen = state.daily[day];
      return { day, pulls, daily: pulls.find((p) => p.id === chosen) || pulls[0] };
    });
  }

  // --- Styles -----------------------------------------------------------
  // The grid's and the meanings' own vocabulary: black, Cormorant italic
  // for names, the system sans for small print, transform and opacity only
  // on anything that moves. The meanings view mirrors #info-overlay's rules
  // under its own id, so the real overlay is never touched.
  const SANS = '-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",system-ui,sans-serif';
  const SERIF = '"Cormorant Garamond","EB Garamond",Garamond,Georgia,serif';
  const SYMBOLS = '"Apple Symbols","Segoe UI Symbol","Noto Sans Symbols 2","Noto Sans Symbols","DejaVu Sans",serif';
  const css = `
#card-log{position:fixed;inset:0;z-index:250;background:#000;color:#ececec;overflow:hidden;
  font-family:${SANS};opacity:0;pointer-events:none;transition:opacity 420ms ${DEEP};touch-action:none;
  -webkit-touch-callout:none;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
#card-log.cl-in{opacity:1;pointer-events:auto}
#card-log img{-webkit-user-drag:none}
#card-log .cl-view{position:absolute;inset:0;z-index:1;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;
  touch-action:none;opacity:0;visibility:hidden;transition:opacity 260ms ${SOFT},visibility 0s linear 260ms}
#card-log .cl-view.cl-on{opacity:1;visibility:visible;transition:opacity 260ms ${SOFT},visibility 0s}
#card-log .cl-inner{max-width:600px;margin:0 auto;box-sizing:border-box;
  padding:calc(max(14px, env(safe-area-inset-top)) + 72px) 24px calc(env(safe-area-inset-bottom) + 80px)}
#card-log .cl-tabs{position:absolute;left:0;right:0;top:0;z-index:2;display:flex;justify-content:center;gap:34px;
  padding:max(14px, env(safe-area-inset-top)) 16px 20px;pointer-events:none;
  background:linear-gradient(to bottom,#000 60%,rgba(0,0,0,0))}
#card-log .cl-tab{pointer-events:auto;-webkit-appearance:none;appearance:none;border:0;background:transparent;margin:0;
  padding:10px 12px;font-family:${SYMBOLS};font-size:28px;line-height:1;color:rgba(244,243,238,.3);cursor:pointer;
  transition:color 300ms ${SOFT},text-shadow 300ms ${SOFT}}
#card-log .cl-tab.cl-on{color:#f4f3ee;text-shadow:0 0 14px rgba(244,243,238,.35)}
#card-log .cl-tab:focus{outline:none}
#card-log .cl-tab:focus-visible{outline:1px solid rgba(244,243,238,.4);outline-offset:4px}
#card-log .cl-row{cursor:pointer;transition:opacity 200ms linear,transform 300ms ${DEEP}}
#card-log .cl-row.cl-press{opacity:.62}
#card-log .cl-drow{padding:12px 0 16px}
#card-log .cl-date{font-family:${SERIF};font-style:italic;font-size:17px;line-height:1.3;color:rgba(236,236,236,.55)}
#card-log .cl-name{font-family:${SERIF};font-style:italic;font-weight:500;font-size:25px;line-height:1.2;color:#f4f3ee}
#card-log .cl-rev{font-weight:400;font-size:.68em;color:rgba(236,236,236,.5)}
#card-log .cl-day{margin:0 0 30px}
#card-log .cl-dayhead{margin:0 0 8px;font-family:${SERIF};font-style:italic;font-weight:500;font-size:24px;
  line-height:1.18;color:#f4f3ee}
#card-log .cl-arow{display:flex;align-items:baseline;gap:12px;padding:8px 0}
#card-log .cl-mark{flex:none;width:1.2em;font-family:${SYMBOLS};font-size:15px;color:#f4f3ee;visibility:hidden}
#card-log .cl-daily .cl-mark{visibility:visible}
#card-log .cl-time{flex:none;min-width:4.8em;font-size:13px;color:rgba(236,236,236,.42);font-variant-numeric:tabular-nums}
#card-log .cl-arow .cl-name{font-size:20px;font-weight:400;color:rgba(236,236,236,.58)}
#card-log .cl-arow.cl-daily .cl-name{font-weight:500;color:#f4f3ee}
@keyframes clChosen{0%{text-shadow:0 0 0 rgba(244,243,238,0)}35%{text-shadow:0 0 16px rgba(244,243,238,.55)}
  100%{text-shadow:0 0 0 rgba(244,243,238,0)}}
#card-log .cl-arow.cl-chosen .cl-name{animation:clChosen 900ms ${SOFT}}
#card-log .cl-backdrop{position:absolute;inset:0;z-index:3;background:#000;opacity:0;pointer-events:none;
  transition:opacity 520ms ${DEEP}}
#card-log .cl-fly{position:absolute;inset:0;z-index:4;width:100%;height:100%;display:none;object-fit:contain;
  transform-origin:50% 50%;pointer-events:none;will-change:transform,opacity;opacity:0}
#card-log .cl-fly.cl-live{display:block}
@keyframes clCharge{0%,100%{filter:brightness(1)}50%{filter:brightness(1.32)}}
#card-log .cl-fly.cl-charging{animation:clCharge 700ms ease-in-out infinite}
#card-log #cl-meaning{position:absolute;inset:0;z-index:5;box-sizing:border-box;
  padding:max(clamp(28px,7vh,72px),env(safe-area-inset-top)) max(clamp(22px,6vw,80px),env(safe-area-inset-right))
    max(clamp(28px,7vh,72px),calc(env(safe-area-inset-bottom) + 8px)) max(clamp(22px,6vw,80px),env(safe-area-inset-left));
  background:rgba(0,0,0,.78);opacity:0;pointer-events:none;transition:opacity 520ms ${DEEP};
  font-family:${SANS};color:#ececec;overflow-y:auto;touch-action:none;
  --head-size:clamp(25px,3.4vw,34px);--sub-size:clamp(14.5px,1.7vw,18px);--stanza-gap:clamp(28px,4.8vh,52px);
  --line-height:1.6;--columns:1;--col-gap:clamp(40px,6vw,72px);--measure:54ch}
#card-log #cl-meaning.open{opacity:1;pointer-events:auto}
#card-log #cl-meaning.open .info-stanza{opacity:1;transform:none}
#card-log #cl-meaning.animating .info-flow .sub{opacity:0;transform:translateY(4px);
  transition:opacity 700ms ${DEEP},transform 700ms ${DEEP}}
#card-log #cl-meaning.animating.open .info-flow .sub{opacity:1;transform:none}
#card-log .cl-note{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;
  box-sizing:border-box;padding:24px;background:rgba(0,0,0,.95);opacity:0;pointer-events:none;
  transition:opacity 420ms ${DEEP}}
#card-log .cl-note.cl-on{opacity:1;pointer-events:auto}
#card-log .cl-note-panel{width:min(420px,100%);display:flex;flex-direction:column;align-items:center;gap:8px;
  transform:translateY(10px);transition:transform 520ms ${DEEP}}
#card-log .cl-note.cl-on .cl-note-panel{transform:none}
#card-log .cl-note-card{height:min(34vh,240px);width:auto;border-radius:3px;margin-bottom:10px}
#card-log .cl-note-name{font-family:${SERIF};font-style:italic;font-weight:500;font-size:26px;line-height:1.2;
  color:#f4f3ee;text-align:center}
#card-log .cl-note-meta{font-family:${SERIF};font-style:italic;font-size:16px;color:rgba(236,236,236,.55);text-align:center}
#card-log .cl-note-field{align-self:stretch;min-height:110px;margin-top:16px;box-sizing:border-box;padding:12px 14px;
  border:1px solid rgba(244,243,238,.16);border-radius:4px;font-size:15px;line-height:1.55;color:rgba(236,236,236,.8)}
@media (max-width:520px) and (orientation:portrait){
  #card-log #cl-meaning{padding:max(clamp(20px,5vh,36px),env(safe-area-inset-top)) max(18px,env(safe-area-inset-right))
    max(clamp(20px,5vh,36px),calc(env(safe-area-inset-bottom) + 8px)) max(18px,env(safe-area-inset-left));--measure:100%}
}
@media (prefers-reduced-motion: reduce){
  #card-log,#card-log .cl-view,#card-log .cl-backdrop,#card-log #cl-meaning,#card-log .cl-note,
  #card-log .cl-note-panel{transition-duration:140ms!important}
  #card-log .cl-fly.cl-charging,#card-log .cl-arow.cl-chosen .cl-name{animation:none}
}`;

  function injectStyle() {
    if (document.getElementById("card-log-style")) return;
    const st = document.createElement("style");
    st.id = "card-log-style";
    st.textContent = css;
    document.head.appendChild(st);
  }

  // --- Strokes ------------------------------------------------------------
  // A straight two-finger slide along a diagonal. Nothing else in the app
  // reads like this: the zigzag needs side-to-side reversals while moving
  // DOWN, the circle needs most of a loop of turning, a pinch changes the
  // finger spacing, and share is three fingers. sx/sy give the direction:
  // (+1,-1) is lower-left to upper-right, (-1,+1) the way back.
  const midOf = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
  const gapOf = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);

  function isStroke(g, sx, sy) {
    const p = g.path;
    if (p.length < 4) return false;
    const a = p[0], b = p[p.length - 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (sx * dx < STROKE_MIN || sy * dy < STROKE_MIN) return false;
    const slope = Math.abs(dy) / Math.abs(dx);
    if (slope < 0.36 || slope > 2.75) return false;            // diagonal: 20 to 70 degrees
    let len = 0;
    for (let i = 1; i < p.length; i++) len += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
    if (len > 1.45 * Math.hypot(dx, dy)) return false;         // a slide, not a loop or a zigzag
    const r = g.d0 > 0 ? g.d1 / g.d0 : 1;
    return r > 0.72 && r < 1.38;                               // a slide, not a pinch
  }

  function canOpen() {
    if (cl) return false;
    if (document.getElementById("deck-grid")) return false;
    if (typeof infoOverlayOpen !== "undefined" && infoOverlayOpen) return false;
    if (typeof drawing !== "undefined" && drawing) return false;
    if (typeof deckSwitching !== "undefined" && deckSwitching) return false;
    return true;
  }

  // Opening, on the card screen. Passive and capture-phase: it only watches.
  let og = null;
  document.addEventListener("touchstart", (e) => {
    if (!e.touches || e.touches.length !== 2 || !canOpen()) { og = null; return; }
    const a = e.touches[0], b = e.touches[1];
    og = { path: [midOf(a, b)], d0: gapOf(a, b), d1: gapOf(a, b) };
  }, { capture: true, passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!og || !e.touches || e.touches.length !== 2) return;
    const a = e.touches[0], b = e.touches[1];
    og.path.push(midOf(a, b));
    og.d1 = gapOf(a, b);
  }, { capture: true, passive: true });
  const openStrokeEnd = (e) => {
    if (!og) return;
    if (e.touches && e.touches.length >= 2) return;
    const g = og;
    og = null;
    if (e.type === "touchcancel" || !canOpen() || !isStroke(g, +1, -1)) return;
    // Runs before the card's own two-finger handler (capture phase), so a
    // Thoth zoom preview the stroke may have started is gone by the time
    // that handler looks; with nothing else matching, it then does nothing.
    try { if (typeof cancelZoom === "function") cancelZoom(); } catch (_e) { /* none */ }
    openLog();
  };
  document.addEventListener("touchend", openStrokeEnd, { capture: true, passive: true });
  document.addEventListener("touchcancel", openStrokeEnd, { capture: true, passive: true });

  // Desktop. Window capture, so it runs before Randomizer.js's key handler.
  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (cl) {
      if (k === "l" || k === "L") closeLog();
      else if (k === "Escape") stepBack();
      // The deck keys must not switch the deck under the log.
      else if (!["ArrowLeft", "ArrowRight", "d", "D", "1", "2", "3"].includes(k)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if ((k === "l" || k === "L") && canOpen()) {
      e.preventDefault();
      openLog();
    }
  }, true);

  // --- The log ------------------------------------------------------------
  let cl = null;      // the open log, or null

  const mk = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };

  function nameNode(p) {
    const s = mk("span", "cl-name");
    s.textContent = cardDisplayName(p.key, p.deck);
    if (p.rev) { const r = mk("span", "cl-rev"); r.textContent = " reversed"; s.appendChild(r); }
    return s;
  }

  function renderLists(c) {
    const model = buildModel();
    c.byId = new Map();
    for (const d of model) for (const p of d.pulls) c.byId.set(p.id, p);
    const keepD = c.dailyView.scrollTop, keepA = c.allView.scrollTop;

    c.dailyInner.textContent = "";
    for (const d of model) {
      const row = mk("div", "cl-row cl-drow");
      row.dataset.id = d.daily.id;
      const date = mk("div", "cl-date");
      date.textContent = dayLabel(d.day);
      row.append(date, nameNode(d.daily));
      c.dailyInner.appendChild(row);
    }

    c.allInner.textContent = "";
    for (const d of model) {
      const sec = mk("section", "cl-day");
      const h = mk("h2", "cl-dayhead");
      h.textContent = dayLabel(d.day);
      sec.appendChild(h);
      for (const p of d.pulls) {
        const row = mk("div", "cl-row cl-arow" + (p === d.daily ? " cl-daily" : ""));
        row.dataset.id = p.id;
        const mark = mk("span", "cl-mark");
        mark.textContent = GLYPH_DAILY;
        const time = mk("span", "cl-time");
        time.textContent = timeLabel(p.t);
        row.append(mark, time, nameNode(p));
        sec.appendChild(row);
      }
      c.allInner.appendChild(sec);
    }
    c.dailyView.scrollTop = keepD;
    c.allView.scrollTop = keepA;
  }

  function setTab(name) {
    if (!cl || (name !== "daily" && name !== "all")) return;
    cl.tab = name;
    cl.dailyView.classList.toggle("cl-on", name === "daily");
    cl.allView.classList.toggle("cl-on", name === "all");
    cl.tabs.daily.classList.toggle("cl-on", name === "daily");
    cl.tabs.all.classList.toggle("cl-on", name === "all");
  }

  // While the log is open the share gesture must not send the card lying
  // underneath it, which is not on screen. An empty override (the same
  // shareOverride hook the grid uses) makes swipe-and-tap send nothing.
  function claimShare(c) {
    const o = { up: null, down: null };
    try { shareOverride = o; c.override = o; } catch (_e) { /* no hook */ }
  }
  function releaseShare(c) {
    try { if (shareOverride === c.override) shareOverride = null; } catch (_e) { /* no hook */ }
  }

  function openLog() {
    if (cl || !canOpen()) return;
    injectStyle();
    const root = mk("div");
    root.id = "card-log";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "Card log");
    const dailyView = mk("div", "cl-view"), dailyInner = mk("div", "cl-inner");
    dailyView.appendChild(dailyInner);
    const allView = mk("div", "cl-view"), allInner = mk("div", "cl-inner");
    allView.appendChild(allInner);
    const tabs = mk("div", "cl-tabs");
    const tab = (glyph, label, name) => {
      const b = mk("button", "cl-tab");
      b.type = "button";
      b.textContent = glyph;
      b.dataset.tab = name;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => setTab(name));   // keyboard; taps are handled below
      return b;
    };
    const tD = tab(GLYPH_DAILY, "Daily cards", "daily"), tA = tab(GLYPH_ALL, "All cards", "all");
    tabs.append(tD, tA);
    const backdrop = mk("div", "cl-backdrop");
    const fly = mk("img", "cl-fly");
    fly.alt = "";
    fly.draggable = false;
    const meaning = mk("div");
    meaning.id = "cl-meaning";
    const note = mk("div", "cl-note");
    root.append(dailyView, allView, tabs, backdrop, fly, meaning, note);

    cl = { root, dailyView, allView, dailyInner, allInner, tabs: { daily: tD, all: tA }, tab: "daily",
           backdrop, fly, meaning, note, mode: "list", timers: [], byId: new Map(), ptr: null,
           glide: null, tf: null, cardPull: null, cardRow: null, flyAspect: ASPECT.rw,
           override: null, closing: false };
    renderLists(cl);
    setTab("daily");
    wire(cl);
    document.body.appendChild(root);
    claimShare(cl);
    void root.offsetHeight;
    root.classList.add("cl-in");
    buzz(10);
  }

  function closeLog() {
    if (!cl || cl.closing) return;
    const c = cl;
    c.closing = true;
    cl = null;
    abortPtr(c);
    stopGlide(c);
    c.timers.forEach(clearTimeout);
    releaseShare(c);
    c.root.classList.remove("cl-in");
    buzz(6);
    // Same guard the card's own gestures use, so nothing that follows the
    // close can also draw or set the card down.
    try { suppressClicksUntil = performance.now() + 500; } catch (_e) { /* none */ }
    setTimeout(() => { c.root.remove(); }, reduceMotion ? 160 : 440);
  }

  function stepBack() {
    if (!cl) return;
    if (cl.mode === "note") closeNote();
    else if (cl.mode === "meaning") closeMeaning();
    else if (cl.mode === "card") closeCard();
    else if (cl.mode === "list") closeLog();
  }

  // --- A card rising from its line, as in the grid --------------------------
  function rowRect(c, row) {
    if (!row || !row.isConnected) return null;
    const r = row.getBoundingClientRect(), rr = c.root.getBoundingClientRect();
    const h = Math.max(34, Math.min(64, r.height * 1.25)), w = h * c.flyAspect;
    const cx = r.left + r.width / 2 - rr.left, cy = r.top + r.height / 2 - rr.top;
    return { l: cx - w / 2, t: cy - h / 2, w, h };
  }

  function placeFly(c, rect, rot, transition, opacity) {
    const W = c.root.clientWidth, H = c.root.clientHeight, a = c.flyAspect;
    let tf = "translate3d(0px,0px,0px) scale(1,1) rotate(" + rot + "deg)";
    if (rect && W && H) {
      const cw = Math.min(W, H * a), ch = cw / a;
      const dx = rect.l + rect.w / 2 - W / 2, dy = rect.t + rect.h / 2 - H / 2;
      tf = "translate3d(" + dx + "px," + dy + "px,0px) scale(" + rect.w / cw + "," + rect.h / ch +
           ") rotate(" + rot + "deg)";
    }
    c.fly.style.transition = transition === "none" ? "none"
      : "transform " + transition + ", opacity " + transition + ", filter 700ms " + DEEP;
    c.fly.style.transform = tf;
    c.fly.style.opacity = String(opacity);
  }

  function openCard(id, row) {
    const c = cl;
    const p = c && c.byId.get(id);
    if (!p) return;
    c.mode = "card";
    c.cardPull = p;
    c.cardRow = row;
    c.flyAspect = ASPECT[p.deck] || ASPECT.rw;
    const rot = p.rev ? 180 : 0;
    c.fly.src = "thumbs/" + p.deck + "/" + p.key + ".jpg";
    c.fly.alt = cardDisplayName(p.key, p.deck) + (p.rev ? " (reversed)" : "");
    c.fly.style.filter = CLEAR;
    placeFly(c, rowRect(c, row), rot, "none", 0);
    c.fly.classList.add("cl-live");
    void c.fly.offsetHeight;
    placeFly(c, null, rot, reduceMotion ? "160ms linear" : "620ms " + DEEP, 1);
    c.backdrop.style.opacity = "1";
    buzz(6);
    // The thumbnail flies; the full picture takes over once it has decoded.
    const full = new Image();
    full.src = DECKS[p.deck].cardSrc(p.key, "artfill");
    (full.decode ? full.decode() : Promise.resolve()).then(() => {
      if (cl === c && c.cardPull === p) c.fly.src = full.src;
    }).catch(() => { /* the thumbnail stays */ });
  }

  function closeCard() {
    const c = cl;
    if (!c || !c.cardPull) return;
    const p = c.cardPull;
    c.mode = "busy";
    c.fly.classList.remove("cl-charging");
    placeFly(c, rowRect(c, c.cardRow), p.rev ? 180 : 0, reduceMotion ? "140ms linear" : "460ms " + FIRM, 0);
    c.backdrop.style.opacity = "0";
    c.timers.push(setTimeout(() => {
      if (cl !== c) return;
      c.fly.classList.remove("cl-live");
      c.cardPull = null;
      c.cardRow = null;
      c.mode = "list";
    }, reduceMotion ? 160 : 470));
  }

  // --- Meanings, in the card screen's own style ---------------------------
  // Rendered by Randomizer.js's renderInfoOverlay into this log's own
  // container. The real #info-overlay is never opened or touched, so the
  // card screen's meanings, the grid's hold and the share are unaffected.
  function openMeaning() {
    const c = cl;
    const p = c && c.cardPull;
    if (!p) return;
    c.mode = "meaning";
    c.fly.classList.remove("cl-charging");
    c.fly.style.transition = "filter 700ms " + DEEP;
    c.fly.style.filter = MUTED;
    let actions = null;
    try {
      // The card screen's rule: reversed data when the card was drawn
      // reversed and that data exists, otherwise upright.
      const rev = p.rev ? DECKS[p.deck].reversed() : null;
      const data = rev || DECKS[p.deck].upright();
      actions = (data && data[p.key]) || null;
    } catch (_e) { actions = null; }
    renderInfoOverlay(c.meaning, actions);
    c.meaning.scrollTop = 0;
    void c.meaning.offsetHeight;
    requestAnimationFrame(() => { if (cl === c && c.mode === "meaning") c.meaning.classList.add("open"); });
    buzz(12);
  }

  function closeMeaning() {
    const c = cl;
    if (!c) return;
    c.meaning.classList.remove("open");
    c.fly.style.transition = "filter 700ms " + DEEP;
    c.fly.style.filter = CLEAR;
    c.mode = "card";
  }

  // --- Notes (a stub) -----------------------------------------------------
  // Shows what the card is and a reserved space where its note will go.
  // Nothing can be typed yet, by design: there is no keyboard entry anywhere
  // in the app. Each record already carries an empty `note` field, so
  // writing one later needs only a way in, and this panel to show it.
  function openNote(id) {
    const c = cl;
    const p = c && c.byId.get(id);
    if (!p) return;
    c.mode = "note";
    c.note.textContent = "";
    const panel = mk("div", "cl-note-panel");
    const pic = mk("img", "cl-note-card");
    pic.src = "thumbs/" + p.deck + "/" + p.key + ".jpg";
    pic.alt = "";
    pic.draggable = false;
    if (p.rev) pic.style.transform = "rotate(180deg)";
    const name = mk("div", "cl-note-name");
    name.appendChild(nameNode(p));
    const meta = mk("div", "cl-note-meta");
    meta.textContent = [DECK_NAMES[p.deck], dayLabel(p.day), timeLabel(p.t)].filter(Boolean).join(" · ");
    const field = mk("div", "cl-note-field");
    if (typeof p.note === "string" && p.note) field.textContent = p.note;
    panel.append(pic, name, meta, field);
    c.note.appendChild(panel);
    void c.note.offsetHeight;
    c.note.classList.add("cl-on");
    buzz(6);
  }

  function closeNote() {
    const c = cl;
    if (!c) return;
    c.note.classList.remove("cl-on");
    c.mode = "list";
  }

  // --- Touch and pointer ----------------------------------------------------
  // One finger (or a mouse): tap, hold, sideways swipe on a line, and
  // dragging to scroll. Scrolling is done here rather than natively, as on
  // the grid and the meanings: the log carries touch-action:none so iOS can
  // never claim the two-finger close stroke for its own scroller.
  function wire(c) {
    const r = c.root;
    r.addEventListener("contextmenu", (e) => e.preventDefault());
    r.addEventListener("pointerdown", (e) => onDown(c, e));
    r.addEventListener("pointermove", (e) => onMove(c, e));
    r.addEventListener("pointerup", (e) => onUp(c, e));
    r.addEventListener("pointercancel", () => abortPtr(c));
    r.addEventListener("touchstart", (e) => tfStart(c, e), { passive: true });
    r.addEventListener("touchmove", (e) => tfMove(c, e), { passive: true });
    r.addEventListener("touchend", (e) => tfEnd(c, e), { passive: true });
    r.addEventListener("touchcancel", (e) => tfEnd(c, e), { passive: true });
  }

  function clearTimers(p) {
    if (p.hold) { clearTimeout(p.hold); p.hold = null; }
    if (p.charge) { clearTimeout(p.charge); p.charge = null; }
  }

  function springRow(row) {
    if (!row) return;
    row.style.transition = "";
    row.style.transform = "";
  }

  function abortPtr(c) {
    const p = c.ptr;
    if (!p) return;
    c.ptr = null;
    clearTimers(p);
    if (p.row) { p.row.classList.remove("cl-press"); springRow(p.row); }
    if (p.charged) c.fly.classList.remove("cl-charging");
  }

  function onDown(c, e) {
    if (cl !== c || c.closing) return;
    if (!e.isPrimary) { abortPtr(c); return; }      // a second finger: no tap, hold or swipe
    if (e.button > 0) return;
    stopGlide(c);
    const t = e.target && e.target.closest ? e.target : null;
    const now = performance.now();
    const p = c.ptr = {
      id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY,
      axis: null, held: false, charged: false, hold: null, charge: null,
      row: null, tab: null, scroller: null, startTop: 0,
      lastY: e.clientY, lastT: now, vel: 0,
    };
    if (c.mode === "list") {
      p.tab = t ? t.closest(".cl-tab") : null;
      p.row = (!p.tab && t) ? t.closest(".cl-row") : null;
      if (p.row && !ID_RE.test(p.row.dataset.id || "")) p.row = null;
      p.scroller = c.tab === "all" ? c.allView : c.dailyView;
      p.startTop = p.scroller.scrollTop;
      if (p.row) p.row.classList.add("cl-press");
      if (p.row && c.tab === "all") p.hold = setTimeout(() => holdFired(c, p), DAILY_HOLD_MS);
    } else if (c.mode === "card") {
      p.charge = setTimeout(() => {
        p.charge = null;
        if (c.ptr !== p || c.mode !== "card") return;
        p.charged = true;
        c.fly.classList.add("cl-charging");
        buzz(4);
      }, CHARGE_MS);
      p.hold = setTimeout(() => holdFired(c, p), COMMIT_MS);
    } else if (c.mode === "meaning") {
      p.scroller = c.meaning;
      p.startTop = c.meaning.scrollTop;
    }
  }

  function onMove(c, e) {
    const p = c.ptr;
    if (!p || e.pointerId !== p.id) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.axis) {
      const slop = p.type === "mouse" ? SLOP_MOUSE : SLOP_TOUCH;
      if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
      clearTimers(p);
      if (p.charged) { c.fly.classList.remove("cl-charging"); }
      if (p.row) p.row.classList.remove("cl-press");
      if (p.row && Math.abs(dx) > Math.abs(dy)) p.axis = "x";
      else if (p.scroller) p.axis = "y";
      else p.axis = "none";
    }
    if (p.axis === "y" && p.type !== "mouse") {
      p.scroller.scrollTop = p.startTop - dy;
      const now = performance.now(), span = Math.max(1, now - p.lastT);
      const v = ((p.lastY - e.clientY) / span) * 1000;
      p.vel = p.vel ? p.vel * 0.6 + v * 0.4 : v;
      p.lastY = e.clientY;
      p.lastT = now;
    } else if (p.axis === "x") {
      const off = Math.max(-44, Math.min(44, dx * 0.4));
      p.row.style.transition = "none";
      p.row.style.transform = "translateX(" + off.toFixed(1) + "px)";
    }
  }

  function onUp(c, e) {
    const p = c.ptr;
    if (!p || e.pointerId !== p.id) return;
    c.ptr = null;
    clearTimers(p);
    if (p.row) { p.row.classList.remove("cl-press"); springRow(p.row); }
    if (p.charged) c.fly.classList.remove("cl-charging");
    if (cl !== c || p.held) return;                  // the hold already acted
    if (p.axis === "x") {
      if (Math.abs(e.clientX - p.x) >= SWIPE_MIN) openNote(p.row.dataset.id);
      return;
    }
    if (p.axis === "y") {
      if (p.type !== "mouse" && performance.now() - p.lastT < 120) glide(c, p.scroller, p.vel);
      return;
    }
    if (p.axis || p.charged) return;                 // moved, or let go mid-charge: no tap
    if (c.mode === "list") {
      if (p.tab) setTab(p.tab.dataset.tab);
      else if (p.row) openCard(p.row.dataset.id, p.row);
    } else if (c.mode === "card") closeCard();
    else if (c.mode === "meaning") closeMeaning();
    else if (c.mode === "note") closeNote();
  }

  function holdFired(c, p) {
    p.hold = null;
    if (cl !== c || c.ptr !== p) return;
    p.held = true;
    if (c.mode === "list" && p.row && c.tab === "all") {
      const id = p.row.dataset.id;
      p.row.classList.remove("cl-press");
      if (setDaily(id)) {
        buzz(12);
        renderLists(c);
        const chosen = c.allView.querySelector('.cl-row[data-id="' + id + '"]');
        if (chosen) chosen.classList.add("cl-chosen");
      }
    } else if (c.mode === "card") {
      openMeaning();
    }
  }

  function glide(c, sc, v) {
    stopGlide(c);
    if (!v || Math.abs(v) < 60) return;
    let last = performance.now();
    const step = (now) => {
      if (cl !== c) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const before = sc.scrollTop;
      sc.scrollTop = before + v * dt;
      v *= Math.pow(0.94, dt * 60);
      if (sc.scrollTop === before || Math.abs(v) < 20) { c.glide = null; return; }
      c.glide = requestAnimationFrame(step);
    };
    c.glide = requestAnimationFrame(step);
  }
  function stopGlide(c) {
    if (c.glide) { cancelAnimationFrame(c.glide); c.glide = null; }
  }

  // Two fingers inside the log: the close stroke.
  function tfStart(c, e) {
    if (cl !== c || c.closing) return;
    if (!e.touches || e.touches.length !== 2) { c.tf = null; return; }
    abortPtr(c);
    const a = e.touches[0], b = e.touches[1];
    c.tf = { path: [midOf(a, b)], d0: gapOf(a, b), d1: gapOf(a, b) };
  }
  function tfMove(c, e) {
    if (!c.tf || !e.touches || e.touches.length !== 2) return;
    const a = e.touches[0], b = e.touches[1];
    c.tf.path.push(midOf(a, b));
    c.tf.d1 = gapOf(a, b);
  }
  function tfEnd(c, e) {
    if (!c.tf) return;
    if (e.touches && e.touches.length >= 2) return;
    const g = c.tf;
    c.tf = null;
    if (e.type === "touchcancel" || cl !== c) return;
    if (isStroke(g, -1, +1)) closeLog();
  }
})();
