/* =====================================================================
   GUIDED SESSIONS — narrated 60-second clips played back to back.
   Each clip carries its own Hebrew narration (audio track 1). The app's beat music keeps running underneath and is
   ducked while the narrator speaks (narration windows come from the clip index: G_CLIPS[i].narr = [[start,end],...]).
   Videos live on this site (gclips/, 854x480, Hebrew track only). They used to be GitHub Release assets, but those are
   served as application/octet-stream "attachment", which iPhone Safari and the LG TV will not play (black screen).
   One <video> element for the whole session: iOS lets an element play with sound only after a tap started it, and that
   permission stays with the element, so the next clip is loaded into the same element during the rest.
   ===================================================================== */
const G_BASE = new URLSearchParams(location.search).get("gbase") || "gclips/"; /* ?gbase= test hook */
const G_REST = 15;                                         /* seconds between clips */
const GC = {}; G_CLIPS.forEach(c => GC[c.id] = c);
const gSrc = c => G_BASE + encodeURIComponent(c.f);
const G_ORDER = ["morning-joints", "posture", "independent", "arms-shoulders", "core", "belly-fat", "stronger-legs", "standup", "bad-knees", "hip-pain", "balance", "heart", "men-strength", "evening-sleep"];

/* next guided session: the first one in the list this profile has not done yet (then starts over) */
function gNext(p) {
  const done = new Set(p.hist.filter(h => h.g).map(h => h.g));
  const all = G_ORDER.flatMap(set => G_SESS.filter(s => s.set === set));
  return all.find(s => !done.has(s.id)) || all[(p.hist.filter(h => h.g).length) % all.length];
}
function gHomeCard(p) {
  const s = gNext(p);
  return `<section class="card" style="margin-top:1.2rem;border-top:.35rem solid var(--sky)">
    <div class="kicker" style="color:var(--sky)">🎬 אימון מודרך עם מדריך מדבר</div>
    <h2>${s.emoji} ${esc(s.name)}</h2>
    <p class="muted">${s.clips.length} תרגילים · כ-${s.min} דקות · ${s.clips.slice(0, 4).map(id => esc(GC[id].he)).join(" · ")}${s.clips.length > 4 ? " …" : ""}</p><br>
    <div class="row"><button class="btn go" id="gQuick" data-gs="${s.id}">▶ אימון מודרך</button><button class="btn" id="gList">כל ${G_SESS.length} האימונים המודרכים</button></div></section>`;
}

/* ------------------------------------------------------------------ list view */
function viewGuided() {
  const done = new Set(ME.hist.filter(h => h.g).map(h => h.g));
  const groups = G_ORDER.map(set => G_SESS.filter(s => s.set === set)).filter(g => g.length);
  $("#view").innerHTML = `<h1>אימונים מודרכים</h1>
    <p class="muted">אימונים עם מדריך מדבר בעברית ואווטאר שמדגים כל תרגיל. כל תרגיל דקה, ו-${G_REST} שניות מנוחה ביניהם. המוזיקה של האפליקציה מתנמכת אוטומטית כשהמדריך מדבר.</p>
    ${groups.map(g => `<h2 class="lib-group">${g[0].emoji} ${esc(g[0].name.replace(/ · חלק \d+$/, ""))}</h2>
      <div class="lib gsess">${g.map(s => `<button data-gs="${s.id}" class="${done.has(s.id) ? "gdone" : ""}">
        <b>${esc(s.name)}</b><small>${s.clips.length} תרגילים · כ-${s.min} דק'</small>
        <small class="faint">${s.clips.slice(0, 4).map(id => esc(GC[id].he)).join(" · ")}${s.clips.length > 4 ? " …" : ""}</small>
        ${GC[s.clips[0]].tts ? '<small class="faint">🔈 קול עברי סינתטי</small>' : ""}${done.has(s.id) ? '<span class="flag">✓</span>' : ""}</button>`).join("")}</div>`).join("")}`;
  $$("[data-gs]").forEach(b => b.onclick = () => gModal(b.dataset.gs));
}
function gModal(sid) {
  const s = G_SESS.find(x => x.id === sid);
  openModal(`<h2>${s.emoji} ${esc(s.name)}</h2><p class="muted">${s.clips.length} תרגילים · כ-${s.min} דקות${s.focus.length ? " · " + s.focus.map(esc).join(", ") : ""}</p>
    <ol class="how">${s.clips.map(id => `<li>${esc(GC[id].he)}</li>`).join("")}</ol><br>
    <div class="row"><button class="btn go big" id="gGo">▶ מתחילים</button><button class="btn ghost" data-close>סגירה</button></div>`);
  $("#gGo").onclick = () => { closeModal(); GPlayer.start(s); };
  $("#gGo").focus();
}

/* ------------------------------------------------------------------ player */
const GPlayer = {
  active: false, s: null, i: 0, phase: "", restT: 0, paused: false, ducked: false, startedAt: 0, doneClips: 0,
  el() { return $("#gplayer"); }, v() { return $("#gV"); },
  start(s) {
    AudioEng.unlock();
    this.s = s; this.i = 0; this.paused = false; this.active = true; this.startedAt = Date.now(); this.doneClips = 0; this.ducked = false;
    $$("#who,#app,#player").forEach(x => x.hidden = true); this.el().hidden = false; fullscreen();
    try { if (navigator.wakeLock) navigator.wakeLock.request("screen").then(l => this.lock = l).catch(() => { }); } catch (e) { }
    Music.energy = "work"; Music.start(); Music.duck(false);
    this.play(0, true);
    clearInterval(this.tm); this.last = performance.now(); this.tm = setInterval(() => this.loop(), 100);
    $("#gPause").focus({ preventScroll: true });
  },
  play(i, inGesture) {
    this.i = i; this.phase = "clip"; const c = GC[this.s.clips[i]], v = this.v();
    $("#gRest").hidden = true; v.hidden = false;
    if (v.dataset.src !== c.id) { v.dataset.src = c.id; v.src = gSrc(c); try { v.load(); } catch (e) { } }
    else { try { v.currentTime = 0; } catch (e) { } }
    v.muted = false; v.volume = 1;
    const p = v.play(); if (p && p.catch) p.catch(() => { v.muted = true; v.play().catch(() => { }); toast("לחיצה על המסך תפעיל את הקול"); });
    Music.setEnergy("work"); this.ducked = null;
    this.render(); void inGesture;
  },
  rest() {
    this.phase = "rest"; this.restT = G_REST; this.doneClips++; const v = this.v(); try { v.pause(); } catch (e) { }
    Music.duck(false); Music.setEnergy("rest"); this.ducked = false;
    const n = GC[this.s.clips[this.i + 1]];
    $("#gRest").hidden = false; $("#gRestNext").textContent = n.he; $("#gRestTags").textContent = n.tags.filter(t => t !== "מוביליות").slice(0, 3).join(" · ");
    /* load the next clip into the same element now, so it is ready when the rest ends */
    v.hidden = true; v.dataset.src = n.id; v.src = gSrc(n); v.preload = "auto"; try { v.load(); } catch (e) { }
    this.render();
  },
  loop() {
    const now = performance.now(), dt = Math.min(1, (now - this.last) / 1000); this.last = now;
    if (this.paused || !this.active) return;
    if (this.phase === "clip") {
      const v = this.v(), t = v.currentTime || 0, c = GC[this.s.clips[this.i]];
      const speak = c.narr.some(([a, b]) => t >= a - .15 && t <= b + .2);
      if (speak !== this.ducked) { this.ducked = speak; Music.duck(speak); }
      $("#gSec").textContent = Math.max(0, Math.ceil((v.duration || c.dur) - t));
      $("#gProg").style.width = (100 * t / (v.duration || c.dur)).toFixed(1) + "%";
      if (v.ended || t >= (v.duration || c.dur) - .05) { if (this.i + 1 < this.s.clips.length) this.rest(); else this.finish(false); }
    } else if (this.phase === "rest") {
      const before = Math.ceil(this.restT); this.restT -= dt; const sec = Math.ceil(this.restT);
      $("#gRestSec").textContent = Math.max(0, sec);
      if (sec !== before && sec <= 3 && sec >= 1) Sfx.beep(660, .1, .35);
      if (this.restT <= 0) { Sfx.go(); this.play(this.i + 1); }
    }
    this.total();
  },
  total() {
    const c = GC[this.s.clips[this.i]], v = this.v();
    let left = this.phase === "rest" ? this.restT : Math.max(0, (v.duration || c.dur) - (v.currentTime || 0));
    for (let k = this.i + 1; k < this.s.clips.length; k++) left += GC[this.s.clips[k]].dur + G_REST;
    $("#gTotal").textContent = "נותרו " + fmt(left);
  },
  render() {
    const c = GC[this.s.clips[this.i]], n = GC[this.s.clips[this.i + 1]];
    $("#gTitle").textContent = this.s.emoji + " " + this.s.name;
    $("#gStep").textContent = `תרגיל ${this.i + 1}/${this.s.clips.length}`;
    $("#gNext").innerHTML = n ? `אחר כך: <b>${esc(n.he)}</b>` : "תרגיל אחרון!";
    $("#gMusic").innerHTML = (Music.on ? "🎵" : "🔇") + '<span class="lbl"> מוזיקה</span>';
    $("#gBar").innerHTML = this.s.clips.map((id, k) => `<i class="${k < this.i || (k === this.i && this.phase === "rest") ? "done" : k === this.i ? "now" : ""}"></i>`).join("");
    void c;
  },
  pause() { if (this.paused) return; this.paused = true; Music.stop(); try { this.v().pause(); } catch (e) { } $("#gPaused").hidden = false; $("#gResume").focus(); },
  resume() {
    AudioEng.unlock(); this.paused = false; $("#gPaused").hidden = true; Music.start(); this.ducked = null;
    if (this.phase === "clip") { const v = this.v(); v.muted = false; v.play().catch(() => { }); }
    this.last = performance.now(); $("#gPause").focus({ preventScroll: true });
  },
  togglePause() { this.paused ? this.resume() : this.pause(); },
  skip() {
    if (!this.active) return;
    if (this.phase === "clip") { if (this.i + 1 < this.s.clips.length) this.rest(); else this.finish(false); }
    else this.restT = 0;
    if (this.paused) this.resume();
  },
  toggleMusic() { ME.set.music = !ME.set.music; Store.save(); Music.on = ME.set.music; if (Music.on) { AudioEng.unlock(); Music.start(); this.ducked = null; } else Music.stop(); this.render(); },
  close() {
    this.active = false; clearInterval(this.tm); Music.stop(); Music.duck(false);
    try { this.v().pause(); } catch (e) { }
    try { if (this.lock) this.lock.release(); } catch (e) { } this.lock = null; this.el().hidden = true;
  },
  exit() { if (this.doneClips >= Math.ceil(this.s.clips.length * .6)) return this.finish(true); this.close(); show("app"); go("guided"); toast("האימון נעצר. ממשיכים בפעם הבאה 💪"); },
  finish(partial) {
    if (!partial) this.doneClips = this.s.clips.length;
    const sec = Math.round((Date.now() - this.startedAt) / 1000);
    this.close(); Sfx.fanfare();
    const before = BADGES.filter(b => b.f(stats(ME))).map(b => b.id);
    const rec = { d: dkey(), t: Date.now(), day: "G", g: this.s.id, gname: this.s.name, sec, reps: 0, level: ME.set.level, len: this.s.min, partial: !!partial, main: [] };
    ME.hist.push(rec); if (ME.hist.length > 400) ME.hist = ME.hist.slice(-400); Store.save();
    const after = BADGES.filter(b => b.f(stats(ME)));
    DONE = { rec, fresh: after.filter(b => !before.includes(b.id)) };
    show("app"); go("done");
  }
};

function gInit() {
  $("#gPause").onclick = () => GPlayer.togglePause();
  $("#gSkip").onclick = () => GPlayer.skip();
  $("#gMusic").onclick = () => GPlayer.toggleMusic();
  $("#gResume").onclick = () => GPlayer.resume();
  $("#gSkip2").onclick = () => GPlayer.skip();
  $("#gExit").onclick = () => GPlayer.exit();
  $("#gStage").onclick = () => { const v = $("#gV"); if (GPlayer.active && v.muted) { v.muted = false; v.play().catch(() => { }); } };
}
