/* game-logic.js — everything about a round that is not the DOM.
 *
 * Kept separate so it can be run headless by game-logic.test.mjs, which is a publish
 * gate: a game that silently asks the same building twice, or offers four names none of
 * which is right, is broken in a way a screenshot does not show.
 *
 * Geometry convention, fixed by build.py: `p` is a flat [x0,y0,x1,y1,…] ring in metres
 * east/north of the campus bounding box's south-west corner. North is up and stays up —
 * orientation is a real cue and rotating it away would make the game harder by hiding
 * information rather than by asking more.
 */
(function (root) {
  "use strict";

  /** mulberry32 — a small, seedable PRNG. The daily puzzle has to be the same puzzle
   *  for everyone who opens it, and a test cannot assert anything about Math.random. */
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** "2026-10-26" -> a stable 32-bit seed (FNV-1a). */
  function seedFor(dayString) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < dayString.length; i++) {
      h ^= dayString.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /** The campus day, in Stanford's zone — not the viewer's. A phone in another
   *  time zone must get the same daily puzzle as a phone on the Quad (campus-clock). */
  function campusDay(now) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now || new Date());
  }

  function bbox(p) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < x0) x0 = p[i];
      if (p[i] > x1) x1 = p[i];
      if (p[i + 1] < y0) y0 = p[i + 1];
      if (p[i + 1] > y1) y1 = p[i + 1];
    }
    return { x0: x0, y0: y0, x1: x1, y1: y1, w: x1 - x0, h: y1 - y0 };
  }

  /** Fit a ring into a box, preserving aspect and flipping y (SVG grows downward,
   *  metres north grow upward — getting this wrong mirrors every building). */
  function pathFor(p, boxW, boxH, pad) {
    pad = pad == null ? 8 : pad;
    const b = bbox(p);
    const s = Math.min((boxW - 2 * pad) / (b.w || 1), (boxH - 2 * pad) / (b.h || 1));
    const ox = (boxW - b.w * s) / 2, oy = (boxH - b.h * s) / 2;
    let d = "";
    for (let i = 0; i < p.length; i += 2) {
      const x = ox + (p[i] - b.x0) * s;
      const y = boxH - oy - (p[i + 1] - b.y0) * s;
      d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    }
    return { d: d + "Z", scale: s, box: b };
  }

  /** A miss, drawn side by side: the building the player picked and the answer, each
   *  centred in its own boxW x boxH box but at ONE scale, the larger of the two setting it.
   *  Fitting each to its own box would draw a 600 m2 shed as big as Green Library, and size
   *  is half of what the player confused. Returns both paths, the shared px-per-metre and a
   *  scale bar for it. */
  function pairFor(a, b, boxW, boxH, pad) {
    pad = pad == null ? 6 : pad;
    const s = Math.min(pathFor(a.p, boxW, boxH, pad).scale, pathFor(b.p, boxW, boxH, pad).scale);
    const one = function (p) {
      const bb = bbox(p), ox = (boxW - bb.w * s) / 2, oy = (boxH - bb.h * s) / 2;
      let d = "";
      for (let i = 0; i < p.length; i += 2) {
        d += (i ? "L" : "M") + (ox + (p[i] - bb.x0) * s).toFixed(1) + " " +
          (boxH - oy - (p[i + 1] - bb.y0) * s).toFixed(1);
      }
      return d + "Z";
    };
    return { a: one(a.p), b: one(b.p), scale: s, bar: scaleBar(s, boxW) };
  }

  const BARS = [5, 10, 20, 25, 50, 100, 200, 500];

  /** A scale bar is the difference between "an L-shaped thing" and "a 90 m L-shaped
   *  thing". Pick the nice round length nearest a quarter of the drawing. */
  function scaleBar(pxPerMetre, boxW) {
    const want = (boxW * 0.25) / pxPerMetre;
    let best = BARS[0];
    for (const m of BARS) if (Math.abs(m - want) < Math.abs(best - want)) best = m;
    return { metres: best, px: best * pxPerMetre };
  }

  /** The family a name belongs to: "Studio 5" and "Studio 1" are one, and so are the
   *  four "Escondido Village, EVGR Bldg A..D". It matters because the player is shown a
   *  shape and four names — offer two names from one family and the round stops being
   *  answerable from the drawing, since nothing on screen says which sibling it is.
   *  A trailing index (number, single letter, "Bldg C") or compass word is the marker. */
  function family(name) {
    return String(name).toLowerCase()
      .replace(/[\s,]+(?:bldg\.?|building)?\s*(?:[0-9]+[a-z]?|[a-z]|east|west|north|south)$/i, "")
      .trim() || String(name).toLowerCase();
  }

  function shape(b) {
    const g = bbox(b.p);
    const long = Math.max(g.w, g.h), short = Math.min(g.w, g.h);
    return { aspect: long / (short || 1), verts: b.p.length / 2, area: b.a, fill: b.f };
  }

  /** Two buildings whose outlines are the same outline. The player is shown one shape
   *  and four names; if a distractor's footprint is indistinguishable from the answer's,
   *  two of the four names are defensible and the round cannot be won on evidence. */
  function tooSimilar(a, b) {
    const x = shape(a), y = shape(b);
    return x.verts === y.verts &&
      Math.abs(x.aspect - y.aspect) / Math.max(x.aspect, y.aspect) < 0.02 &&
      Math.abs(x.area - y.area) / Math.max(x.area, y.area) < 0.05 &&
      Math.abs(x.fill - y.fill) < 0.02;
  }

  /** Wrong names, chosen from buildings of a similar size so that the scale bar
   *  narrows the field without handing over the answer. */
  function distractors(answer, all, rnd, k) {
    const near = all
      .filter(function (b) {
        return b.n !== answer.n && !tooSimilar(b, answer) &&
          family(b.n) !== family(answer.n);
      })
      .map(function (b) {
        return { b: b, d: Math.abs(Math.log(b.a || 1) - Math.log(answer.a || 1)) };
      })
      .sort(function (p, q) { return p.d - q.d || (p.b.n < q.b.n ? -1 : 1); })
      .slice(0, 30)
      .map(function (e) { return e.b; });
    const out = [];
    const pool = near.slice();
    while (out.length < k && pool.length) {
      out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    }
    return out;
  }

  function shuffled(list, rnd) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /** n rounds, deterministic in `seed`. Answers are drawn only from the playable pool
   *  (q=1: >= 8 vertices, bbox fill < 0.92, >= 600 m^2 — measured in build.py); wrong
   *  names may be any named building, so "it looks distinctive" is never itself a tell. */
  function pickRounds(all, seed, n, choices, landmarks) {
    n = n || 10;
    choices = choices || 4;
    landmarks = landmarks == null ? 4 : landmarks;
    const rnd = rng(seed);
    const playable = all.filter(function (b) { return b.q === 1; });
    if (playable.length < n) throw new Error("not enough playable outlines: " + playable.length);
    /* Guarantee a few buildings somebody outside OSM thought notable (w=1), so a day is
       winnable by knowing the campus and not only by matching shapes. Then shuffle the
       whole ten, or the known ones would always be rounds 1-4. */
    const marks = shuffled(playable.filter(function (b) { return b.w === 1; }), rnd);
    const rest = shuffled(playable.filter(function (b) { return b.w !== 1; }), rnd);
    const want = Math.min(landmarks, marks.length, n);
    const chosen = shuffled(marks.slice(0, want).concat(rest.slice(0, n - want)), rnd);
    const pool = chosen.length === n ? chosen : shuffled(playable, rnd).slice(0, n);
    return roundsFor(pool, all, rnd, choices);
  }

  /** One round per answer, in the order given, wrong names drawn from `all` by the same
   *  rules as the daily (similar size, no twin footprint, no sibling name). */
  function roundsFor(answers, all, rnd, choices) {
    return answers.map(function (answer) {
      const names = shuffled(
        [answer].concat(distractors(answer, all, rnd, (choices || 4) - 1)), rnd
      ).map(function (b) { return b.n; });
      return { answer: answer, choices: names, correct: names.indexOf(answer.n) };
    });
  }

  function score(picked, rounds) {
    let right = 0;
    for (let i = 0; i < rounds.length; i++) {
      if (picked[i] != null && picked[i] === rounds[i].correct) right++;
    }
    return { right: right, total: rounds.length };
  }

  /** The copyable result. No board, no spoilers: squares only, like the puzzle games
   *  this borrows the idea from, so pasting it cannot give the day away. */
  function shareText(picked, rounds, day) {
    return shareEntry(entryFor(picked, rounds), day);
  }

  /** The same text from a stored day — what a reloaded end screen copies. */
  function shareEntry(e, day) {
    const squares = e.n.map(function (n, i) {
      return e.c[i] != null && e.c[i] === n ? "\u{1F7E9}" : "\u{2B1C}";
    }).join("");
    return "Stanford Outlines " + day + "  " + rightCount(e) + "/" + e.n.length + "\n" +
      squares + "\nhttps://matmat202.github.io/stanford-outlines/";
  }

  /* ---- the daily record ----------------------------------------------------
   * A daily puzzle that forgets you played it is not a daily puzzle: a reload handed
   * back round 1, so today's ten could be replayed until perfect, and nothing knew a
   * streak existed. What is kept per campus day is the ten ANSWER NAMES and what was
   * chosen, by name — not indices into a round list. buildings.json is rebuilt on
   * republish, and if today's rounds come out different after that, a stored index
   * would silently point at another building; a stored name cannot. */

  const KEY = "outlines.v1";

  /** One day's entry from a game in progress: n = the answers, c = the names chosen
   *  (null where not yet answered). */
  function entryFor(picked, rounds) {
    return {
      n: rounds.map(function (r) { return r.answer.n; }),
      c: rounds.map(function (r, i) { return picked[i] == null ? null : r.choices[picked[i]]; }),
    };
  }

  function complete(e) {
    return !!e && Array.isArray(e.c) && e.c.length > 0 && e.c.every(function (x) { return x != null; });
  }

  function rightCount(e) {
    let k = 0;
    for (let i = 0; i < e.n.length; i++) if (e.c[i] != null && e.c[i] === e.n[i]) k++;
    return k;
  }

  /** A stored record, from whatever localStorage held: junk, an old shape, or nothing
   *  all read as an empty history rather than throwing the game away on load. */
  function parseHistory(raw) {
    let h = null;
    try { h = JSON.parse(raw); } catch (e) { h = null; }
    if (!h || typeof h !== "object" || !h.days || typeof h.days !== "object" || Array.isArray(h.days)) {
      return { days: {} };
    }
    const days = {};
    Object.keys(h.days).forEach(function (d) {
      const e = h.days[d];
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && e && Array.isArray(e.n) && Array.isArray(e.c) &&
          e.n.length === e.c.length && e.n.length > 0) days[d] = { n: e.n, c: e.c };
    });
    return { days: days };
  }

  /** Record progress on `day`. A finished day is never overwritten: the first full game
   *  is the day's result, so replaying after a reload cannot improve it. Returns a new
   *  history; the old one is not mutated. */
  function record(hist, day, entry) {
    const days = Object.assign({}, hist.days);
    if (!complete(days[day])) days[day] = { n: entry.n.slice(), c: entry.c.slice() };
    return { days: days };
  }

  /** What to do with today's rounds given a stored entry: picked indices to resume
   *  from, or null when the entry is for a different ten (data changed) or absent. */
  function resume(entry, rounds) {
    if (!entry || entry.n.length !== rounds.length) return null;
    for (let i = 0; i < rounds.length; i++) if (entry.n[i] !== rounds[i].answer.n) return null;
    const picked = [];
    for (let i = 0; i < rounds.length; i++) {
      if (entry.c[i] == null) { picked.push(null); continue; }
      const k = rounds[i].choices.indexOf(entry.c[i]);
      if (k < 0) return null;
      picked.push(k);
    }
    /* Answers are given in order, so a gap before a later answer is a corrupt entry. */
    const first = picked.indexOf(null);
    if (first >= 0 && picked.slice(first).some(function (x) { return x != null; })) return null;
    return picked;
  }

  /** "2026-10-26" -> "2026-10-25", by calendar, in UTC so no DST hour can skip a day. */
  function prevDay(d) {
    const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - 86400000;
    return new Date(t).toISOString().slice(0, 10);
  }

  /** played, current streak, best streak, and how many days scored each 0..n. A streak
   *  is consecutive campus days with a finished game; it is still alive today if
   *  yesterday was played and today is not yet, because the day is not over. */
  function stats(hist, today) {
    const done = Object.keys(hist.days).filter(function (d) { return complete(hist.days[d]); }).sort();
    const set = new Set(done);
    let size = 0;
    done.forEach(function (d) { size = Math.max(size, hist.days[d].n.length); });
    const dist = new Array(Math.max(size, 10) + 1).fill(0);
    done.forEach(function (d) { dist[rightCount(hist.days[d])]++; });
    let best = 0, run = 0, prev = null;
    done.forEach(function (d) {
      run = prev !== null && prevDay(d) === prev ? run + 1 : 1;
      if (run > best) best = run;
      prev = d;
    });
    let streak = 0;
    let d = set.has(today) ? today : prevDay(today);
    while (set.has(d)) { streak++; d = prevDay(d); }
    return { played: done.length, streak: streak, best: best, dist: dist };
  }


  /* ---- misses: practise what you got wrong ------------------------------------
   * A building missed in the daily comes back a median 8 days later (p90 35, measured
   * over 365 seeded days), so the daily alone never tells you whether you learned it.
   * A miss stays open until that building is answered right — on a later daily, or in
   * a misses round. Fixes are a second record, by name and campus day, so a miss on a
   * day after the fix reopens it. */

  const FIXED_KEY = "outlines.fixed.v1";

  /** {name: "YYYY-MM-DD"} from whatever localStorage held; junk reads as empty. */
  function parseFixed(raw) {
    let h = null;
    try { h = JSON.parse(raw); } catch (e) { h = null; }
    const out = {};
    if (!h || typeof h !== "object" || Array.isArray(h)) return out;
    Object.keys(h).forEach(function (n) {
      if (typeof h[n] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h[n])) out[n] = h[n];
    });
    return out;
  }

  /** Mark the names answered right in a misses round as fixed on `day`. New object. */
  function fix(fixed, names, day) {
    const out = Object.assign({}, fixed);
    names.forEach(function (n) { if (!out[n] || out[n] < day) out[n] = day; });
    return out;
  }

  /** The open misses, newest miss first, as building records still in `all`'s playable
   *  pool (a rebuild can drop a building; its miss is then unaskable, not an error).
   *  A day's unanswered rounds are not misses — the game was just not finished. */
  function misses(hist, fixed, all) {
    const lastMiss = {}, lastRight = {};
    Object.keys(hist.days).sort().forEach(function (d) {
      const e = hist.days[d];
      e.n.forEach(function (n, i) {
        if (e.c[i] == null) return;
        if (e.c[i] === n) lastRight[n] = d; else lastMiss[n] = d;
      });
    });
    const by = {};
    all.forEach(function (b) { if (b.q === 1) by[b.n] = b; });
    return Object.keys(lastMiss).filter(function (n) {
      const ok = [lastRight[n], fixed[n]].filter(Boolean).sort().pop();
      return by[n] && !(ok && ok >= lastMiss[n]);
    }).sort(function (a, b) {
      return lastMiss[a] < lastMiss[b] ? 1 : lastMiss[a] > lastMiss[b] ? -1 : (a < b ? -1 : 1);
    }).map(function (n) { return by[n]; });
  }

  /** Up to n rounds from the open misses, the newest first, shuffled within the game. */
  function missRounds(open, all, seed, n) {
    const rnd = rng(seed);
    return roundsFor(shuffled(open.slice(0, n || 10), rnd), all, rnd);
  }

  /* ---- areas: practise one part of campus ------------------------------------ */

  function centre(b) {
    let x = 0, y = 0;
    const n = b.p.length / 2;
    for (let i = 0; i < b.p.length; i += 2) { x += b.p[i]; y += b.p[i + 1]; }
    return [x / n, y / n];
  }

  /** The reveal's close-up: a square window of the campus map, in the map's own SVG units
   *  (metres, y flipped against campusH), centred on the answer. On a phone the big outline
   *  has scrolled away by the time the name is shown, and on the whole-campus map the answer
   *  is a dot — so the close-up is where the player sees the shape again, among its
   *  neighbours. Three times the building's longer side, never under minSpan metres, so a
   *  small building still shows a street's worth of context and a big one is not cropped. */
  function closeView(b, campusH, minSpan) {
    const bb = bbox(b.p);
    const s = Math.max(minSpan || 260, 3 * Math.max(bb.w, bb.h));
    const cx = (bb.x0 + bb.x1) / 2, cy = campusH - (bb.y0 + bb.y1) / 2;
    const x = cx - s / 2, y = cy - s / 2, bar = scaleBar(1, s).metres;
    /* What the page draws over the map, in the same units, so neighbours() can keep a
       numbered pin off both: pin is a pin's radius, barBox the scale bar and its label. */
    return { x: x, y: y, s: s, bar: bar, pin: s / 22,
             barBox: { x0: x + s * 0.06, x1: x + s * 0.08 + bar + s * 0.2, y0: y + s * 0.88, y1: y + s * 0.97 } };
  }

  /** The named buildings the close-up shows besides the answer, nearest first, at most k.
   *  An unlabelled patch of grey is no help to someone learning the campus: "the one west
   *  of Green Library" is how a building is actually recognised. Only buildings whose centre
   *  sits inside the window count (the page numbers them on it), bare building numbers
   *  ("288") are left out because they name nothing a player knows, and the distance is
   *  centre to centre, rounded to 10 m. The pin goes at (px, py): the centre, pulled in by at
   *  most one pin radius so the whole circle shows, and a pin that would cover the scale bar
   *  is not drawn. Measured over the 146 playable reveals before this rule: 17 pins were cut
   *  by the window edge and 16 sat on the scale bar, about one reveal in five. Dropping the
   *  edge ones instead of pulling them in cost 12 reveals their third name. */
  function neighbours(b, all, view, campusH, k) {
    k = k || 3;
    const c = centre(b), seen = {};
    seen[b.n] = 1;
    return all.map(function (o) {
      const p = centre(o), y = campusH - p[1];
      return { b: o, x: p[0], y: y, d: Math.hypot(p[0] - c[0], p[1] - c[1]) };
    }).filter(function (o) {
      if (seen[o.b.n] || /^[\d\s-]+$/.test(o.b.n)) return false;
      if (!(o.x > view.x && o.x < view.x + view.s && o.y > view.y && o.y < view.y + view.s)) return false;
      const r = Math.min(view.pin || 0, view.s / 2), q = view.barBox;
      o.px = Math.min(Math.max(o.x, view.x + r), view.x + view.s - r);
      o.py = Math.min(Math.max(o.y, view.y + r), view.y + view.s - r);
      return !(q && o.px + r > q.x0 && o.px - r < q.x1 && o.py + r > q.y0 && o.py - r < q.y1);
    }).sort(function (a, z) { return a.d - z.d || (a.b.n < z.b.n ? -1 : 1); })
      .filter(function (o) { return seen[o.b.n] ? false : (seen[o.b.n] = 1); })
      .slice(0, k).map(function (o) { return { n: o.b.n, x: o.x, y: o.y, px: o.px, py: o.py, m: Math.round(o.d / 10) * 10 }; });
  }

  /** The close-up as drawn: the window, its numbered neighbours, and which bottom corner the
   *  scale bar takes. The bar goes bottom-left unless a pin there would cost a neighbour that
   *  bottom-right keeps (measured: 129 of 146 reveals named three with the bar fixed left,
   *  133 with this choice, 134 with no bar at all). */
  function closeUp(b, all, campusH, minSpan, k) {
    k = k || 3;
    const v = closeView(b, campusH, minSpan), q = v.barBox, w = q.x1 - q.x0;
    const near = neighbours(b, all, v, campusH, k);
    if (near.length >= k) return { view: v, near: near };
    const r = Object.assign({}, v, { barBox: { x0: v.x + v.s * 0.94 - w, x1: v.x + v.s * 0.94, y0: q.y0, y1: q.y1 } });
    const nearR = neighbours(b, all, r, campusH, k);
    return nearR.length > near.length ? { view: r, near: nearR } : { view: v, near: near };
  }

  /** Split campus into k areas by where its playable buildings cluster (k-means on
   *  footprint centres, farthest-point start, so the same data always gives the same
   *  areas and no Math.random is involved). Every named building then joins its nearest
   *  area, so wrong names come from the same part of campus as the answer. Each area is
   *  named after a building in it ("Around Maples Pavilion" is checkable, an invented
   *  neighbourhood name would not be), and the page also draws it on a map. Sorted by x. */
  /** The buildings of the estate most of an area's names share ("Escondido Village, EVGR
   *  Bldg A" .. "Bldg D" are one estate), or [] when no estate has ESTATE_MIN of them. An
   *  area with no notable building is named after this before its biggest building: the
   *  biggest in Escondido Village is "Warehouse, Maps & Records Offices", and "Around
   *  Warehouse" tells a newcomer nothing. Ties go to the alphabetically first estate. */
  const ESTATE_MIN = 3;
  function estateOf(pool) {
    const by = {};
    pool.forEach(function (b) {
      const i = b.n.indexOf(",");
      if (i > 0) (by[b.n.slice(0, i)] = by[b.n.slice(0, i)] || []).push(b);
    });
    const best = Object.keys(by).sort(function (a, b) {
      return by[b].length - by[a].length || (a < b ? -1 : 1);
    })[0];
    return best && by[best].length >= ESTATE_MIN ? by[best] : [];
  }

  function areas(all, k) {
    k = k || 5;
    const play = all.filter(function (b) { return b.q === 1; })
      .slice().sort(function (a, b) { return a.n < b.n ? -1 : 1; });
    const pts = play.map(centre);
    const d2 = function (a, b) { return (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]); };
    let first = 0;
    pts.forEach(function (p, i) { if (p[0] < pts[first][0]) first = i; });
    const cen = [pts[first]];
    while (cen.length < k) {
      let bi = 0, bd = -1;
      pts.forEach(function (p, i) {
        const m = Math.min.apply(null, cen.map(function (c) { return d2(p, c); }));
        if (m > bd) { bd = m; bi = i; }
      });
      cen.push(pts[bi]);
    }
    const nearest = function (p) {
      let bi = 0;
      for (let j = 1; j < cen.length; j++) if (d2(p, cen[j]) < d2(p, cen[bi])) bi = j;
      return bi;
    };
    let g = [];
    for (let it = 0; it < 100; it++) {
      const ng = pts.map(nearest);
      if (ng.join() === g.join()) break;
      g = ng;
      for (let j = 0; j < k; j++) {
        let sx = 0, sy = 0, c = 0;
        pts.forEach(function (p, i) { if (g[i] === j) { sx += p[0]; sy += p[1]; c++; } });
        if (c) cen[j] = [sx / c, sy / c];
      }
    }
    const order = cen.map(function (c, j) { return j; })
      .sort(function (a, b) { return cen[a][0] - cen[b][0]; });
    const rank = {};
    order.forEach(function (j, r) { rank[j] = r; });
    const of = {};
    all.forEach(function (b) { of[b.n] = rank[nearest(centre(b))]; });
    const used = {};
    const list = order.map(function (j, r) {
      const mine = all.filter(function (b) { return of[b.n] === r; });
      /* The biggest notable building is the one a newcomer has most likely walked past;
         an area with none (Escondido Village has no w=1 entry) is named after the estate
         most of its names share, else its biggest playable building; a comma'd name such
         as "Escondido Village, EVGR Bldg A" is shown as its estate. */
      const biggest = function (pool) {
        return pool.filter(function (b) { return !used[b.n]; })
          .sort(function (a, b) { return b.a - a.a || (a.n < b.n ? -1 : 1); })[0];
      };
      const mark = biggest(mine.filter(function (b) { return b.w === 1; })) ||
        biggest(estateOf(mine).filter(function (b) { return b.q === 1; })) ||
        biggest(mine.filter(function (b) { return b.q === 1; }));
      used[mark.n] = true;
      return {
        label: "Around " + mark.n.split(",")[0], near: mark.n, centre: cen[j],
        named: mine.length, playable: mine.filter(function (b) { return b.q === 1; }).length,
      };
    });
    return { list: list, of: of };
  }

  /** The buildings of area i, for pickRounds: answers and wrong names both from there. */
  function inArea(all, A, i) {
    return all.filter(function (b) { return A.of[b.n] === i; });
  }

  /* ---- pin: find a named building on the map --------------------------------
   * The inverse of the outline round: the name is the question, a tap on the campus map
   * the answer, scored by how far the tap is from the building. Measured over the real
   * layout (state/scratch/outlines-pin/measure.py), a random tap is within 150 m only
   * 1.2% of the time, so unlike four choices (25% by chance) a good score means you knew. */

  const PIN_MIN_AREA = 1000;   /* m²: about 154 buildings, each big enough to aim at */
  const PIN_FULL = 25, PIN_ZERO = 500;
  const PIN_LANDED = 30;      /* m: a tap this close to a wall reads as "on" that building */
  const PIN_ZOOM = 3;         /* the first tap zooms the map in this many times */
  const PIN_PAD = 60;         /* m: room around the tap and the answer in the locked reveal */

  /** Buildings worth asking for by name: notable (w=1) or big enough to find. */
  function pinPool(all) {
    return all.filter(function (b) { return b.w === 1 || b.a >= PIN_MIN_AREA; });
  }

  /** n distinct buildings for a pin game; a game never asks two of one name family
   *  ("Studio 1" then "Studio 4"), since those are the same tap. */
  function pinRounds(all, seed, n) {
    const rnd = rng(seed);
    const out = [], fams = {};
    shuffled(pinPool(all), rnd).forEach(function (b) {
      const f = family(b.n);
      if (out.length < (n || 10) && !fams[f]) { fams[f] = 1; out.push(b); }
    });
    return out;
  }

  /** Is [x, y] inside the ring p (flat x,y list)? Even-odd ray cast. */
  function inside(pt, p) {
    let c = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  /** The point of the building nearest a tap, and how far: [x, y, metres]. A tap inside
   *  is its own nearest point, 0 m off; outside, the nearest point is on a wall. */
  function pinNearest(pt, b) {
    const p = b.p;
    if (inside(pt, p)) return [pt[0], pt[1], 0];
    let best = [pt[0], pt[1], Infinity];
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const ax = p[j], ay = p[j + 1], dx = p[i] - ax, dy = p[i + 1] - ay;
      const L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / L)) : 0;
      const x = ax + t * dx, y = ay + t * dy;
      const d = Math.sqrt((x - pt[0]) * (x - pt[0]) + (y - pt[1]) * (y - pt[1]));
      if (d < best[2]) best = [x, y, d];
    }
    return best;
  }

  /** Metres from a tap to the building: 0 inside it, else to its nearest wall. */
  function pinDistance(pt, b) { return pinNearest(pt, b)[2]; }

  /** Which other building a missed tap landed on, so a miss teaches the map: the named
   *  building whose walls are nearest the tap, if within PIN_LANDED metres (0 inside it);
   *  null for a tap on the answer itself or out on open ground. Ties keep the earlier.
   *  Only a building strictly nearer than the answer is named: a pin 5 m off the answer
   *  is by the answer, not "by" a building 20 m the other way. */
  function pinLanded(pt, all, answer) {
    if (inside(pt, answer.p)) return null;
    let best = null;
    all.forEach(function (b) {
      if (b.n === answer.n) return;
      const m = pinDistance(pt, b);
      if (m <= PIN_LANDED && (!best || m < best.m)) best = { b: b, m: m };
    });
    return best && best.m < pinDistance(pt, answer) ? best : null;
  }

  /** The pin map after its first tap: a window 1/PIN_ZOOM of the campus each way, centred
   *  on the tap and slid back inside the campus, as an SVG viewBox [x, y, w, h] (y down).
   *  On a phone the whole campus is ~340 px across, ~8 m a pixel, so a fingertip spans
   *  ~300 m against a 25 m full-marks bar; zoomed, the user can see what they are aiming at. */
  function pinView(tap, campus) {
    const w = campus.w / PIN_ZOOM, h = campus.h / PIN_ZOOM;
    const x = Math.min(Math.max(tap[0] - w / 2, 0), campus.w - w);
    const y = Math.min(Math.max(campus.h - tap[1] - h / 2, 0), campus.h - h);
    return [x, y, w, h];
  }

  /** The pin map once locked: the smallest window, at the campus's own aspect and never
   *  closer than pinView's, that holds the tap and every ring given (the answer, and the
   *  building a miss landed on) with PIN_PAD metres to spare, slid back inside the campus,
   *  as a viewBox [x, y, w, h] (y down). The whole campus when that window would not be
   *  smaller, or with no tap (a skip shows where the answer sits on campus). On the whole
   *  campus a phone gives ~0.15 px a metre, so a 60 m miss drew a 9 px line: the reveal
   *  showed the answer but not how near the player came. */
  function pinReveal(tap, rings, campus) {
    const full = [0, 0, campus.w, campus.h];
    if (!tap) return full;
    let x0 = tap[0], x1 = tap[0], y0 = tap[1], y1 = tap[1];
    rings.forEach(function (p) {
      const bb = bbox(p);
      x0 = Math.min(x0, bb.x0); x1 = Math.max(x1, bb.x1);
      y0 = Math.min(y0, bb.y0); y1 = Math.max(y1, bb.y1);
    });
    const a = campus.h / campus.w;
    const w = Math.max(x1 - x0 + 2 * PIN_PAD, (y1 - y0 + 2 * PIN_PAD) / a, campus.w / PIN_ZOOM), h = w * a;
    if (w >= campus.w) return full;
    const x = Math.min(Math.max((x0 + x1) / 2 - w / 2, 0), campus.w - w);
    const y = Math.min(Math.max(campus.h - (y0 + y1) / 2 - h / 2, 0), campus.h - h);
    return [x, y, w, h];
  }

  /** 100 within 25 m of the walls, falling straight to 0 at 500 m. */
  function pinPoints(metres) {
    if (!(metres >= 0)) return 0;
    if (metres <= PIN_FULL) return 100;
    return Math.max(0, Math.round(100 * (PIN_ZERO - metres) / (PIN_ZERO - PIN_FULL)));
  }

  /** One square per round for a shared result: on it, close, near, off. */
  function pinSquare(metres) {
    return metres <= PIN_FULL ? "\u{1F7E9}" : metres <= 150 ? "\u{1F7E8}" : metres <= PIN_ZERO ? "\u{1F7E7}" : "\u{2B1C}";
  }

  function pinShare(dists, label) {
    const pts = dists.reduce(function (s, m) { return s + pinPoints(m); }, 0);
    return "Stanford Outlines · on the map · " + label + " — " + pts + "/" + (dists.length * 100) + "\n" +
      dists.map(pinSquare).join("") + "\nhttps://matmat202.github.io/stanford-outlines/";
  }

  /* ---- then: guess the year ----------------------------------------------
   * A dated photograph of campus, and the answer is the year it was taken, scored by
   * years off. Photos come from site/data/then.json (build_then.py), each {y, f, t, c, l}:
   * year, Commons file name, caption, credit, licence. */

  const THEN_FULL = 1, THEN_ZERO = 25, THEN_MIN = 1880, THEN_MAX = 2000;

  /** 100 within a year, falling straight to 0 at 25 years off. */
  function thenPoints(guess, year) {
    const off = Math.abs(guess - year);
    if (!(off >= 0)) return 0;
    if (off <= THEN_FULL) return 100;
    return Math.max(0, Math.round(100 * (THEN_ZERO - off) / (THEN_ZERO - THEN_FULL)));
  }

  function thenSquare(off) {
    return !(off >= 0) ? "\u{2B1C}" : off <= THEN_FULL ? "\u{1F7E9}" : off <= 5 ? "\u{1F7E8}" : off < THEN_ZERO ? "\u{1F7E7}" : "\u{2B1C}";
  }

  /** n photos, at most two from any one decade, so a game is not ten shots of the
   *  1906 earthquake; then shuffled, so the decades do not come in order. */
  function thenRounds(photos, seed, n) {
    const rnd = rng(seed), want = n || 10;
    const out = [], per = {}, seen = {};
    shuffled(photos, rnd).forEach(function (p) {
      const d = Math.floor(p.y / 10);
      if (out.length < want && (per[d] || 0) < 2 && !seen[p.f]) { per[d] = (per[d] || 0) + 1; seen[p.f] = 1; out.push(p); }
    });
    return out;
  }

  /* A photo drawn at the stage's width comes out boxW*nh/nw px tall. Three of the
     Commons photos are stadium panoramas, 5-6 times wider than tall, and at a 390 px
     phone that is a 60 px strip nobody can date. Below THEN_PANO_MIN the page shows the
     photo THEN_PANO_H tall instead and lets it be swiped sideways. */
  const THEN_PANO_MIN = 120, THEN_PANO_H = 240;
  function thenPano(nw, nh, boxW) {
    return nw > 0 && nh > 0 && boxW > 0 && boxW * nh / nw < THEN_PANO_MIN;
  }

  function thenShare(offs, label) {
    const pts = offs.reduce(function (s, o) { return s + (o >= 0 ? thenPoints(o, 0) : 0); }, 0);
    return "Stanford Outlines · then · " + label + " — " + pts + "/" + (offs.length * 100) + "\n" +
      offs.map(thenSquare).join("") + "\nhttps://matmat202.github.io/stanford-outlines/";
  }

  /* The building's own page on OpenStreetMap: what it is, its address, and a map you can
     zoom and route from. null when the data carries no way id, so the page shows no link
     rather than a link to the wrong building. */
  function osmUrl(b) {
    return b && Number.isInteger(b.o) && b.o > 0 ? "https://www.openstreetmap.org/way/" + b.o : null;
  }

  const api = {
    osmUrl: osmUrl,
    rng: rng, seedFor: seedFor, campusDay: campusDay, bbox: bbox, pathFor: pathFor, pairFor: pairFor,
    scaleBar: scaleBar, tooSimilar: tooSimilar, distractors: distractors, family: family,
    shuffled: shuffled, pickRounds: pickRounds, score: score, shareText: shareText, shareEntry: shareEntry,
    KEY: KEY, entryFor: entryFor, complete: complete, rightCount: rightCount,
    parseHistory: parseHistory, record: record, resume: resume, prevDay: prevDay, stats: stats,
    centre: centre, closeView: closeView, closeUp: closeUp, neighbours: neighbours, areas: areas, inArea: inArea, roundsFor: roundsFor,
    FIXED_KEY: FIXED_KEY, parseFixed: parseFixed, fix: fix, misses: misses, missRounds: missRounds,
    pinPool: pinPool, pinRounds: pinRounds, inside: inside, pinNearest: pinNearest, pinDistance: pinDistance,
    pinLanded: pinLanded, PIN_LANDED: PIN_LANDED, pinView: pinView, PIN_ZOOM: PIN_ZOOM, pinReveal: pinReveal, PIN_PAD: PIN_PAD,
    pinPoints: pinPoints, pinSquare: pinSquare, pinShare: pinShare, PIN_FULL: PIN_FULL, PIN_ZERO: PIN_ZERO,
    thenPoints: thenPoints, thenSquare: thenSquare, thenRounds: thenRounds, thenShare: thenShare,
    thenPano: thenPano, THEN_PANO_MIN: THEN_PANO_MIN, THEN_PANO_H: THEN_PANO_H,
    THEN_FULL: THEN_FULL, THEN_ZERO: THEN_ZERO, THEN_MIN: THEN_MIN, THEN_MAX: THEN_MAX,
    MIN_VERTS: 8, MAX_FILL: 0.92, MIN_AREA: 600,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GameLogic = api;
})(typeof self !== "undefined" ? self : this);
