"use strict";
/* Family sync: one "family code" shares all profiles, history and the weekly league between devices and homes.
   Backend: Firebase Realtime Database over plain REST (no SDK, no login, works on old TV browsers).
   Layout under /families/<10-digit code>:
     info            {created}
     p/<profileId>   profile without its history (+ upd = upload time), or {del: time} once deleted
     h/<profileId>/r<t>  one history record per workout (t = finish time in ms, unique per profile)
   Offline first: localStorage stays the copy the app reads and writes. A sync cycle pulls, merges, then pushes
   what changed. Settings: an unsynced local edit wins, otherwise the cloud copy. History: union of records,
   so no workout is ever lost. */

/* Firebase Realtime Database of the family project. Empty = the family feature stays hidden. */
const SYNC_DB = window.CHAIRFIT_DB || "https://chair-fit-96134-default-rtdb.europe-west1.firebasedatabase.app";
const MAX_PROFILES = 10;
const HIST_CAP = 400;

const Sync = {
  st: "idle",            /* idle | busy | offline | error */
  base: {},              /* profileId -> profile JSON (without hist/upd) as last seen, to spot local edits */
  busy: false, again: false, timer: null,
  onChange: null,        /* set by app.js: called after a pull changed something */

  enabled() { return !!SYNC_DB; },
  fam() { return Store.d.fam || null; },
  code() { const f = this.fam(); return f ? f.code : ""; },
  pretty(c) { c = c || this.code(); return c.slice(0, 5) + "-" + c.slice(5); },
  link(c) { return location.origin + location.pathname + "?family=" + (c || this.code()); },
  url(code, path) { return SYNC_DB.replace(/\/+$/, "") + "/families/" + code + (path ? "/" + path : "") + ".json"; },
  clean(s) { return String(s || "").replace(/\D/g, ""); },
  valid(c) { return /^[1-9][0-9]{9}$/.test(c); },

  meta(p) { const m = {}; Object.keys(p).forEach(k => { if (k !== "hist" && k !== "upd") m[k] = p[k]; }); return m; },
  /* key-order independent JSON, so a cloud copy (keys come back sorted) compares equal to the local one */
  stable(v) { return v && typeof v === "object" ? (Array.isArray(v) ? "[" + v.map(x => this.stable(x)).join(",") + "]" : "{" + Object.keys(v).sort().filter(k => v[k] !== undefined && v[k] !== null).map(k => JSON.stringify(k) + ":" + this.stable(v[k])).join(",") + "}") : JSON.stringify(v); },
  sig(p) { return this.stable(this.meta(p)); },

  /* ---------------------------------------------------------------- local bookkeeping */
  init() { Store.d.profiles.forEach(p => { this.base[p.id] = this.sig(p); }); },
  /* called from Store.save(): any profile whose settings changed is queued for upload */
  touch() {
    const f = this.fam(); if (!f) return;
    Store.d.profiles.forEach(p => {
      const s = this.sig(p);
      if (this.base[p.id] !== s) { f.dirty[p.id] = 1; this.base[p.id] = s; }
    });
  },
  forget(id) { const f = this.fam(); delete this.base[id]; if (!f) return; f.gone[id] = Date.now(); delete f.dirty[id]; },
  schedule(ms) {
    if (!this.enabled() || !this.code()) return;
    clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), ms == null ? 1500 : ms);
  },

  /* ---------------------------------------------------------------- network */
  req(method, url, body) {
    const opt = { method, cache: "no-store" };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers = { "Content-Type": "application/json" }; }
    const call = fetch(url, opt).then(r => { if (!r.ok) throw new Error("http " + r.status); return r.json(); });
    const limit = new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 20000));
    return Promise.race([call, limit]);
  },

  /* ---------------------------------------------------------------- merge remote -> local */
  /* No clock comparisons anywhere (TV clocks drift): a profile with an unpushed local edit keeps its local
     settings; otherwise the cloud copy is taken. History records are never overwritten, only added. */
  merge(remote) {
    const f = this.fam(), rp = (remote && remote.p) || {}, rh = (remote && remote.h) || {};
    let changed = false;
    this.rk = {};
    Object.keys(rh).forEach(id => { this.rk[id] = {}; Object.keys(rh[id] || {}).forEach(k => { this.rk[id][k] = 1; }); });
    Object.keys(rp).forEach(id => {
      const r = rp[id]; if (!r || typeof r !== "object") return;
      const local = Store.get(id);
      if (r.del) {                                   /* deleted on another device */
        if (local) { Store.d.profiles = Store.d.profiles.filter(p => p.id !== id); if (Store.d.last === id) Store.d.last = null; changed = true; }
        delete this.base[id]; delete f.dirty[id]; return;
      }
      if (f.gone[id]) return;                        /* deleted here, tombstone not pushed yet */
      const recs = Object.keys(rh[id] || {}).map(k => rh[id][k]).filter(x => x && x.t);
      if (!local) {
        const p = Store.fix(Object.assign({}, r, { id, hist: [] }));
        p.hist = this.union([], recs);
        Store.d.profiles.push(p); this.base[id] = this.sig(p); changed = true; return;
      }
      if (!f.dirty[id]) {
        const cur = this.sig(local), rem = Store.fix(Object.assign({}, r, { id, hist: [] }));
        if (this.sig(rem) !== cur) {
          Object.keys(local).forEach(k => { if (k !== "hist") delete local[k]; });
          Object.keys(rem).forEach(k => { if (k !== "hist") local[k] = rem[k]; });
          this.base[id] = this.sig(local); changed = true;
        }
      }
      const n = local.hist.length, merged = this.union(local.hist, recs);
      if (merged.length !== n || merged[merged.length - 1] !== local.hist[n - 1]) { local.hist = merged; changed = true; }
    });
    if (Store.d.profiles.length > 1) Store.d.profiles.sort((a, b) => (a.created || 0) - (b.created || 0));
    return changed;
  },
  union(a, b) {
    const m = {}; a.concat(b).forEach(x => { if (x && x.t) m[x.t] = m[x.t] || Store.fixRec(x); });
    const out = Object.keys(m).map(k => m[k]).sort((x, y) => x.t - y.t);
    return out.length > HIST_CAP ? out.slice(-HIST_CAP) : out;
  },
  rkey(x) { return "r" + x.t; },

  /* ---------------------------------------------------------------- push local -> remote
     Pushes edited profiles, every local workout the cloud does not have yet (checked against the pull
     that just happened), and deletions. One multi-path PATCH, so it lands all or nothing. */
  push() {
    const f = this.fam(), up = {}, sent = [], rk = this.rk || {};
    Object.keys(f.dirty).forEach(id => {
      const p = Store.get(id); if (!p) { delete f.dirty[id]; return; }
      const m = this.meta(p); m.upd = Date.now(); up["p/" + id] = m; sent.push([id, this.sig(p)]);
    });
    Store.d.profiles.forEach(p => {
      const have = rk[p.id] || {};
      p.hist.forEach(x => { const k = this.rkey(x); if (!have[k]) up["h/" + p.id + "/" + k] = x; });
    });
    const gone = Object.keys(f.gone);
    gone.forEach(id => { up["p/" + id] = { del: f.gone[id] }; up["h/" + id] = null; });
    if (!Object.keys(up).length) return Promise.resolve();
    return this.req("PATCH", this.url(f.code), up).then(() => {
      sent.forEach(([id, s]) => { const p = Store.get(id); if (!p || this.sig(p) === s) delete f.dirty[id]; });
      gone.forEach(id => { delete f.gone[id]; });
      Object.keys(up).forEach(k => { const m = /^h\/([^/]+)\/(.+)$/.exec(k); if (m) { (rk[m[1]] = rk[m[1]] || {})[m[2]] = 1; } });
      this.rk = rk;
    });
  },

  /* ---------------------------------------------------------------- one full cycle */
  run() {
    if (!this.enabled() || !this.code()) return Promise.resolve();
    if (this.busy) { this.again = true; return Promise.resolve(); }
    if (typeof Player !== "undefined" && (Player.active || (typeof GPlayer !== "undefined" && GPlayer.active))) { this.schedule(20000); return Promise.resolve(); }
    this.busy = true; this.st = "busy"; this.paint();
    const code = this.code();
    let changed = false;
    return this.req("GET", this.url(code)).then(remote => {
      if (this.code() !== code) return;
      changed = this.merge(remote);
      Store.saveLocal();
      return this.push();
    }).then(() => {
      if (this.code() !== code) return;
      this.fam().at = Date.now(); this.st = "idle"; Store.saveLocal();
    }).catch(() => {
      this.st = navigator.onLine === false ? "offline" : "error";
      clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 30000);
    }).then(() => {
      this.busy = false; this.paint();
      if (changed && this.onChange) this.onChange();
      if (this.again) { this.again = false; this.schedule(300); }
    });
  },

  /* ---------------------------------------------------------------- join / create / leave */
  blankFam(code) { return { code, dirty: {}, gone: {}, at: 0 }; },
  /* every local profile is queued, so what this device already has is copied up and nothing is lost */
  queueAll() { const f = this.fam(); Store.d.profiles.forEach(p => { f.dirty[p.id] = 1; this.base[p.id] = this.sig(p); }); },
  create() {
    const a = new Uint32Array(2); (window.crypto || window.msCrypto).getRandomValues(a);
    const code = String(1 + a[0] % 9) + String(a[1] % 1e9).padStart(9, "0");
    return this.req("PUT", this.url(code, "info"), { created: Date.now() }).then(() => {
      Store.d.fam = this.blankFam(code); this.queueAll(); Store.saveLocal();
      return this.run();
    });
  },
  /* joining: profiles with the same name as one already in the family are merged into it (history kept) */
  join(raw) {
    const code = this.clean(raw);
    if (!this.valid(code)) return Promise.reject(new Error("format"));
    return this.req("GET", this.url(code)).then(remote => {
      if (!remote || !remote.info) throw new Error("notfound");
      Store.d.fam = this.blankFam(code);
      const rp = remote.p || {}, byName = {}, norm = s => String(s || "").trim().toLowerCase();
      Object.keys(rp).forEach(id => { if (rp[id] && !rp[id].del && rp[id].name) byName[norm(rp[id].name)] = id; });
      const twins = Store.d.profiles.map(p => [p, byName[norm(p.name)]]).filter(x => x[1] && x[1] !== x[0].id);
      this.queueAll();
      twins.forEach(([p]) => { delete Store.d.fam.dirty[p.id]; });
      this.merge(remote);
      const joined = [];
      twins.forEach(([p, rid]) => {
        const t = Store.get(rid); if (!t) return;
        t.hist = this.union(t.hist, p.hist);
        Store.d.profiles = Store.d.profiles.filter(x => x !== p); delete this.base[p.id];
        if (Store.d.last === p.id) Store.d.last = rid;
        if (typeof ME !== "undefined" && ME === p) ME = t;
        joined.push(t.name);
      });
      Store.saveLocal();
      return this.run().then(() => joined);
    });
  },
  leave() { Store.d.fam = null; clearTimeout(this.timer); this.st = "idle"; Store.saveLocal(); this.paint(); },

  /* ---------------------------------------------------------------- status text */
  ago(t) {
    const s = Math.round((Date.now() - t) / 1000);
    return s < 45 ? "עכשיו" : s < 3600 ? "לפני " + Math.max(1, Math.round(s / 60)) + " דק'" : s < 86400 ? "לפני " + Math.round(s / 3600) + " שע'" : "לפני " + Math.round(s / 86400) + " ימים";
  },
  label() {
    if (!this.code()) return "לא מחובר למשפחה";
    if (this.st === "busy") return "מסנכרן…";
    if (this.st === "offline") return "אין אינטרנט · יסונכרן כשיחזור";
    if (this.st === "error") return "לא הצלחנו לסנכרן · ננסה שוב";
    const f = this.fam(); return f.at ? "סונכרן " + this.ago(f.at) : "ממתין לסנכרון";
  },
  paint() { document.querySelectorAll("[data-sync-label]").forEach(el => { el.textContent = this.label(); el.dataset.st = this.st; }); }
};

window.addEventListener("online", () => Sync.schedule(500));
document.addEventListener("visibilitychange", () => { if (!document.hidden) Sync.schedule(300); });
setInterval(() => { if (!document.hidden) Sync.run(); }, 60000);
setInterval(() => Sync.paint(), 30000);
