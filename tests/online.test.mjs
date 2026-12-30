import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const INDEX_PATH = path.join(REPO_ROOT, "index.html");
const INDEX_HTML = fs.readFileSync(INDEX_PATH, "utf8");
const SCRIPT_SRC = [...INDEX_HTML.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)][0][1];

const ONLINE_SAVE_KEY = "swamiverse_ac_online_save_v2";
const AUTO_REJOIN_KEY = "swamiverse_ac_auto_rejoin_v1";
const LB_KEY = "swamiverse_ashta_chamma_lb_v1";
const CLIENT_TOKEN_KEY = "swamiverse_ac_client_token_v2";

function parseInitialDomHints(html) {
  const checkedIds = new Set();
  for (const m of html.matchAll(/<input\b[^>]*id="([^"]+)"[^>]*>/gi)) {
    if (/\bchecked\b/i.test(m[0])) checkedIds.add(m[1]);
  }
  const allIds = [...new Set([...html.matchAll(/\bid="([^"]+)"/gi)].map(m => m[1]))];
  return { checkedIds, allIds };
}
const HINTS = parseInitialDomHints(INDEX_HTML);

class Emitter {
  constructor() { this._ev = new Map(); }
  on(name, fn) {
    if (!this._ev.has(name)) this._ev.set(name, []);
    this._ev.get(name).push(fn);
  }
  off(name, fn) {
    const arr = this._ev.get(name);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  emit(name, ...args) {
    const arr = this._ev.get(name);
    if (!arr) return;
    for (const fn of [...arr]) fn(...args);
  }
}

class MockConn extends Emitter {
  constructor(owner, peerId, opts, clock) {
    super();
    this.owner = owner;
    this.peer = peerId;
    this.opts = opts;
    this.open = false;
    this._closed = false;
    this._partner = null;
    this._clock = clock;
  }
  send(data) {
    if (!this.open || this._closed) throw new Error("Connection not open");
    const partner = this._partner;
    if (!partner || partner._closed) return;
    let cloned;
    try { cloned = data === undefined ? undefined : JSON.parse(JSON.stringify(data)); }
    catch { cloned = data; }
    this._clock.setTimeout(() => {
      if (!partner._closed) partner.emit("data", cloned);
    }, 1);
  }
  close() {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    const p = this._partner;
    this._partner = null;
    this.emit("close");
    if (p && !p._closed) {
      p._closed = true;
      p.open = false;
      p._partner = null;
      p.emit("close");
    }
  }
  forceLateOpen() {
    this.open = true;
    this.emit("open");
  }
  triggerError(err) {
    this.emit("error", err || new Error("conn error"));
  }
}

class MockBroker {
  constructor() {
    this.peers = new Map();
    this.hangConnectIds = new Set();
    this.unavailableIds = new Set();
    this.alwaysUnavailableId = false;
    this.throwOnNewPeer = false;
    this.throwOnConnect = false;
    this.peerOptsLog = [];
    this.allPeers = [];
    this.seq = 0;
  }
  createPeerClass(tabClock, tabLabel) {
    const broker = this;
    return class MockPeer extends Emitter {
      constructor(id, opts = {}) {
        super();
        if (broker.throwOnNewPeer) throw new Error("Simulated Peer constructor failure");
        this.id = id || `anon-${++broker.seq}`;
        this.opts = opts;
        this.tabLabel = tabLabel;
        this.destroyed = false;
        this.disconnected = false;
        this.open = false;
        this.conns = [];
        this._clock = tabClock;
        broker.peerOptsLog.push({ tabLabel, id: this.id, opts });
        broker.allPeers.push(this);
        tabClock.setTimeout(() => {
          if (this.destroyed) return;
          if (id && (broker.alwaysUnavailableId || broker.peers.has(id) || broker.unavailableIds.has(id))) {
            const err = new Error(`ID "${id}" is taken`);
            err.type = "unavailable-id";
            this.emit("error", err);
            return;
          }
          broker.peers.set(this.id, this);
          this.open = true;
          this.emit("open", this.id);
        }, 5);
      }
      connect(targetId, opts = {}) {
        if (broker.throwOnConnect) throw new Error("Simulated peer.connect failure");
        const clientConn = new MockConn(this, targetId, opts, tabClock);
        this.conns.push(clientConn);
        tabClock.setTimeout(() => {
          if (this.destroyed || clientConn._closed) return;
          const target = broker.peers.get(targetId);
          if (!target || target.destroyed) {
            const err = new Error(`Could not connect to peer ${targetId}`);
            err.type = "peer-unavailable";
            this.emit("error", err);
            return;
          }
          if (broker.hangConnectIds.has(targetId)) {
            return;
          }
          const serverConn = new MockConn(target, this.id, opts, target._clock || tabClock);
          clientConn._partner = serverConn;
          serverConn._partner = clientConn;
          target.conns.push(serverConn);
          target.emit("connection", serverConn);
          tabClock.setTimeout(() => {
            if (clientConn._closed || serverConn._closed) return;
            clientConn.open = true;
            serverConn.open = true;
            clientConn.emit("open");
            serverConn.emit("open");
          }, 5);
        }, 5);
        return clientConn;
      }
      disconnect() {
        if (this.destroyed) return;
        this.disconnected = true;
        broker.peers.delete(this.id);
        this.emit("disconnected", this.id);
      }
      reconnect() {
        if (this.destroyed) return;
        tabClock.setTimeout(() => {
          if (this.destroyed) return;
          this.disconnected = false;
          broker.peers.set(this.id, this);
          this.emit("open", this.id);
        }, 5);
      }
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.open = false;
        if (broker.peers.get(this.id) === this) broker.peers.delete(this.id);
        for (const c of [...this.conns]) c.close();
        this.conns.length = 0;
        this.emit("close");
      }
      simulateSignalingDisconnect() {
        this.disconnected = true;
        this.emit("disconnected", this.id);
      }
      simulateError(type, message) {
        const err = new Error(message || type);
        err.type = type;
        this.emit("error", err);
      }
    };
  }
}

class SharedClock {
  constructor() {
    this.now = 1_700_000_000_000;
    this.nextId = 1;
    this.timers = new Map();
  }
  makeApi(owner) {
    const self = this;
    return {
      setTimeout(fn, ms = 0) {
        const id = self.nextId++;
        self.timers.set(id, { fn, at: self.now + Math.max(0, Number(ms) || 0), interval: null, owner });
        return id;
      },
      clearTimeout(id) { self.timers.delete(id); },
      setInterval(fn, ms = 10) {
        const step = Math.max(1, Number(ms) || 1);
        const id = self.nextId++;
        self.timers.set(id, { fn, at: self.now + step, interval: step, owner });
        return id;
      },
      clearInterval(id) { self.timers.delete(id); }
    };
  }
  advance(ms, maxTicks = 5000) {
    const target = this.now + ms;
    let ticks = 0;
    while (ticks < maxTicks) {
      let next = null;
      let nextId = null;
      for (const [id, t] of this.timers.entries()) {
        if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && id < nextId))) {
          next = t; nextId = id;
        }
      }
      if (!next) break;
      this.now = next.at;
      if (next.interval !== null) next.at = this.now + next.interval;
      else this.timers.delete(nextId);
      ticks++;
      next.fn();
    }
    this.now = target;
  }
  countFor(owner) {
    let timeouts = 0, intervals = 0;
    for (const t of this.timers.values()) {
      if (t.owner === owner) {
        if (t.interval !== null) intervals++;
        else timeouts++;
      }
    }
    return { timeouts, intervals };
  }
}

function makeClassList(initial = "") {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...names) => names.forEach(n => set.add(n)),
    remove: (...names) => names.forEach(n => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) set.add(name); else set.delete(name);
      return Boolean(force);
    },
    contains: n => set.has(n),
    toString: () => [...set].join(" ")
  };
}

function matchesSimple(el, selector) {
  const s = selector.trim();
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith("[")) {
    const m = s.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
    if (!m) return false;
    const v = el.getAttribute(m[1]);
    return m[2] === undefined ? v !== null : v === m[2];
  }
  const attrParts = [...s.matchAll(/\[([a-z0-9_-]+)="([^"]*)"\]/gi)];
  const base = s.replace(/\[[^\]]+\]/g, "");
  if (base.startsWith(".")) {
    if (!el.classList.contains(base.slice(1))) return false;
  } else if (base && el.tagName !== base.toUpperCase()) return false;
  return attrParts.every(m => el.getAttribute(m[1]) === m[2]);
}

function makeEl(tag = "div", id = "") {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  let _className = "";
  let _classList = makeClassList();
  let _innerHTML = "";
  let _textContent = "";
  const el = {
    tagName: tag.toUpperCase(),
    id,
    get className() { return _className; },
    set className(v) { _className = String(v || ""); _classList = makeClassList(_className); },
    get classList() { return _classList; },
    set classList(v) { _classList = v; _className = v.toString(); },
    style: {
      display: "", color: "", borderColor: "", transform: "", opacity: "",
      left: "", top: "", width: "", height: "",
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; }
    },
    dataset: {},
    value: "",
    checked: false,
    disabled: false,
    get textContent() { return _textContent; },
    set textContent(v) { _textContent = String(v ?? ""); },
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { _innerHTML = String(v ?? ""); if (_innerHTML === "") children.length = 0; },
    title: "", placeholder: "", children, childNodes: children, parentNode: null,
    offsetWidth: 100, clientWidth: 260, clientHeight: 180, width: 0, height: 0,
    scrollTop: 0, scrollHeight: 0,
    get firstChild() { return children[0] || null; },
    get options() { return children.filter(c => c.tagName === "OPTION"); },
    appendChild(c) {
      if (c) {
        c.parentNode = el;
        children.push(c);
        if (el.tagName === "SELECT" && c.tagName === "OPTION" && !el.value) el.value = c.value;
      }
      return c;
    },
    append(...ns) { ns.forEach(n => el.appendChild(n)); },
    removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); return c; },
    remove() { if (el.parentNode) el.parentNode.removeChild(el); },
    replaceChildren(...ns) { children.length = 0; ns.forEach(n => el.appendChild(n)); },
    setAttribute(k, v) {
      const sv = String(v);
      attrs.set(k, sv);
      if (k === "id") el.id = sv;
      if (k === "class") el.className = sv;
      if (k === "value") el.value = sv;
      if (k.startsWith("data-")) {
        el.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = sv;
      }
    },
    getAttribute(k) {
      if (k === "id") return el.id;
      if (k === "value") return el.value;
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith("data-")) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (dk in el.dataset) return String(el.dataset[dk]);
      }
      return null;
    },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const a = listeners.get(type); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    dispatchEvent(evt = {}) {
      const e = { type: evt.type || "click", target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
      return true;
    },
    click() { if (!el.disabled) el.dispatchEvent({ type: "click" }); },
    focus() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; },
    getContext() {
      return {
        clearRect() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
        save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, moveTo() {},
        lineTo() {}, closePath() {}, fillText() {}, measureText: () => ({ width: 50 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        roundRect() {}, setTransform() {}
      };
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const parts = sel.trim().split(/\s+/);
      const findDesc = (root, part) => {
        const res = [];
        const visit = node => {
          for (const ch of node.children) {
            if (matchesSimple(ch, part)) res.push(ch);
            visit(ch);
          }
        };
        visit(root);
        return res;
      };
      let current = [el];
      for (const part of parts) {
        const next = [];
        const seen = new Set();
        for (const root of current) {
          for (const m of findDesc(root, part)) {
            if (!seen.has(m)) { seen.add(m); next.push(m); }
          }
        }
        current = next;
      }
      return current;
    },
    closest() { return null; }
  };
  return el;
}

function createTab({
  label, broker, clock,
  href = "https://swamyv21-beep.github.io/ASHTA-CHAMMA/",
  preloadStorage = {}, peerEnabled = true, clipboardLog = null
}) {
  const els = new Map();
  const getEl = (id, tag = "div") => {
    if (!els.has(id)) els.set(id, makeEl(tag, id));
    return els.get(id);
  };
  for (const id of HINTS.allIds) {
    const e = getEl(id, id.startsWith("opt") || id === "netBoardSize" || id === "netPlayerToken" ? "select" : "div");
    if (HINTS.checkedIds.has(id)) e.checked = true;
  }
  getEl("optTurnTimer").value = "0";
  getEl("optBotDifficulty").value = "medium";
  getEl("optPhysicsSurface").value = "mud";
  getEl("netBoardSize").value = "5";
  getEl("netAutoRejoinOpt").checked = true;
  getEl("optAutoRejoin").checked = true;
  getEl("netFillBots").checked = true;
  for (const sid of ["screen-home", "screen-setup", "screen-online", "screen-game"]) {
    getEl(sid).classList.add("screen");
  }
  getEl("screen-home").classList.add("active");

  const storage = new Map(Object.entries(preloadStorage));
  const localStorage = {
    getItem: k => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };
  const winListeners = new Map();
  const docListeners = new Map();
  const body = makeEl("body", "body");
  const docEl = makeEl("html", "html");
  docEl.setAttribute("data-theme", "mud");
  const document = {
    documentElement: docEl,
    body,
    hidden: false,
    activeElement: body,
    getElementById: id => els.get(id) || null,
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    querySelector: sel => document.querySelectorAll(sel)[0] || null,
    querySelectorAll: sel => {
      const out = [];
      const seen = new Set();
      for (const e of els.values()) {
        if (matchesSimple(e, sel) && !seen.has(e)) { seen.add(e); out.push(e); }
        for (const f of e.querySelectorAll(sel)) if (!seen.has(f)) { seen.add(f); out.push(f); }
      }
      return out;
    },
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
    dispatchEvent(evt) { for (const fn of [...(docListeners.get(evt.type) || [])]) fn(evt); }
  };

  const urlObj = new URL(href);
  const clockApi = clock.makeApi(label);
  const windowObj = {
    location: {
      href: urlObj.href, search: urlObj.search, protocol: urlObj.protocol,
      origin: urlObj.origin, pathname: urlObj.pathname, hash: urlObj.hash
    },
    navigator: {
      onLine: true,
      vibrate: () => true,
      clipboard: { writeText: text => { if (clipboardLog) clipboardLog.push(text); return Promise.resolve(); } }
    },
    localStorage,
    document,
    URL,
    URLSearchParams,
    Date: class FakeDate extends Date {
      static now() { return clock.now; }
      constructor(...a) { super(...(a.length ? a : [clock.now])); }
    },
    Math, JSON, console,
    setTimeout: clockApi.setTimeout,
    clearTimeout: clockApi.clearTimeout,
    setInterval: clockApi.setInterval,
    clearInterval: clockApi.clearInterval,
    requestAnimationFrame: fn => clockApi.setTimeout(() => fn(clock.now), 16),
    cancelAnimationFrame: id => clockApi.clearTimeout(id),
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    dispatchEvent(evt) { for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt); },
    AudioContext: null,
    webkitAudioContext: null,
    performance: { now: () => clock.now },
    crypto: { getRandomValues: arr => { for (let i = 0; i < arr.length; i++) arr[i] = (i * 73 + 19) & 0xffffffff; return arr; } },
    history: { replaceState() {} },
    innerWidth: 1280,
    innerHeight: 800
  };

  const RawPeer = peerEnabled ? broker.createPeerClass(clockApi, label) : undefined;
  const PeerCtor = RawPeer ? function(id, opts) { return new RawPeer(id, opts); } : undefined;
  windowObj.Peer = PeerCtor;
  const ctx = vm.createContext({
    ...windowObj,
    window: windowObj,
    globalThis: windowObj,
    self: windowObj,
    Peer: PeerCtor,
    Error, TypeError, RangeError, Map, Set, Array, Object, Number, String, Boolean, RegExp, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
  });

  vm.runInContext(SCRIPT_SRC, ctx, { filename: `index.html[${label}]` });
  return {
    label, els, el: id => els.get(id), api: windowObj.__ASHTA_CHAMMA__,
    window: windowObj, document, storage, clock,
    activeTimers: () => clock.countFor(label),
    getNetPeer: () => [...broker.peers.values()].filter(p => p.tabLabel === label).at(-1) || null,
    getLastCreatedPeer: () => broker.allPeers.filter(p => p.tabLabel === label).at(-1) || null,
    getConnToHost: () => [...broker.peers.values()].find(p => p.tabLabel === label)?.conns?.[0] || null,
    click: id => els.get(id)?.click(),
    activeScreen: () => ["screen-home", "screen-setup", "screen-online", "screen-game"].find(s => els.get(s)?.classList.contains("active")) || null,
    getLeaderboard: () => JSON.parse(storage.get(LB_KEY) || "[]")
  };
}

function setupHostAndGuest(broker, clock, opts = {}) {
  const host = createTab({ label: "host", broker, clock });
  host.el("netPlayerName").value = opts.hostName || "Alice";
  host.el("netPlayerToken").value = opts.hostToken || "chinta";
  host.el("netFillBots").checked = Boolean(opts.fillBots);
  host.el("netBoardSize").value = String(opts.size || 5);
  host.click("btnCreateOnlineRoom");
  clock.advance(50);
  const code = host.el("lobbyRoomCode").textContent;

  const guest = createTab({ label: "g1", broker, clock });
  guest.el("netPlayerName").value = opts.guestName || "Bob";
  guest.el("netPlayerToken").value = opts.guestToken || "gacha";
  guest.el("netJoinCode").value = code;
  guest.click("btnJoinOnlineRoom");
  clock.advance(100);
  return { host, guest, code };
}

/* =========================================================
   1. Lobby sync & room lifecycle (Scenarios 1-4)
   ========================================================= */
test("1. Host creates room, Guest joins, lobby rosters match", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest, code } = setupHostAndGuest(broker, clock);
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.equal(guest.el("lobbyRoomCode").textContent, code);
  assert.ok(host.el("lobbyRoster").innerHTML.includes("Alice"));
  assert.ok(host.el("lobbyRoster").innerHTML.includes("Bob"));
  assert.ok(guest.el("lobbyRoster").innerHTML.includes("Alice"));
  assert.ok(guest.el("lobbyRoster").innerHTML.includes("Bob"));
  assert.equal(host.el("btnStartOnlineMatch").disabled, false);
});

test("2. Full room (4/4) rejects 5th guest and cleanly disconnects it (#9)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const host = createTab({ label: "host", broker, clock });
  host.el("netPlayerName").value = "P1";
  host.click("btnCreateOnlineRoom");
  clock.advance(50);
  const code = host.el("lobbyRoomCode").textContent;

  const guests = [];
  for (let i = 2; i <= 5; i++) {
    const g = createTab({ label: `g${i}`, broker, clock });
    g.el("netPlayerName").value = `P${i}`;
    g.el("netJoinCode").value = code;
    g.click("btnJoinOnlineRoom");
    clock.advance(80);
    guests.push(g);
  }
  const g5 = guests[3];
  assert.match(g5.el("netErr").textContent, /full/i);
  assert.equal(host.el("lobbyRoster").innerHTML.includes("P5"), false);
  // Regression #9: rejected guest disconnects, stops heartbeat, shows rejected badge
  assert.equal(g5.getNetPeer(), null);
  assert.equal(g5.activeTimers().intervals, 0);
  assert.equal(g5.el("netStatusBadge").textContent, g5.api.t("netRejectedBadge"));
  assert.equal(g5.el("btnJoinOnlineRoom").disabled, false);
  assert.equal(g5.el("btnCreateOnlineRoom").disabled, false);
});

test("3. Duplicate name/token accepted cleanly without crashing; whitespace name trimmed & prototype token rejected (#18, #19)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host } = setupHostAndGuest(broker, clock, {
    hostName: "Swami", hostToken: "chinta",
    guestName: "Swami", guestToken: "chinta"
  });
  const roster = host.el("lobbyRoster").innerHTML;
  assert.equal((roster.match(/Swami/g) || []).length, 2);

  // Whitespace-only guest name + prototype-key token
  const g2 = createTab({ label: "g2", broker, clock });
  g2.el("netPlayerName").value = "   ";
  g2.el("netJoinCode").value = host.el("lobbyRoomCode").textContent;
  g2.click("btnJoinOnlineRoom");
  clock.advance(60);
  // Send raw HELLO with whitespace name and prototype token "constructor"
  g2.getConnToHost().send({ type: "HELLO", name: "   ", token: "constructor", playerToken: "valid-token-xyz-99" });
  clock.advance(60);
  assert.equal(g2.api.isValidLobbySlots({ red: { seatId: "red", name: "A", token: "toString", connected: true } }), false);
  assert.equal(g2.api.isValidLobbySlots({ red: { seatId: "red", name: "A", token: "chinta", connected: true } }), true);
  assert.ok(!host.el("lobbyRoster").innerHTML.includes("<strong>   ("));
  assert.ok(!host.el("lobbyRoster").innerHTML.includes("constructor"));
});

test("4. peer-unavailable, unavailable-id retry cap (#7), and signaling disconnect recovery", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  // 4a: peer-unavailable
  const g = createTab({ label: "g_unavail", broker, clock });
  g.el("netJoinCode").value = "NOPE99";
  g.click("btnJoinOnlineRoom");
  clock.advance(50);
  assert.match(g.el("netErr").textContent, /NOPE99/);
  assert.equal(g.el("btnJoinOnlineRoom").disabled, false);
  assert.equal(g.el("btnCreateOnlineRoom").disabled, false);

  // 4b: repeated unavailable-id hits MAX_HOST_ID_RETRIES = 5 cap instead of infinite loop
  const capBroker = new MockBroker();
  capBroker.alwaysUnavailableId = true;
  const hCap = createTab({ label: "h_cap", broker: capBroker, clock });
  hCap.click("btnCreateOnlineRoom");
  clock.advance(500);
  assert.equal(capBroker.peerOptsLog.length, 6, "1 initial attempt + 5 retries = 6 total");
  assert.equal(hCap.el("netStatusBadge").textContent, hCap.api.t("netErrorBadge"));
  assert.equal(hCap.el("netErr").textContent, hCap.api.t("errHostIdRetries"));
  assert.equal(hCap.el("btnCreateOnlineRoom").disabled, false);

  // 4c: single unavailable-id retries cleanly and signaling disconnect recovers
  const h = createTab({ label: "h_retry", broker, clock });
  h.click("btnCreateOnlineRoom");
  clock.advance(2);
  const firstId = broker.peerOptsLog.at(-1).id;
  broker.unavailableIds.add(firstId);
  clock.advance(100);
  const code = h.el("lobbyRoomCode").textContent;
  assert.notEqual(`swamiverse-ac-${code}`, firstId);
  const hostPeer = h.getNetPeer();
  hostPeer.simulateSignalingDisconnect();
  assert.match(h.el("netStatusBadge").textContent, /Reconnect/i);
  clock.advance(3000);
  assert.equal(h.el("netStatusBadge").textContent, h.api.t("netRoomLive"));
});

test("5. Host starts 5x5 & 7x7 matches; stale peer callbacks ignored (#7)", () => {
  for (const size of [5, 7]) {
    const broker = new MockBroker();
    const clock = new SharedClock();
    const { host, guest } = setupHostAndGuest(broker, clock, { size, fillBots: true });
    // Regression #7: simulate rapid old peer firing error after being replaced shouldn't disturb active room
    host.click("btnStartOnlineMatch");
    clock.advance(100);
    assert.equal(host.activeScreen(), "screen-game");
    assert.equal(guest.activeScreen(), "screen-game");
    assert.equal(host.api.getState().size, size);
    assert.equal(guest.api.getState().size, size);
    assert.equal(guest.api.getState().exactFinish, host.api.getState().exactFinish);
    assert.equal(guest.api.getState().captureGate, host.api.getState().captureGate);
    assert.equal(host.el("modeTag").textContent, guest.el("modeTag").textContent);
  }

  // Verify stale peer open/error ignored when openHostPeer is called twice quickly
  const broker = new MockBroker();
  const clock = new SharedClock();
  const h = createTab({ label: "h_race", broker, clock });
  h.click("btnCreateOnlineRoom");
  const p1 = h.getLastCreatedPeer();
  clock.advance(60);
  h.click("btnCreateOnlineRoom");
  const p2 = h.getLastCreatedPeer();
  assert.notEqual(p1, p2);
  clock.advance(60);
  const liveCode = h.el("lobbyRoomCode").textContent;
  p1.emit("error", Object.assign(new Error("stale err"), { type: "network" }));
  assert.equal(h.el("lobbyRoomCode").textContent, liveCode);
  assert.equal(h.el("netStatusBadge").textContent, h.api.t("netRoomLive"));
});

/* =========================================================
   2. Turn enforcement, full gameplay sync & leaderboard (#2, #12)
   ========================================================= */
test("6. Turn enforcement blocks out-of-turn Guest packets and Host UI clicks", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);

  const gConn = guest.getConnToHost();
  const beforeThrows = host.api.getState().stats.throws;
  gConn.send({ type: "REQ_THROW" });
  gConn.send({ type: "REQ_RELEASE" });
  gConn.send({ type: "REQ_MOVE", coinId: "red-1" });
  clock.advance(60);
  assert.equal(host.api.getState().stats.throws, beforeThrows);
  assert.equal(guest.el("btnThrow").disabled, true);

  const hs = host.api.getState();
  hs.turnIndex = 1;
  hs.phase = "await_throw";
  host.api.setState(hs);
  host.click("btnThrow");
  clock.advance(100);
  assert.equal(host.api.getState().stats.throws, beforeThrows);
});

test("7. Multi-turn sync (throw, cut, extra turn, win + stats) records Host online win EXACTLY ONCE (#2)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);

  host.click("btnThrow");
  clock.advance(2500);
  assert.equal(guest.api.getState().stats.throws, 1);

  const hs = host.api.getState();
  const otherId = hs.activeOrder.find(id => id !== "red");
  const routes = host.api.ROUTES_BY_SIZE[5];
  const targetKey = `${routes[hs.players.red.boardSlot][1][0]},${routes[hs.players.red.boardSlot][1][1]}`;
  const victimIdx = routes[hs.players[otherId].boardSlot].findIndex(([r, c]) => `${r},${c}` === targetKey);
  hs.players.red.coins.forEach((c, i) => { c.status = i === 0 ? "active" : "finished"; c.routeIndex = i === 0 ? 0 : 24; });
  hs.players[otherId].coins[0].status = "active";
  hs.players[otherId].coins[0].routeIndex = victimIdx;
  hs.turnIndex = 0;
  hs.phase = "await_move";
  hs.lastThrow = { shells: [1, 0, 0, 0], steps: 1, label: "1", extraTurn: false, canRelease: 1 };
  host.api.setState(hs);
  host.getNetPeer().conns[0].send({ type: "STATE_SYNC", state: hs });
  clock.advance(50);
  host.api.applyLang("en");

  const clickRedSelectable = () => {
    const t = host.el("mugguGrid").querySelectorAll(".token").find(n => n.classList.contains("owner-red") && n.classList.contains("selectable"));
    assert.ok(t, "Expected selectable red token");
    t.click();
    const t2 = host.el("mugguGrid").querySelectorAll(".token").find(n => n.classList.contains("owner-red") && n.classList.contains("selectable"));
    if (t2) t2.click();
  };
  clickRedSelectable();
  clock.advance(3000);
  assert.equal(host.api.getState().stats.cuts, 1);
  assert.equal(guest.api.getState().stats.cuts, 1);
  assert.equal(guest.api.getState().players[otherId].coins[0].status, "home");
  assert.equal(host.api.getState().phase, "await_throw");

  // Finish game for Host (Red)
  const hs2 = host.api.getState();
  hs2.players.red.coins[0].status = "active";
  hs2.players.red.coins[0].routeIndex = 23;
  hs2.turnIndex = 0;
  hs2.phase = "await_move";
  hs2.lastThrow = { shells: [1, 0, 0, 0], steps: 1, label: "1", extraTurn: false, canRelease: 1 };
  host.api.setState(hs2);
  host.getNetPeer().conns[0].send({ type: "STATE_SYNC", state: hs2 });
  clock.advance(50);
  host.api.applyLang("en");
  clickRedSelectable();
  clock.advance(3000);

  assert.equal(host.api.getState().phase, "ended");
  assert.equal(guest.api.getState().phase, "ended");
  assert.ok(host.el("modalWinner").classList.contains("open"));
  assert.ok(guest.el("modalWinner").classList.contains("open"));
  assert.equal(guest.el("btnWinnerRematch").style.display, "none");
  assert.deepEqual(guest.api.getState().stats, host.api.getState().stats);
  // Regression #2: Host leaderboard records online win ONCE, not twice!
  const lbRaw = host.getLeaderboard();
  const lb = Array.isArray(lbRaw) ? lbRaw : Object.values(lbRaw);
  const alice = lb.find(e => e.name === "Alice");
  assert.ok(alice, "Expected Alice on host leaderboard");
  assert.equal(alice.wins, 1, `Expected 1 win recorded, got ${alice.wins}`);
  assert.equal(alice.games, 1, `Expected 1 match recorded, got ${alice.games}`);
});

test("7b. Host queues guest REQ_THROW received during host animation (#12)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);

  // Set state so Guest gets next turn after Host throws a 2 with no active coins
  const hs = host.api.getState();
  hs.turnIndex = 1; // Guest's turn
  hs.phase = "await_throw";
  host.api.setState(hs);
  host.getNetPeer().conns[0].send({ type: "STATE_SYNC", state: hs });
  clock.advance(50);

  // Trigger Guest throw -> host animates; while animating, also verify a 2nd REQ_THROW when host still busy is handled cleanly
  // Specifically simulate Guest sending REQ_THROW right after host begins a move animation that ends on Guest's turn
  const hs2 = host.api.getState();
  hs2.players.red.coins.forEach((c, i) => { c.status = i === 0 ? "active" : "home"; c.routeIndex = i === 0 ? 0 : -1; });
  hs2.turnIndex = 0; // Red (Host)
  hs2.phase = "await_move";
  hs2.lastThrow = { shells: [1, 1, 0, 0], steps: 2, label: "2", extraTurn: false, canRelease: 0 };
  host.api.setState(hs2);
  host.getNetPeer().conns[0].send({ type: "STATE_SYNC", state: hs2 });
  clock.advance(50);
  host.api.applyLang("en");

  // Start Host move animation (transitions turnIndex -> 1, phase -> await_throw)
  const redTok = host.el("mugguGrid").querySelectorAll(".token").find(n => n.classList.contains("owner-red") && n.classList.contains("selectable"));
  redTok.click();
  const redTok2 = host.el("mugguGrid").querySelectorAll(".token").find(n => n.classList.contains("owner-red") && n.classList.contains("selectable"));
  if (redTok2) redTok2.click();
  // Immediately queue guest REQ_THROW while host animation is still running (before advancing clock!)
  const throwsBefore = host.api.getState().stats.throws;
  guest.getConnToHost().send({ type: "REQ_THROW" });
  clock.advance(4500);
  assert.ok(host.api.getState().stats.throws >= throwsBefore + 1, "Queued guest REQ_THROW should drain after host animation finishes");
});

/* =========================================================
   3. Disconnect, reconnect, PING recovery, bot takeover (#15, #16)
   ========================================================= */
test("8. Guest disconnects mid-game, auto-reconnects, restores state; PING recovery updates scoreboard (#16)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);
  host.click("btnThrow");
  clock.advance(2500);

  guest.getConnToHost().close();
  clock.advance(100);
  assert.match(guest.el("netStatusBadge").textContent, /Reconnect/i);
  assert.match(host.el("lobbyRoster").innerHTML, /Reconnecting/i);

  clock.advance(3000);
  assert.equal(guest.el("netStatusBadge").textContent, guest.api.t("netConnectedHost"));
  assert.deepEqual(guest.api.getState(), host.api.getState());
  const savedG = JSON.parse(guest.storage.get(ONLINE_SAVE_KEY));
  assert.ok(savedG && savedG.state);

  // Regression #16: PING recovery during active match refreshes #scoreGrid (not just lobby)
  host.getNetPeer().conns.at(-1).close();
  clock.advance(100);
  const sgHtml = () => host.el("scoreGrid").innerHTML + host.el("scoreGrid").children.map(c => c.innerHTML + c.textContent).join(" ");
  assert.match(sgHtml(), /Reconnecting|🟡/i);
  clock.advance(3500);
  assert.ok(sgHtml().includes("🟢"));
});

test("9. Guest disconnects, Host #btnHostBotTakeover stays enabled even if signaling drops (#16)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);

  const hs = host.api.getState();
  hs.turnIndex = 1;
  hs.phase = "await_throw";
  host.api.setState(hs);
  host.getNetPeer().conns[0].close();
  // Drop Host signaling socket too (regression #16: takeover must NOT be gated on signaling Net.connected)
  host.getNetPeer().simulateSignalingDisconnect();
  clock.advance(100);

  assert.equal(host.el("btnHostBotTakeover").style.display, "inline-flex");
  const throwsBefore = host.api.getState().stats.throws;
  host.click("btnHostBotTakeover");
  clock.advance(2500);
  assert.equal(host.api.getState().stats.throws, throwsBefore + 1);
  if (host.api.getState().phase === "await_move") {
    host.click("btnHostBotTakeover");
    clock.advance(3000);
    assert.ok(host.api.getState().phase === "await_throw" || host.api.getState().turnIndex !== 1);
  }
});

test("10. Guest join 18s timeout cancels, re-enables buttons, ignores late open; isResume stops on peer-unavailable (#15)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const host = createTab({ label: "host", broker, clock });
  host.click("btnCreateOnlineRoom");
  clock.advance(50);
  const code = host.el("lobbyRoomCode").textContent;
  broker.hangConnectIds.add(`swamiverse-ac-${code}`);

  const g = createTab({ label: "g1", broker, clock });
  g.el("netJoinCode").value = code;
  g.click("btnJoinOnlineRoom");
  clock.advance(50);
  assert.equal(g.el("btnJoinOnlineRoom").disabled, true);
  assert.equal(g.el("btnCreateOnlineRoom").disabled, true);
  const pendingConn = g.getConnToHost();

  clock.advance(18500);
  const timeoutBadge = g.el("netStatusBadge").textContent;
  assert.equal(timeoutBadge, g.api.t("netTimeoutBadge"));
  assert.match(g.el("netErr").textContent, /Custom TURN/i);
  assert.equal(g.el("btnJoinOnlineRoom").disabled, false);
  assert.equal(g.el("btnCreateOnlineRoom").disabled, false);
  assert.equal(g.getNetPeer(), null);
  pendingConn.forceLateOpen();
  clock.advance(50);
  assert.equal(g.el("netStatusBadge").textContent, timeoutBadge);

  // Regression #15: isResume stops retrying immediately on peer-unavailable
  const deadBroker = new MockBroker();
  const deadClock = new SharedClock();
  const saved = {
    isHost: false, roomCode: "DEAD99", mySeatId: "yellow", name: "Bob", token: "gacha",
    lobbySlots: {}, state: null, savedAt: deadClock.now
  };
  const gResume = createTab({
    label: "g_res", broker: deadBroker, clock: deadClock,
    preloadStorage: { [ONLINE_SAVE_KEY]: JSON.stringify(saved) }
  });
  gResume.el("resumeStrip").dataset.resumeKind = "online";
  gResume.click("btnResumeSaved");
  deadClock.advance(20000);
  assert.equal(deadBroker.peerOptsLog.length, 1, "Must stop retrying immediately on peer-unavailable");
  assert.equal(gResume.el("btnJoinOnlineRoom").disabled, false);
  assert.equal(gResume.el("netStatusBadge").textContent, gResume.api.t("netErrorBadge"));
});

/* =========================================================
   4. Custom TURN validation, cleanup, schema, desync (#1, #3, #4, #5, #6, #8, #11, #14)
   ========================================================= */
test("11. Custom TURN validation & synchronous Peer/connect throws recover cleanly (#6)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const h = createTab({ label: "turn", broker, clock });

  h.el("customTurnUrl").value = "turn:turn.example.com:3478";
  h.el("customTurnUser").value = "u1";
  h.el("customTurnPass").value = "p1";
  const good = h.api.buildIceConfig();
  assert.equal(good.invalidTurnUrl, false);
  assert.equal(good.config.iceServers[0].urls, "turn:turn.example.com:3478");

  h.el("customTurnUrl").value = "turns:turn.example.com:5349?transport=tcp";
  assert.equal(h.api.buildIceConfig().invalidTurnUrl, false);

  h.el("customTurnUrl").value = "not-a-valid-turn-url";
  const bad = h.api.buildIceConfig();
  assert.equal(bad.invalidTurnUrl, true);
  assert.equal(bad.config.iceServers.some(s => s.urls === "not-a-valid-turn-url"), false);
  h.click("btnCreateOnlineRoom");
  clock.advance(20);
  assert.equal(h.el("netErr").textContent, h.api.t("errInvalidTurnUrl"));
  assert.equal(h.el("btnCreateOnlineRoom").disabled, false);
  assert.equal(h.el("btnJoinOnlineRoom").disabled, false);

  // Sync throw on new Peer()
  const tBroker = new MockBroker();
  tBroker.throwOnNewPeer = true;
  const gSync = createTab({ label: "g_sync", broker: tBroker, clock });
  gSync.el("netJoinCode").value = "ABC123";
  gSync.click("btnJoinOnlineRoom");
  clock.advance(20);
  assert.equal(gSync.el("btnJoinOnlineRoom").disabled, false);
  assert.equal(gSync.el("btnCreateOnlineRoom").disabled, false);
  assert.equal(gSync.el("netStatusBadge").textContent, gSync.api.t("netErrorBadge"));
});

test("12. Leave cleanup (#8), Online→Local teardown (#1), Auto-Rejoin sync (#11), and expired resume TTL (#14)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest } = setupHostAndGuest(broker, clock, { fillBots: false });
  host.click("btnStartOnlineMatch");
  clock.advance(100);

  // Synced auto-rejoin checkboxes (#11)
  guest.el("netAutoRejoinOpt").checked = false;
  guest.el("netAutoRejoinOpt").dispatchEvent({ type: "change" });
  assert.equal(guest.el("optAutoRejoin").checked, false);
  assert.equal(guest.storage.get(AUTO_REJOIN_KEY), "0");

  // Explicit leave clears online state, timers, nav buttons, and reflects Auto-Rejoin OFF honestly (#8)
  guest.click("btnLeaveOnlineRoom");
  clock.advance(100);
  assert.equal(guest.api.getState(), null);
  assert.equal(guest.el("btnNavBoard").style.display, "none");
  assert.equal(guest.el("btnRestart").style.display, "none");
  assert.equal(guest.activeTimers().intervals, 0);
  assert.equal(guest.getNetPeer(), null);
  assert.equal(guest.storage.get(ONLINE_SAVE_KEY), undefined);
  assert.equal(guest.el("netStatusBadge").textContent, guest.api.t("netReadyAutoOff"));

  // Regression #1: Switching directly Online → Local tears down peer, conns, timers & online save
  const lobbyHost = createTab({ label: "lh", broker, clock });
  lobbyHost.click("btnCreateOnlineRoom");
  clock.advance(60);
  const g2 = createTab({ label: "g2", broker, clock });
  g2.el("netJoinCode").value = lobbyHost.el("lobbyRoomCode").textContent;
  g2.click("btnJoinOnlineRoom");
  clock.advance(100);
  assert.equal(g2.activeTimers().intervals, 1);
  g2.click("homeQuick2P");
  clock.advance(200);
  assert.equal(g2.api.getState().mode, "local");
  assert.equal(g2.activeTimers().intervals, 0);
  assert.equal(g2.getNetPeer(), null);
  assert.equal(g2.storage.get(ONLINE_SAVE_KEY), undefined);

  // Regression #14: Expired >2h online session cleared in refreshResumeStrip
  const expired = {
    isHost: false, roomCode: "OLD999", mySeatId: "yellow", name: "Old", token: "gacha",
    lobbySlots: {}, state: null, savedAt: clock.now - 3 * 60 * 60 * 1000
  };
  const gExp = createTab({
    label: "g_exp", broker, clock,
    preloadStorage: { [ONLINE_SAVE_KEY]: JSON.stringify(expired) }
  });
  assert.equal(gExp.el("resumeStrip").classList.contains("show"), false);
  assert.equal(gExp.storage.get(ONLINE_SAVE_KEY), undefined);
});

test("13. Adversarial payloads, seat-hijack protection (#3), schema validation (#4), and anim fallback (#5)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const { host, guest, code } = setupHostAndGuest(broker, clock, {
    guestName: "<img src=x onerror=alert(1)>", fillBots: false
  });
  assert.ok(!host.el("lobbyRoster").innerHTML.includes("<img"));
  assert.ok(host.el("lobbyRoster").innerHTML.includes("&lt;img"));

  // Regression #3: undefined/short playerToken rejected; host playerToken cannot hijack Host slot
  const hostToken = host.storage.get(CLIENT_TOKEN_KEY);
  const gBad = createTab({ label: "gBad", broker, clock });
  gBad.el("netPlayerName").value = "Attacker";
  gBad.el("netJoinCode").value = code;
  gBad.click("btnJoinOnlineRoom");
  clock.advance(60);
  gBad.getConnToHost().send({ type: "HELLO", name: "NoTok", token: "coin", playerToken: undefined });
  clock.advance(60);
  assert.equal(gBad.el("netStatusBadge").textContent, gBad.api.t("netRejectedBadge"));

  const gSpoof = createTab({ label: "gSpoof", broker, clock });
  gSpoof.el("netPlayerName").value = "GuestThree";
  gSpoof.el("netJoinCode").value = code;
  gSpoof.click("btnJoinOnlineRoom");
  clock.advance(60);
  gSpoof.getConnToHost().send({ type: "HELLO", name: "SpoofHost", token: "coin", playerToken: hostToken });
  clock.advance(60);
  assert.equal(gSpoof.el("netStatusBadge").textContent, gSpoof.api.t("netRejectedBadge"));
  assert.ok(host.el("lobbyRoster").innerHTML.includes("Alice"));
  assert.ok(!host.el("lobbyRoster").innerHTML.includes("SpoofHost"));

  // Regression #4: malformed STATE_SYNC / LOBBY_SYNC / WELCOME never crash Guest
  host.click("btnStartOnlineMatch");
  clock.advance(100);
  const hostConn = host.getNetPeer().conns[0];
  hostConn.send(null);
  hostConn.send({});
  hostConn.send({ type: "STATE_SYNC", state: null });
  hostConn.send({ type: "STATE_SYNC", state: { size: 5, surface: "lava", activeOrder: [], players: {} } });
  hostConn.send({ type: "LOBBY_SYNC", slots: null });
  hostConn.send({ type: "WELCOME", seatId: "invalid", slots: {} });
  clock.advance(80);
  assert.ok(guest.api.getState() && guest.api.getState().size === 5);

  // Regression #5: NET_MOVE with valid nextState still syncs even if local animation returns false (desynced coinId)
  const validNext = JSON.parse(JSON.stringify(host.api.getState()));
  validNext.turnNumber = 99;
  hostConn.send({ type: "NET_MOVE", coinId: "nonexistent-999", nextState: validNext });
  clock.advance(100);
  assert.equal(guest.api.getState().turnNumber, 99);
});

test("14. ?room= sanitization (#13), #hash invite URL (#10), and Telugu online strings (#17)", () => {
  const broker = new MockBroker();
  const clock = new SharedClock();
  const copied = [];
  const tab = createTab({
    label: "urlroom", broker, clock,
    href: "https://swamyv21-beep.github.io/ASHTA-CHAMMA/?room=a-b_c12345#section",
    clipboardLog: copied
  });
  assert.equal(tab.el("netJoinCode").value, "ABC123");
  assert.equal(tab.activeScreen(), "screen-online");
  assert.equal(tab.api.sanitizeRoomCode("  k7-m9 p2! "), "K7M9P2");

  // Invalid short room code rejected before connecting
  tab.el("netJoinCode").value = "AB!";
  tab.click("btnJoinOnlineRoom");
  assert.equal(tab.el("netErr").textContent, tab.api.t("errInvalidRoomCode"));
  assert.equal(broker.peerOptsLog.length, 0);

  // #hash URL stripped in buildInviteLink
  const link = tab.api.buildInviteLink("KX2MGU");
  assert.equal(link, "https://swamyv21-beep.github.io/ASHTA-CHAMMA/?room=KX2MGU");
  assert.equal(link.includes("#"), false);

  // Telugu online strings (#17): create room while in Telugu, verify badge & roster, then switch to en
  tab.api.applyLang("te");
  tab.click("btnCreateOnlineRoom");
  clock.advance(60);
  assert.equal(tab.el("netStatusBadge").textContent, tab.api.I18N.te.netRoomLive);
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.te.lobbyYou));
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.te.lobbyHost));
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.te.lobbyConnected));
  tab.api.applyLang("en");
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.en.lobbyYou));
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.en.lobbyHost));
  assert.ok(tab.el("lobbyRoster").innerHTML.includes(tab.api.I18N.en.lobbyConnected));
});
