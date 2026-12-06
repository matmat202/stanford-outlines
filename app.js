/* app.js — the DOM half. Every decision worth testing lives in game-logic.js; what is
 * here is wiring, and it is kept thin on purpose so that "does the game work" is a
 * question `node site/game-logic.test.mjs` can answer.
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const G = window.GameLogic;
  const ROUNDS = 10;
  const SIDE = 460;            /* the outline canvas, in SVG units */
  const SVGNS = "http://www.w3.org/2000/svg";

  let DATA = null, rounds = [], at = 0, picked = [], day = "", seedLabel = "", daily = false, missGame = false;
  let AREAS = null;

  /* The daily record (game-logic.js has the why). Storage can be absent or refuse a
   * write (private mode, a full quota); the game must still play, just unremembered. */
  function loadHist() {
    try { return G.parseHistory(localStorage.getItem(G.KEY)); } catch (e) { return { days: {} }; }
  }
  function saveDay() {
    if (!daily) return;
    try {
      localStorage.setItem(G.KEY, JSON.stringify(G.record(loadHist(), day, G.entryFor(picked, rounds))));
    } catch (e) { /* unremembered, still playable */ }
  }
  function loadFixed() {
    try { return G.parseFixed(localStorage.getItem(G.FIXED_KEY)); } catch (e) { return {}; }
  }
  /* A right answer in a misses round closes that miss (game-logic.js misses()). */
  function saveFix(name) {
    try {
      localStorage.setItem(G.FIXED_KEY, JSON.stringify(G.fix(loadFixed(), [name], G.campusDay())));
    } catch (e) { /* unremembered, still playable */ }
  }
  const openMisses = () => G.misses(loadHist(), loadFixed(), DATA.buildings);

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---- drawing ----------------------------------------------------------- */

  function drawOutline(b) {
    const fit = G.pathFor(b.p, SIDE, SIDE, 26);
    const bar = G.scaleBar(fit.scale, SIDE);
    const y = SIDE - 12;
    $("stage").innerHTML =
      '<svg viewBox="0 0 ' + SIDE + " " + SIDE + '" role="img" aria-label="' +
      'The footprint of a Stanford building, ' + Math.round(b.a).toLocaleString("en-US") +
      ' square metres, drawn with north up">' +
      '<path class="shape" d="' + fit.d + '"/>' +
      '<g class="scale"><line x1="26" y1="' + y + '" x2="' + (26 + bar.px) + '" y2="' + y + '"/>' +
      '<line x1="26" y1="' + (y - 4) + '" x2="26" y2="' + (y + 4) + '"/>' +
      '<line x1="' + (26 + bar.px) + '" y1="' + (y - 4) + '" x2="' + (26 + bar.px) + '" y2="' + (y + 4) + '"/>' +
      '<text x="' + (30 + bar.px) + '" y="' + (y + 4) + '">' + bar.metres + ' m</text>' +
      '<text x="' + (SIDE - 26) + '" y="30" text-anchor="end">N &#8593;</text></g></svg>';
  }

  /** The reveal map: the whole campus as it is actually built, with the answer picked
   *  out. Same geometry the big outline came from — there is no second dataset. */
  let miniBase = null;
  function campusBase() {
    if (miniBase === null) {
      miniBase = DATA.buildings.map((x) => {
        let d = "";
        for (let i = 0; i < x.p.length; i += 2) {
          d += (i ? "L" : "M") + x.p[i].toFixed(0) + " " + (DATA.campus.h - x.p[i + 1]).toFixed(0);
        }
        return d + "Z";
      }).join(" ");
    }
    return miniBase;
  }
  function osmLink(id, b) {
    const u = G.osmUrl(b);
    if (u) $(id).href = u; else $(id).removeAttribute("href");
    $(id).hidden = !u;
  }
  /* A recap row's name, linked to the building on OSM when today's data still has it. The
     outline recap is drawn from a stored entry, so it holds names, not buildings. */
  function nameLink(n) {
    const u = G.osmUrl(DATA.buildings.find((b) => b.n === n));
    return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(n) + "</a>" : esc(n);
  }
  /* A recap row's outline, small and north up, so the end screen shows the shapes the day
     asked about and not only their names. Each is fitted to its own box, not to one scale. */
  const THUMB = 34;
  function thumb(n) {
    const b = DATA.buildings.find((x) => x.n === n);
    if (!b) return '<span class="thumb" aria-hidden="true"></span>';
    return '<svg class="thumb" viewBox="0 0 ' + THUMB + " " + THUMB + '" aria-hidden="true">' +
      '<path d="' + G.pathFor(b.p, THUMB, THUMB, 2).d + '"/></svg>';
  }
  /* On a miss: the building the player picked beside the answer, at one scale, so the two
     shapes they confused are seen together and the size difference is real. */
  const VS_W = 150, VS_H = 120;
  function drawVs(answer, pickedName) {
    const pick = pickedName && DATA.buildings.find((x) => x.n === pickedName);
    if (!pick || pick.n === answer.n) { $("vs").innerHTML = ""; $("vs").hidden = true; return; }
    const pr = G.pairFor(pick, answer, VS_W, VS_H, 8);
    const ca = G.centre(pick), cb = G.centre(answer);
    const apart = Math.round(Math.hypot(ca[0] - cb[0], ca[1] - cb[1]) / 10) * 10;
    const y = VS_H - 7;
    const fig = (d, cls, cap, scale) => '<figure><svg viewBox="0 0 ' + VS_W + " " + VS_H + '" role="img" aria-label="' +
      esc(cap.replace(/<[^>]+>/g, "")) + ', footprint drawn to the same scale as its neighbour"><path class="' + cls + '" d="' + d + '"/>' +
      (scale ? '<g class="vs-scale"><line x1="8" y1="' + y + '" x2="' + (8 + pr.bar.px).toFixed(1) + '" y2="' + y + '"/>' +
        '<text x="' + (12 + pr.bar.px).toFixed(1) + '" y="' + (y + 3) + '">' + pr.bar.metres + " m</text></g>" : "") +
      "</svg><figcaption>" + cap + "</figcaption></figure>";
    $("vs").innerHTML = "<p>What you picked, beside the answer, at one scale" +
      (apart >= 10 ? " — they stand " + apart.toLocaleString("en-US") + " m apart" : "") + ".</p>" +
      '<div class="pair">' +
      fig(pr.a, "vs-pick", "You said <b>" + esc(pick.n) + "</b><br>" + Math.round(pick.a).toLocaleString("en-US") + " m²", true) +
      fig(pr.b, "vs-ans", "It was <b>" + esc(answer.n) + "</b><br>" + Math.round(answer.a).toLocaleString("en-US") + " m²", false) +
      "</div>";
    $("vs").hidden = false;
  }
  function drawMini(b) {
    campusBase();
    let one = "";
    for (let i = 0; i < b.p.length; i += 2) {
      one += (i ? "L" : "M") + b.p[i].toFixed(0) + " " + (DATA.campus.h - b.p[i + 1]).toFixed(0);
    }
    /* The close-up reuses the campus paths under a cropped viewBox: SVG clips the rest. */
    const v = G.closeView(b, DATA.campus.h, 260);
    const near = G.neighbours(b, DATA.buildings, v, DATA.campus.h, 3);
    const bx = v.x + v.s * 0.06, by = v.y + v.s * 0.94, bw = v.bar;
    $("close").innerHTML =
      '<svg viewBox="' + [v.x, v.y, v.s, v.s].map((n) => n.toFixed(0)).join(" ") +
      '" role="img" aria-label="Close up: this building and its neighbours, ' + bw + ' metre scale bar">' +
      '<path class="close-all" d="' + miniBase + '"/><path class="close-one" d="' + one + 'Z"/>' +
      '<g class="close-scale" style="stroke-width:' + (v.s / 160).toFixed(1) + ';font-size:' + (v.s / 14).toFixed(0) + 'px">' +
      '<line x1="' + bx.toFixed(0) + '" y1="' + by.toFixed(0) + '" x2="' + (bx + bw).toFixed(0) + '" y2="' + by.toFixed(0) + '"/>' +
      '<text x="' + (bx + bw + v.s * 0.02).toFixed(0) + '" y="' + (by + v.s * 0.02).toFixed(0) + '">' + bw + ' m</text></g>' +
      near.map((o, i) => '<g class="close-pin" style="font-size:' + (v.s / 13).toFixed(0) + 'px"><circle cx="' + o.x.toFixed(0) +
        '" cy="' + o.y.toFixed(0) + '" r="' + (v.s / 22).toFixed(0) + '"/><text x="' + o.x.toFixed(0) + '" y="' + o.y.toFixed(0) +
        '" dy="0.35em">' + (i + 1) + "</text></g>").join("") + "</svg>";
    /* Numbered on the close-up and named here, so the grey shapes around it are places. */
    $("near").innerHTML = near.map((o, i) => '<li><span class="key" aria-hidden="true">' + (i + 1) + "</span>" +
      nameLink(o.n) + ' <span class="near-m">' + o.m + " m away</span></li>").join("");
    $("near").hidden = !near.length;
    $("mini").innerHTML =
      '<svg viewBox="0 0 ' + DATA.campus.w + " " + DATA.campus.h +
      '" role="img" aria-label="Where it is on campus"><path class="mini-all" d="' +
      miniBase + '"/><path class="mini-one" d="' + one + 'Z"/></svg>';
  }

  /* ---- a round ----------------------------------------------------------- */

  function showRound() {
    const r = rounds[at];
    $("roundLabel").textContent = "Round " + (at + 1) + " of " + rounds.length;
    const s = G.score(picked, rounds);
    $("tally").textContent = s.right + " right";
    drawOutline(r.answer);
    $("verdict").className = "verdict";
    $("verdict").setAttribute("aria-hidden", "true");
    $("choices").innerHTML = r.choices.map((n, i) =>
      '<li><button type="button" data-i="' + i + '"><span class="key" aria-hidden="true">' +
      (i + 1) + "</span><span>" + esc(n) + "</span></button></li>").join("");
    $("choices").querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => answer(Number(btn.dataset.i)));
    });
  }

  function answer(i) {
    if (picked[at] != null) return;
    const r = rounds[at];
    picked[at] = i;
    saveDay();
    const right = i === r.correct;
    if (missGame && right) saveFix(r.answer.n);
    $("choices").querySelectorAll("button").forEach((btn) => {
      const k = Number(btn.dataset.i);
      btn.disabled = true;
      if (k === r.correct) btn.className = "right";
      else if (k === i) btn.className = "wrong";
    });
    const s = G.score(picked, rounds);
    $("tally").textContent = s.right + " right";
    $("verdictName").textContent = (right ? "Yes — " : "No — ") + r.answer.n;
    $("verdictNote").textContent =
      Math.round(r.answer.a).toLocaleString("en-US") + " m² of footprint, " +
      (r.answer.p.length / 2) + " corners.";
    $("verdictWhere").textContent = "Up close, with its nearest named neighbours numbered, and where it sits on campus.";
    drawMini(r.answer);
    drawVs(r.answer, right ? null : r.choices[i]);
    osmLink("verdictOsm", r.answer);
    $("verdict").className = "verdict on";
    $("verdict").setAttribute("aria-hidden", "false");
    $("said").textContent = (right ? "Correct. " : "Wrong. ") + "It was " + r.answer.n +
      ". " + s.right + " right out of " + (at + 1) + ".";
    $("next").textContent = at + 1 < rounds.length ? "Next" : "See the result";
    $("next").focus();
  }

  function next() {
    at++;
    if (at < rounds.length) { showRound(); $("stage").scrollIntoView({ block: "nearest" }); }
    else finish();
  }

  /* ---- the end ----------------------------------------------------------- */

  function finish() {
    renderEnd(G.entryFor(picked, rounds), seedLabel, daily);
  }

  /** The end screen, drawn from a stored entry rather than from the live rounds, so a
   *  reload of a finished day shows the same thing whether or not the rounds can still
   *  be rebuilt from today's data. */
  function renderEnd(e, label, isDaily) {
    const total = e.n.length, right = G.rightCount(e);
    const okAt = (i) => e.c[i] != null && e.c[i] === e.n[i];
    $("game").hidden = true;
    $("sub").textContent = label;
    const squares = e.n.map((n, i) => okAt(i) ? "\u{1F7E9}" : "\u{2B1C}").join("");
    $("end").hidden = false;
    $("end").innerHTML =
      '<div class="stage final"><p class="big">' + right + "/" + total + "</p>" +
      "<p>" + esc(label) + '</p><p class="sq" aria-hidden="true">' + squares + "</p>" +
      (isDaily ? statsHtml(right) : "") +
      '<ul class="recap">' + e.n.map((n, i) =>
        '<li><span class="mark ' + (okAt(i) ? "ok" : "no") + '" aria-hidden="true">' +
        (okAt(i) ? "✓" : "✗") + "</span>" + thumb(n) + "<span>" + nameLink(n) +
        (okAt(i) ? "" : " <em>— you said " + esc(e.c[i] || "nothing") + "</em>") +
        "</span></li>").join("") +
      '</ul><div class="actions"><button type="button" class="go" id="copy">Copy result</button>' +
      '<button type="button" class="ghost" id="again">Another ten</button></div>' +
      (isDaily ? '<p class="note">A new ten at midnight, campus time. Another ten is just for fun — it does not change today’s score.</p>' : "") +
      missesHtml() + pinHtml() + thenHtml() + areasHtml() + "</div>";
    $("copy").addEventListener("click", function () {
      const text = G.shareEntry(e, isDaily ? day : label);
      const done = () => { this.textContent = "Copied"; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => { this.textContent = text; });
      } else { this.textContent = text; }
    });
    $("again").addEventListener("click", () => start((Math.random() * 4294967296) >>> 0, "A random ten", false));
    $("pinGo").addEventListener("click", () => startPin((Math.random() * 4294967296) >>> 0, "On the map"));
    $("thenGo").addEventListener("click", () => startThen((Math.random() * 4294967296) >>> 0, "Stanford, then"));
    const mb = $("misses");
    if (mb) mb.addEventListener("click", startMisses);
    $("end").querySelectorAll("button[data-area]").forEach((btn) => btn.addEventListener("click", () => {
      const i = Number(btn.dataset.area);
      start((Math.random() * 4294967296) >>> 0, AREAS.list[i].label, false, null, i);
    }));
    $("end").scrollIntoView({ block: "nearest" });
  }

  /* Practise your misses: every building got wrong in a daily and not yet got right
   * since, ten at a time, newest first. A right answer here clears it; the daily score
   * is never touched. */
  function missesHtml() {
    const open = openMisses();
    if (!open.length) {
      return missGame ? '<p class="note misses-none">No misses left — every building you got wrong, you have since got right.</p>' : "";
    }
    const n = Math.min(open.length, ROUNDS);
    return '<h2 class="areas-h">Your misses</h2>' +
      '<p class="note">' + open.length + (open.length === 1 ? " building" : " buildings") +
      " you got wrong in a daily and have not got right since. A right answer here clears it.</p>" +
      '<div class="actions"><button type="button" class="go" id="misses">Practise ' +
      (n === open.length ? (n === 1 ? "it" : n === 2 ? "both" : "all " + n) : "the newest " + n) + "</button></div>";
  }

  function startMisses() {
    const open = openMisses();
    if (!open.length) return;
    rounds = G.missRounds(open, DATA.buildings, (Math.random() * 4294967296) >>> 0, ROUNDS);
    picked = [];
    at = 0;
    daily = false;
    missGame = true;
    seedLabel = "Your misses";
    $("end").hidden = true;
    $("game").hidden = false;
    $("sub").textContent = seedLabel + " · tap a name, or press 1–4.";
    showRound();
  }

  /* Practise one part of campus: ten rounds whose answers and wrong names all come from
   * one area (game-logic.js areas()), each button drawing that area on the campus map. */
  function areasHtml() {
    if (!AREAS) return "";
    const ring = (x) => {
      let d = "";
      for (let i = 0; i < x.p.length; i += 2) {
        d += (i ? "L" : "M") + x.p[i].toFixed(0) + " " + (DATA.campus.h - x.p[i + 1]).toFixed(0);
      }
      return d + "Z";
    };
    return '<h2 class="areas-h">Practise one part of campus</h2>' +
      '<p class="note">Ten from one area, wrong names from the same area. Just for fun.</p>' +
      '<div class="areas">' + AREAS.list.map((a, i) => {
        let mine = "", rest = "";
        DATA.buildings.forEach((b) => { if (AREAS.of[b.n] === i) mine += ring(b); else rest += ring(b); });
        return '<button type="button" class="area" data-area="' + i + '">' +
          '<svg viewBox="0 0 ' + DATA.campus.w + " " + DATA.campus.h + '" aria-hidden="true">' +
          '<path class="mini-all" d="' + rest + '"/><path class="mini-one" d="' + mine + '"/></svg>' +
          "<span>" + esc(a.label) + "<small>" + a.named + " buildings</small></span></button>";
      }).join("") + "</div>";
  }

  function statsHtml(today) {
    const st = G.stats(loadHist(), day);
    if (!st.played) return "";
    const top = Math.max.apply(null, st.dist) || 1;
    const rows = [];
    for (let k = st.dist.length - 1; k >= 0; k--) {
      if (k > 10 && !st.dist[k]) continue;
      rows.push('<li' + (k === today ? ' class="now"' : "") + '><span class="k">' + k +
        '</span><span class="bar"><span style="width:' + Math.max(st.dist[k] ? 6 : 0, Math.round(100 * st.dist[k] / top)) +
        '%"></span></span><span class="v">' + st.dist[k] + "</span></li>");
    }
    return '<dl class="nums">' +
      "<div><dt>Played</dt><dd>" + st.played + "</dd></div>" +
      "<div><dt>Streak</dt><dd>" + st.streak + "</dd></div>" +
      "<div><dt>Best streak</dt><dd>" + st.best + "</dd></div></dl>" +
      '<ul class="dist" aria-label="Days by score, out of 10">' + rows.join("") + "</ul>";
  }


  /* ---- pin: find it on the map --------------------------------------------
   * The name is the question and a tap on the campus map is the answer, scored by
   * metres from the building's walls (game-logic.js pinNearest/pinPoints). Just for
   * fun: nothing here touches the daily record. */

  let pinGame = [], pinAt = 0, pinDists = [], pinTap = null, pinLabelText = "";
  let pinZoom = null;   /* the zoomed viewBox once the round's first tap lands; null = the whole campus */

  function ringD(x) {
    let d = "";
    for (let i = 0; i < x.p.length; i += 2) {
      d += (i ? "L" : "M") + x.p[i].toFixed(0) + " " + (DATA.campus.h - x.p[i + 1]).toFixed(0);
    }
    return d + "Z";
  }

  function drawPinMap(answer, tap, near, landed) {
    const H = DATA.campus.h;
    let extra = "";
    if (landed) extra += '<path class="pin-landed" d="' + ringD(landed.b) + '"/>';
    if (answer) extra += '<path class="mini-one" d="' + ringD(answer) + '"/>';
    if (tap && near && near[2] > 0) {
      extra += '<line class="pin-line" x1="' + tap[0].toFixed(0) + '" y1="' + (H - tap[1]).toFixed(0) +
        '" x2="' + near[0].toFixed(0) + '" y2="' + (H - near[1]).toFixed(0) + '"/>';
    }
    if (tap) extra += '<circle class="pin-dot" r="26" cx="' + tap[0].toFixed(0) + '" cy="' + (H - tap[1]).toFixed(0) + '"/>';
    /* Placing: the tap's zoom, else the campus. Locked: fit the tap and the answer (game-logic.js pinReveal). */
    const box = answer ? G.pinReveal(tap, [answer.p].concat(landed ? [landed.b.p] : []), DATA.campus) : pinZoom;
    const zoomed = box && box[2] < DATA.campus.w;
    const vb = zoomed ? box.map((v) => v.toFixed(1)).join(" ") : "0 0 " + DATA.campus.w + " " + H;
    $("pinMap").innerHTML =
      '<svg viewBox="' + vb + '" role="img" aria-label="Campus map: every mapped building' +
      (!answer && pinZoom ? ", zoomed in around your pin" : "") + (answer && zoomed ? ", zoomed to your pin and the answer" : "") +
      (answer ? ", with " + esc(answer.n) + " picked out" : "") + '"' + (answer ? ' class="pinned"' : "") +
      '><path class="mini-all" d="' + campusBase() + '"/>' + extra + "</svg>";
    if (!answer) $("pinMap").querySelector("svg").addEventListener("click", pinClick);
  }

  /* A tap in screen pixels -> campus metres, through the SVG's own transform, so it is
     right at any zoom or width. */
  function pinClick(ev) {
    const svg = ev.currentTarget, m = svg.getScreenCTM();
    if (!m) return;
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const c = pt.matrixTransform(m.inverse());
    pinTap = [c.x, DATA.campus.h - c.y];
    /* The first tap zooms in around itself (game-logic.js pinView); later taps move the pin. */
    if (!pinZoom) pinZoom = G.pinView(pinTap, DATA.campus);
    drawPinMap(null, pinTap, null);
    $("pinLock").disabled = false;
    $("pinWhole").hidden = false;
    $("pinHint").textContent = "Tap again to move the pin, or lock it in.";
  }

  function startPin(seed, label) {
    pinGame = G.pinRounds(DATA.buildings, seed, ROUNDS);
    pinAt = 0; pinDists = []; pinLabelText = label;
    $("game").hidden = true; $("end").hidden = true; $("then").hidden = true; $("pin").hidden = false;
    $("sub").textContent = label + " · find each building on the map.";
    showPin();
  }

  function pinTotal() { return pinDists.reduce((s, m) => s + G.pinPoints(m), 0); }

  function showPin() {
    const b = pinGame[pinAt];
    pinTap = null; pinZoom = null;
    $("pinWhole").hidden = true;
    $("pinHint").textContent = PIN_HINT;
    $("pinLabel").textContent = "Round " + (pinAt + 1) + " of " + pinGame.length;
    $("pinTally").textContent = pinTotal() + " points";
    $("pinAsk").textContent = "Where is " + b.n + "?";
    $("pinVerdict").className = "verdict";
    $("pinVerdict").setAttribute("aria-hidden", "true");
    $("pinActs").hidden = false; $("pinHint").hidden = false;
    $("pinLock").disabled = true;
    drawPinMap(null, null, null);
  }

  const PIN_HINT = "Tap the map near where you think it is: it zooms in so you can place the pin. North is up; the map is every mapped building on campus.";

  /* Back out to the whole campus, keeping the pin. */
  function pinWhole() {
    pinZoom = null;
    drawPinMap(null, pinTap, null);
    $("pinWhole").hidden = true;
    $("pinHint").textContent = PIN_HINT;
  }

  function lockPin(skip) {
    if (pinDists.length > pinAt) return;
    const b = pinGame[pinAt];
    const near = !skip && pinTap ? G.pinNearest(pinTap, b) : null;
    const m = near ? near[2] : Infinity;
    pinDists.push(m);
    const pts = G.pinPoints(m);
    const landed = near ? G.pinLanded(pinTap, DATA.buildings, b) : null;
    drawPinMap(b, near ? pinTap : null, near, landed);
    $("pinActs").hidden = true; $("pinHint").hidden = true;
    $("pinTally").textContent = pinTotal() + " points";
    $("pinName").textContent = b.n;
    $("pinNote").textContent = !near ? "Skipped — this is where it is." :
      m === 0 ? "Right on it. 100 points." :
      Math.round(m).toLocaleString("en-US") + " m from its walls. " + pts + (pts === 1 ? " point." : " points.") +
      (landed ? (landed.m === 0 ? " Your pin is on " : " Your pin is by ") + landed.b.n + "." : "");
    osmLink("pinOsm", b);
    $("pinVerdict").className = "verdict on";
    $("pinVerdict").setAttribute("aria-hidden", "false");
    $("pinSaid").textContent = b.n + ": " + $("pinNote").textContent;
    $("pinNext").textContent = pinAt + 1 < pinGame.length ? "Next" : "See the result";
    $("pinNext").focus();
  }

  function nextPin() {
    pinAt++;
    if (pinAt < pinGame.length) { showPin(); $("pinAsk").scrollIntoView({ block: "nearest" }); }
    else endPin();
  }

  const offText = (m) => !isFinite(m) ? "skipped" : m === 0 ? "on it" : Math.round(m).toLocaleString("en-US") + " m";

  function endPin() {
    const total = pinTotal(), max = pinGame.length * 100;
    $("pin").hidden = true;
    $("end").hidden = false;
    $("end").innerHTML =
      '<div class="stage final"><p class="big">' + total + "</p><p>of " + max + " · " + esc(pinLabelText) + "</p>" +
      '<p class="sq" aria-hidden="true">' + pinDists.map(G.pinSquare).join("") + "</p>" +
      '<ul class="recap">' + pinGame.map((b, i) => {
        const p = G.pinPoints(pinDists[i]);
        return '<li><span class="mark ' + (p >= 50 ? "ok" : "no") + '" aria-hidden="true">' + (p >= 50 ? "✓" : "✗") +
          "</span><span>" + nameLink(b.n) + '</span><span class="m">' + offText(pinDists[i]) + "</span></li>";
      }).join("") +
      '</ul><div class="actions"><button type="button" class="go" id="copy">Copy result</button>' +
      '<button type="button" class="ghost" id="pinAgain">Ten more on the map</button>' +
      '<button type="button" class="ghost" id="toDaily">Today’s outlines</button></div>' +
      '<p class="note">100 points within 25 m of a building’s walls, nothing from 500 m. Just for fun — today’s score is not touched.</p></div>';
    $("copy").addEventListener("click", function () {
      const text = G.pinShare(pinDists, pinLabelText);
      const done = () => { this.textContent = "Copied"; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => { this.textContent = text; });
      } else { this.textContent = text; }
    });
    $("pinAgain").addEventListener("click", () => startPin((Math.random() * 4294967296) >>> 0, "On the map"));
    $("toDaily").addEventListener("click", () => { $("pin").hidden = true; openDaily(); });
    $("end").scrollIntoView({ block: "nearest" });
  }

  function pinHtml() {
    return '<h2 class="areas-h">Find them on the map</h2>' +
      '<p class="note">The other way round: a building’s name, and you tap where it is on campus. Scored by how many metres you are off.</p>' +
      '<div class="actions"><button type="button" class="go" id="pinGo">Ten on the map</button></div>';
  }

  /* ---- then: guess the year -----------------------------------------------
   * A dated photograph of campus; the answer is the year, scored by years off
   * (game-logic.js thenPoints). The photos are loaded only when this mode is opened,
   * and are shown straight from Wikimedia Commons, credited under each reveal. Just for
   * fun: nothing here touches the daily record. */

  let THEN = null, thenGame = [], thenAt = 0, thenOffs = [], thenLabelText = "";

  const THEN_PANO_W = 2400;
  const commonsImg = (f, w) => "https://commons.wikimedia.org/wiki/Special:FilePath/" +
    encodeURIComponent(f) + "?width=" + w;
  const commonsPage = (f) => "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(f.replace(/ /g, "_"));

  async function startThen(seed, label) {
    if (!THEN) {
      try { THEN = await (await fetch("data/then.json", { cache: "no-cache" })).json(); }
      catch (e) { $("sub").textContent = "Could not load the photos. Try reloading."; return; }
    }
    thenGame = G.thenRounds(THEN.photos, seed, ROUNDS);
    thenAt = 0; thenOffs = []; thenLabelText = label;
    $("game").hidden = true; $("end").hidden = true; $("pin").hidden = true; $("then").hidden = false;
    $("sub").textContent = label + " · when was each photo taken?";
    showThen();
  }

  function thenTotal() { return thenOffs.reduce((s, o) => s + (isFinite(o) ? G.thenPoints(o, 0) : 0), 0); }

  function setYear(y) {
    y = Math.max(G.THEN_MIN, Math.min(G.THEN_MAX, y));
    $("thenYear").value = String(y);
    $("thenOut").textContent = String(y);
  }

  /* A panorama drawn at the stage's width is a strip too thin to date (game-logic.js
     thenPano), so it is drawn THEN_PANO_H tall and the stage scrolls sideways. Rechecked
     on every load, since each round swaps the src, and on resize, since a phone turned
     sideways may have room for it. */
  function fitThen() {
    const img = $("thenImg"), st = $("thenStage"), cs = getComputedStyle(st);
    const boxW = st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const pano = img.complete && G.thenPano(img.naturalWidth, img.naturalHeight, boxW);
    st.classList.toggle("pano", pano);
    img.style.height = pano ? G.THEN_PANO_H + "px" : "";
    $("thenPanoHint").hidden = !pano;
    /* Drawn 240 px tall, a 960 px fetch of a 5:1 panorama is stretched to ~1400 px and
       soft. Ask Commons for more once; past the original's width it serves the original.
       The new src fires load again, finds 2400, and stops. */
    if (pano && /[?&]width=960$/.test(img.src)) img.src = img.src.replace(/width=960$/, "width=" + THEN_PANO_W);
  }

  function showThen() {
    const p = thenGame[thenAt];
    $("thenLabel").textContent = "Round " + (thenAt + 1) + " of " + thenGame.length;
    $("thenTally").textContent = thenTotal() + " points";
    $("thenStage").classList.remove("pano"); $("thenImg").style.height = ""; $("thenPanoHint").hidden = true;
    $("thenStage").scrollLeft = 0;
    $("thenImg").src = commonsImg(p.f, 960);
    if ($("thenImg").complete) fitThen();   /* the same file twice running fires no load */
    $("thenImg").alt = "A photograph of Stanford; when was it taken?";
    $("thenVerdict").className = "verdict";
    $("thenVerdict").setAttribute("aria-hidden", "true");
    $("thenActs").hidden = false;
    setYear(1940);
    /* The next photo starts downloading now, so Next does not wait on Commons. */
    if (thenGame[thenAt + 1]) new Image().src = commonsImg(thenGame[thenAt + 1].f, 960);
  }

  function lockThen() {
    if (thenOffs.length > thenAt) return;
    const p = thenGame[thenAt], g = Number($("thenYear").value), off = Math.abs(g - p.y);
    thenOffs.push(off);
    const pts = G.thenPoints(g, p.y);
    $("thenActs").hidden = true;
    $("thenTally").textContent = thenTotal() + " points";
    $("thenName").textContent = String(p.y);
    $("thenNote").textContent = (off === 0 ? "Exactly. " : "You said " + g + ", " + off + (off === 1 ? " year " : " years ") +
      (g < p.y ? "early. " : "late. ")) + pts + (pts === 1 ? " point." : " points.") + (p.t ? " " + p.t : "");
    $("thenCredit").innerHTML = (p.c ? esc(p.c) + " · " : "") + esc(p.l) +
      ' · <a href="' + commonsPage(p.f) + '">Wikimedia Commons</a>';
    $("thenImg").alt = p.t || "A photograph of Stanford, " + p.y;
    $("thenVerdict").className = "verdict on";
    $("thenVerdict").setAttribute("aria-hidden", "false");
    $("thenSaid").textContent = "Taken in " + p.y + ". " + $("thenNote").textContent;
    $("thenNext").textContent = thenAt + 1 < thenGame.length ? "Next" : "See the result";
    $("thenNext").focus();
  }

  function nextThen() {
    thenAt++;
    if (thenAt < thenGame.length) { showThen(); $("then").scrollIntoView({ block: "nearest" }); }
    else endThen();
  }

  function endThen() {
    const total = thenTotal(), max = thenGame.length * 100;
    $("then").hidden = true;
    $("end").hidden = false;
    $("end").innerHTML =
      '<div class="stage final"><p class="big">' + total + "</p><p>of " + max + " · " + esc(thenLabelText) + "</p>" +
      '<p class="sq" aria-hidden="true">' + thenOffs.map(G.thenSquare).join("") + "</p>" +
      '<ul class="recap">' + thenGame.map((p, i) => {
        const ok = G.thenPoints(thenOffs[i], 0) >= 50;
        return '<li><span class="mark ' + (ok ? "ok" : "no") + '" aria-hidden="true">' + (ok ? "✓" : "✗") +
          '</span><a class="pthumb" href="' + commonsPage(p.f) + '" aria-hidden="true" tabindex="-1"><img src="' +
          commonsImg(p.f, 120) + '" alt="" loading="lazy" decoding="async"></a><span>' + p.y + ' · <a href="' +
          commonsPage(p.f) + '">' + esc(p.t || p.f) + '</a></span><span class="m">' +
          (thenOffs[i] === 0 ? "exact" : thenOffs[i] + " yr off") + "</span></li>";
      }).join("") +
      '</ul><div class="actions"><button type="button" class="go" id="copy">Copy result</button>' +
      '<button type="button" class="ghost" id="thenAgain">Ten more photos</button>' +
      '<button type="button" class="ghost" id="toDaily">Today’s outlines</button></div>' +
      '<p class="note">100 points within a year, nothing from 25 years off. The dates are the ones ' +
      'recorded on Wikimedia Commons. Just for fun — today’s score is not touched.</p></div>';
    $("copy").addEventListener("click", function () {
      const text = G.thenShare(thenOffs, thenLabelText);
      const done = () => { this.textContent = "Copied"; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => { this.textContent = text; });
      } else { this.textContent = text; }
    });
    $("thenAgain").addEventListener("click", () => startThen((Math.random() * 4294967296) >>> 0, "Stanford, then"));
    $("toDaily").addEventListener("click", () => { $("then").hidden = true; openDaily(); });
    $("end").scrollIntoView({ block: "nearest" });
  }

  function thenHtml() {
    return '<h2 class="areas-h">Stanford, then</h2>' +
      '<p class="note">Old photographs of campus. Slide to the year you think each was taken; scored by how many years you are off.</p>' +
      '<div class="actions"><button type="button" class="go" id="thenGo">Ten photos</button></div>';
  }

  /* ---- start ------------------------------------------------------------- */

  function start(seed, label, isDaily, from, area) {
    const pool = area == null ? DATA.buildings : G.inArea(DATA.buildings, AREAS, area);
    missGame = false;
    rounds = G.pickRounds(pool, seed, ROUNDS);
    picked = from || [];
    at = from ? Math.max(0, picked.indexOf(null)) : 0;
    daily = !!isDaily;
    seedLabel = label;
    $("end").hidden = true;
    $("pin").hidden = true;
    $("then").hidden = true;
    $("game").hidden = false;
    $("sub").textContent = label + " · tap a name, or press 1–4.";
    if (from && picked.indexOf(null) < 0) { finish(); return; }
    showRound();
  }

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ($("game").hidden) return;
    if (e.key >= "1" && e.key <= "4" && picked[at] == null) {
      const btn = $("choices").querySelector('button[data-i="' + (Number(e.key) - 1) + '"]');
      if (btn) { e.preventDefault(); answer(Number(e.key) - 1); }
    } else if ((e.key === "Enter" || e.key === " ") && picked[at] != null &&
               document.activeElement === $("next")) {
      /* let the button handle it */
    }
  });

  (async function () {
    try {
      DATA = await (await fetch("data/buildings.json", { cache: "no-cache" })).json();
    } catch (e) {
      $("sub").textContent = "Could not load the campus outlines. Try reloading.";
      return;
    }
    AREAS = G.areas(DATA.buildings);
    $("stats").textContent = DATA.counts.named + " named buildings, " +
      DATA.counts.playable + " distinctive enough to ask";
    $("next").addEventListener("click", next);
    $("pinLock").addEventListener("click", () => lockPin(false));
    $("pinSkip").addEventListener("click", () => lockPin(true));
    $("pinWhole").addEventListener("click", pinWhole);
    $("pinNext").addEventListener("click", nextPin);
    $("thenLock").addEventListener("click", lockThen);
    $("thenNext").addEventListener("click", nextThen);
    $("thenImg").addEventListener("load", fitThen);
    window.addEventListener("resize", () => { if (!$("then").hidden) fitThen(); });
    $("thenYear").addEventListener("input", () => setYear(Number($("thenYear").value)));
    $("thenDown").addEventListener("click", () => setYear(Number($("thenYear").value) - 1));
    $("thenUp").addEventListener("click", () => setYear(Number($("thenYear").value) + 1));
    /* ?seed=N plays a fixed game — for sharing one, and for the screenshot test. */
    const q = new URLSearchParams(location.search).get("seed");
    /* ?pin=N plays a fixed map game, the same way. */
    const pq = new URLSearchParams(location.search).get("pin");
    /* ?then=N plays a fixed photo game. */
    const tq = new URLSearchParams(location.search).get("then");
    if (q !== null && /^\d+$/.test(q)) {
      day = G.campusDay();
      start(Number(q) >>> 0, "Game #" + (Number(q) >>> 0), false);
    } else if (pq !== null && /^\d+$/.test(pq)) {
      day = G.campusDay();
      startPin(Number(pq) >>> 0, "Map game #" + (Number(pq) >>> 0));
    } else if (tq !== null && /^\d+$/.test(tq)) {
      day = G.campusDay();
      startThen(Number(tq) >>> 0, "Photo game #" + (Number(tq) >>> 0));
    } else {
      openDaily();
    }
  })();

  function openDaily() {
    day = G.campusDay();
    const label = "Today’s ten · " + day;
    const stored = loadHist().days[day];
    const from = G.resume(stored, G.pickRounds(DATA.buildings, G.seedFor(day), ROUNDS));
    if (!from && G.complete(stored)) {
      /* Finished today on data that has since changed: still finished. */
      daily = true;
      renderEnd(stored, label, true);
    } else {
      start(G.seedFor(day), label, true, from);
    }
  }
})();
