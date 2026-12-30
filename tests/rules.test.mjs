import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const INDEX_PATH = path.join(REPO_ROOT, "index.html");
const INDEX_HTML = fs.readFileSync(INDEX_PATH, "utf8");

function extractInlineScript(html) {
  const matches = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(matches.length, 1, `Expected exactly 1 inline <script> block, found ${matches.length}`);
  return matches[0][1];
}

function makeClassList(initial = "") {
  const set = new Set(initial.split(/\s+/).filter(Boolean));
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
    contains: name => set.has(name),
    toString: () => [...set].join(" ")
  };
}

function makeElement(tag = "div", id = "") {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const styleObj = {
    display: "",
    color: "",
    borderColor: "",
    transform: "",
    opacity: "",
    left: "",
    top: "",
    width: "",
    height: "",
    setProperty(k, v) { this[k] = v; },
    removeProperty(k) { delete this[k]; }
  };
  let _className = "";
  let _classList = makeClassList();
  let _innerHTML = "";
  const el = {
    tagName: tag.toUpperCase(),
    id,
    get className() { return _className; },
    set className(v) { _className = String(v || ""); _classList = makeClassList(_className); },
    get classList() { return _classList; },
    set classList(v) { _classList = v; _className = v.toString(); },
    style: styleObj,
    dataset: {},
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) {
      _innerHTML = String(v ?? "");
      if (_innerHTML === "") children.length = 0;
    },
    title: "",
    placeholder: "",
    children,
    childNodes: children,
    parentNode: null,
    offsetWidth: 100,
    clientWidth: 260,
    clientHeight: 180,
    width: 0,
    height: 0,
    get firstChild() { return children[0] || null; },
    get options() { return children.filter(c => c.tagName === "OPTION"); },
    appendChild(child) {
      if (child) {
        child.parentNode = el;
        children.push(child);
        if (el.tagName === "SELECT" && child.tagName === "OPTION" && !el.value) {
          el.value = child.value;
        }
      }
      return child;
    },
    append(...nodes) { nodes.forEach(n => el.appendChild(n)); },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      nodes.forEach(n => el.appendChild(n));
    },
    setAttribute(k, v) {
      const sv = String(v);
      attrs.set(k, sv);
      if (k === "id") el.id = sv;
      if (k === "class") { el.className = sv; el.classList = makeClassList(sv); }
      if (k === "value") el.value = sv;
      if (k === "title") el.title = sv;
      if (k === "placeholder") el.placeholder = sv;
      if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[key] = sv;
      }
    },
    getAttribute(k) {
      if (k === "id") return el.id || null;
      if (k === "value") return el.value;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      const list = listeners.get(evt.type) || [];
      list.forEach(fn => fn(evt));
      return true;
    },
    focus() {},
    blur() {},
    click() { el.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} }); },
    select() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 };
    },
    getContext() {
      return {
        clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {},
        fillRect() {}, beginPath() {}, arc() {}, fill() {}, setTransform() {},
        fillStyle: "", globalAlpha: 1
      };
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const found = [];
      const clsMatch = sel.match(/^\.([A-Za-z0-9_-]+)(?:\[data-([a-z-]+)="([^"]*)"\])?$/);
      if (!clsMatch) return found;
      const [, cls, attrKey, attrVal] = clsMatch;
      const walk = node => {
        if (!node) return;
        if (node.classList && node.classList.contains(cls)) {
          if (!attrKey || node.getAttribute(`data-${attrKey}`) === attrVal) found.push(node);
        }
        if (Array.isArray(node.children)) node.children.forEach(walk);
      };
      children.forEach(walk);
      return found;
    }
  };
  return el;
}

function loadApp({ reducedMotion = false, vibrateFn = undefined, search = "", protocol = "file:" } = {}) {
  const inlineScript = extractInlineScript(INDEX_HTML);
  const store = new Map();
  const byId = new Map();

  // Seed all element IDs present in index.html with reasonable default values
  const htmlWithoutStyleAndScript = INDEX_HTML
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");

  for (const m of htmlWithoutStyleAndScript.matchAll(/<([a-z0-9-]+)\b([^>]*?)\bid="([^"]+)"([^>]*)>/gi)) {
    const tag = m[1];
    const attrStr = `${m[2]} ${m[4]}`;
    const id = m[3];
    const el = makeElement(tag, id);
    if (/\bchecked\b/i.test(attrStr)) el.checked = true;
    const valMatch = attrStr.match(/\bvalue="([^"]*)"/i);
    if (valMatch) el.value = valMatch[1];
    if (id === "optPhysicsSurface") el.value = "mud";
    if (id === "optTurnTimer") el.value = "0";
    if (id === "netBoardSize") el.value = "5";
    byId.set(id, el);
  }

  const head = makeElement("head");
  const body = makeElement("body");
  const docEl = makeElement("html");
  docEl.setAttribute("data-theme", "mud");
  docEl.setAttribute("lang", "en");

  const docListeners = new Map();
  const document = {
    documentElement: docEl,
    head,
    body,
    hidden: false,
    activeElement: null,
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) { return makeElement(tag); },
    createElementNS(_ns, tag) { return makeElement(tag); },
    querySelector(sel) {
      if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
      if (sel === 'meta[name="theme-color"]') {
        if (!byId.has("__meta_theme")) byId.set("__meta_theme", makeElement("meta"));
        return byId.get("__meta_theme");
      }
      if (sel.startsWith(".")) {
        return document.querySelectorAll(sel)[0] || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".screen") return ["screen-home", "screen-setup", "screen-online", "screen-game"].map(id => byId.get(id)).filter(Boolean);
      if (/^\.[A-Za-z0-9_-]+(?:\[data-[a-z-]+="[^"]*"\])?$/.test(sel)) {
        const found = [];
        const clsMatch = sel.match(/^\.([A-Za-z0-9_-]+)(?:\[data-([a-z-]+)="([^"]*)"\])?$/);
        const [, cls, attrKey, attrVal] = clsMatch;
        const walk = node => {
          if (!node) return;
          if (node.classList && node.classList.contains(cls)) {
            if (!attrKey || node.getAttribute(`data-${attrKey}`) === attrVal) found.push(node);
          }
          if (Array.isArray(node.children)) node.children.forEach(walk);
        };
        byId.forEach(walk);
        return [...new Set(found)];
      }
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {}
  };

  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: k => { store.delete(String(k)); },
    clear: () => { store.clear(); }
  };

  const vibrateCalls = [];
  const navigator = {
    clipboard: { writeText: async () => {} },
    serviceWorker: { register: async () => ({}) }
  };
  if (typeof vibrateFn === "function") {
    navigator.vibrate = pattern => {
      vibrateCalls.push(pattern);
      return vibrateFn(pattern);
    };
  }

  const winListeners = new Map();
  const windowObj = {
    location: { protocol, search, href: `${protocol}//example.test/${search}`, origin: `${protocol}//example.test`, pathname: "/" },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    matchMedia: q => ({
      matches: reducedMotion && String(q).includes("prefers-reduced-motion"),
      media: q,
      addEventListener() {},
      removeEventListener() {}
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    history: { replaceState() {} },
    navigator,
    localStorage,
    document
  };

  const sandbox = {
    window: windowObj,
    document,
    navigator,
    localStorage,
    location: windowObj.location,
    URLSearchParams,
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    console,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    crypto: globalThis.crypto
  };
  windowObj.self = windowObj;
  windowObj.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(inlineScript, ctx, { filename: "index.html#inline-script" });

  assert.ok(windowObj.__ASHTA_CHAMMA__, "window.__ASHTA_CHAMMA__ must be exported");
  return {
    api: windowObj.__ASHTA_CHAMMA__,
    byId,
    localStorage,
    store,
    vibrateCalls,
    window: windowObj,
    document
  };
}

function makeDraft(spec) {
  const draft = {
    red:    { mode: "off", name: "Red",    token: "chinta" },
    yellow: { mode: "off", name: "Yellow", token: "wood" },
    blue:   { mode: "off", name: "Blue",   token: "pebble" },
    green:  { mode: "off", name: "Green",  token: "glass" }
  };
  for (const [seat, cfg] of Object.entries(spec)) {
    draft[seat] = { ...draft[seat], ...cfg };
  }
  return draft;
}

function findRouteIndex(api, size, slot, targetKey) {
  const route = api.ROUTES_BY_SIZE[size][slot];
  return route.findIndex(([r, c]) => `${r},${c}` === targetKey);
}

// Node's assert/strict deepEqual compares object prototypes strictly, so VM-realm objects/arrays need cloning.
function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// =========================================================================
// 1. MODES & ROUTE GEOMETRY (5×5 and 7×7)
// =========================================================================
test("5x5 and 7x7 MODES geometry and route symmetry invariants", () => {
  const { api } = loadApp();
  const { MODES, ROUTES_BY_SIZE, SEAT_ORDER } = api;

  for (const size of [5, 7]) {
    const cfg = MODES[size];
    const routes = ROUTES_BY_SIZE[size];
    assert.equal(cfg.size, size);
    assert.equal(cfg.coinsPerPlayer, size === 5 ? 4 : 8);
    assert.equal(cfg.outerEndIndex, size === 5 ? 15 : 23);
    assert.equal(cfg.finishIndex, size * size - 1);
    assert.equal(cfg.centerKey, `${(size - 1) / 2},${(size - 1) / 2}`);

    // Outer loop length is 4*(size-1)
    assert.equal(cfg.outerEndIndex + 1, 4 * (size - 1));

    // All 4 seat routes have full length, unique cells, valid bounds, start at slotStarts, end at centerKey
    for (const seat of SEAT_ORDER) {
      const route = routes[seat];
      assert.equal(route.length, size * size, `${size}x${size} ${seat} route length`);
      const keys = route.map(([r, c]) => `${r},${c}`);
      assert.equal(new Set(keys).size, size * size, `${size}x${size} ${seat} route visits every cell once`);
      for (const [r, c] of route) {
        assert.ok(r >= 0 && r < size && c >= 0 && c < size, `coord out of bounds: ${r},${c}`);
      }
      assert.equal(cfg.slotStarts[keys[0]], seat, `${size}x${size} ${seat} start square matches slotStarts`);
      assert.equal(keys[cfg.finishIndex], cfg.centerKey, `${size}x${size} ${seat} ends at center bhandaram`);
      assert.ok(cfg.safeX.has(keys[0]), `${size}x${size} ${seat} start square must be safe`);

      // Consecutive route steps are orthogonally adjacent (Manhattan 1),
      // except 7x7 step 47->48 which enters center diagonally from the inner 3x3 corner (Chebyshev 1).
      for (let i = 1; i < route.length; i++) {
        const dr = Math.abs(route[i][0] - route[i - 1][0]);
        const dc = Math.abs(route[i][1] - route[i - 1][1]);
        if (size === 7 && i === cfg.finishIndex) {
          assert.equal(Math.max(dr, dc), 1, `7x7 ${seat} final step ${i - 1}->${i} not adjacent to center`);
        } else {
          assert.equal(dr + dc, 1, `${size}x${size} ${seat} step ${i - 1}->${i} not orthogonally adjacent`);
        }
      }

      // Inner-lane entry cell (outerEndIndex + 1) is strictly inside outer ring
      const [ir, ic] = route[cfg.outerEndIndex + 1];
      assert.ok(ir > 0 && ir < size - 1 && ic > 0 && ic < size - 1,
        `${size}x${size} ${seat} inner-lane entry (${ir},${ic}) must lie inside outer border`);
    }

    // 7x7 has 4 inner X safe cells in addition to 4 outer start squares
    assert.equal(cfg.safeX.size, size === 5 ? 4 : 8);
  }
});

// =========================================================================
// 2. ENTRY RULES & CONFIGURABLE OPTIONS
// =========================================================================
test("Entry rules, COWRIE_OUTCOMES, 2-player opposite slots, and configurable options", () => {
  const { api } = loadApp();

  // Check cowrie outcome mapping
  assert.deepEqual(plain(api.COWRIE_OUTCOMES[0]), { steps: 8, te: "అష్ట", en: "Ashta", special: true, extraTurn: true });
  assert.equal(api.COWRIE_OUTCOMES[1].steps, 1);
  assert.equal(api.COWRIE_OUTCOMES[1].extraTurn, true);
  assert.equal(api.COWRIE_OUTCOMES[2].steps, 2);
  assert.equal(api.COWRIE_OUTCOMES[2].extraTurn, false);
  assert.equal(api.COWRIE_OUTCOMES[3].steps, 3);
  assert.equal(api.COWRIE_OUTCOMES[3].extraTurn, false);
  assert.equal(api.COWRIE_OUTCOMES[4].steps, 4);
  assert.equal(api.COWRIE_OUTCOMES[4].extraTurn, true);

  // 2 players start opposite each other
  const twoP = api.createMatchState(
    makeDraft({ red: { mode: "human" }, yellow: { mode: "human" } }),
    5,
    "local",
    { surface: "brass", captureGate: false, exactFinish: false, turnTimerSec: 30 }
  );
  assert.deepEqual(plain(twoP.activeOrder), ["red", "yellow"]);
  assert.equal(twoP.players.red.boardSlot, "red");
  assert.equal(twoP.players.yellow.boardSlot, "blue"); // opposite of red
  assert.equal(twoP.surface, "brass");
  assert.equal(twoP.captureGate, false);
  assert.equal(twoP.exactFinish, false);
  assert.equal(twoP.turnTimerSec, 30);

  // Turn timer disabled in online mode even if passed
  const onlineSt = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    5,
    "online",
    { turnTimerSec: 15 }
  );
  assert.equal(onlineSt.turnTimerSec, 0);

  // Entry counts capped by remaining home coins
  for (const [size, shells, expected] of [
    [5, [1, 0, 0, 0], 1], // 1 -> 1
    [5, [1, 1, 0, 0], 0], // 2 -> 0
    [5, [1, 1, 1, 0], 0], // 3 -> 0
    [5, [1, 1, 1, 1], 2], // 4 -> 2
    [5, [0, 0, 0, 0], 4], // 8 -> 4
    [7, [1, 0, 0, 0], 1], // 1 -> 1
    [7, [1, 1, 1, 1], 4], // 4 -> 4
    [7, [0, 0, 0, 0], 8]  // 8 -> 8
  ]) {
    const st = api.createMatchState(makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }), size, "local");
    api.setState(st);
    api.applyThrow(shells);
    if (expected > 0) {
      assert.equal(st.phase, "await_move");
      assert.equal(api.getLegalActions().canRelease, expected, `${size}x${size} roll ${shells} release count`);
    } else {
      assert.equal(st.phase, "await_throw");
      assert.equal(st.turnIndex, 1, `${size}x${size} roll ${shells} with no moves advances turn`);
    }
  }

  // Cap release count when fewer home coins remain
  const cappedSt = api.createMatchState(makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }), 5, "local");
  cappedSt.players.red.coins[0].status = "active";
  cappedSt.players.red.coins[0].routeIndex = 0;
  cappedSt.players.red.coins[1].status = "finished";
  cappedSt.players.red.coins[2].status = "finished";
  api.setState(cappedSt);
  api.applyThrow([0, 0, 0, 0]); // Ashta normally releases 4, only 1 left in home
  assert.equal(api.getLegalActions().canRelease, 1);
});

// =========================================================================
// 3. LEGAL MOVES, CAPTURE GATE & EXACT HOME ENTRY
// =========================================================================
test("Legal moves respect captureGate and exactFinish (overshoot rejected when enabled)", () => {
  const { api } = loadApp();

  // 5x5 captureGate = true loops around outer lane until hasCaptured
  const gateOn = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    5,
    "local",
    { captureGate: true, exactFinish: true }
  );
  api.setState(gateOn);
  const red = gateOn.players.red;
  assert.deepEqual(plain(api.getStepSequence(red, 14, 3)), [15, 0, 1]); // wraps past outerEndIndex (15)

  // Unlocking captureGate allows entering inner lane (16)
  red.hasCaptured = true;
  assert.deepEqual(plain(api.getStepSequence(red, 14, 3)), [15, 16, 17]);

  // captureGate = false enters inner lane immediately without capture
  gateOn.captureGate = false;
  red.hasCaptured = false;
  assert.deepEqual(plain(api.getStepSequence(red, 14, 3)), [15, 16, 17]);

  // exactFinish = true rejects overshoot past finishIndex
  assert.equal(api.getStepSequence(red, 22, 3), null);
  assert.deepEqual(plain(api.getStepSequence(red, 22, 2)), [23, 24]);

  // exactFinish = false clamps to finishIndex
  gateOn.exactFinish = false;
  assert.deepEqual(plain(api.getStepSequence(red, 22, 4)), [23, 24]);

  // getLegalActions omits overshooting coin when exactFinish=true
  gateOn.exactFinish = true;
  red.coins[0].status = "active";
  red.coins[0].routeIndex = 23; // needs exactly 1
  red.coins[1].status = "active";
  red.coins[1].routeIndex = 22; // needs exactly 2
  gateOn.phase = "await_move";
  gateOn.lastThrow = { shells: [1, 1, 0, 0], openCount: 2, ...api.COWRIE_OUTCOMES[2], busted: false };
  const legal = api.getLegalActions();
  assert.equal(legal.moves.length, 1);
  assert.equal(legal.moves[0].coinId, "red-2");
  assert.equal(legal.moves[0].wouldFinish, true);
  assert.equal(legal.moves[0].destIdx, 24);
  assert.equal(legal.moves[0].destKey, "2,2");

  // Same exact-finish check on 7x7 (finishIndex = 48, center = "3,3")
  const st7 = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    7,
    "local",
    { captureGate: false, exactFinish: true }
  );
  api.setState(st7);
  st7.players.red.coins[0].status = "active";
  st7.players.red.coins[0].routeIndex = 46;
  assert.equal(api.getStepSequence(st7.players.red, 46, 3), null);
  assert.deepEqual(plain(api.getStepSequence(st7.players.red, 46, 2)), [47, 48]);
});

// =========================================================================
// 4. CAPTURE / CUTTING VS SAFE SQUARES & BHANDARAM IMMUNITY
// =========================================================================
test("resolveCuts cuts enemies on non-safe cells and respects safe/center immunity", () => {
  const { api } = loadApp();
  const st = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    5,
    "local"
  );
  api.setState(st);

  // Place two blue coins on non-safe outer cell "0,1" (red idx 1)
  const blueIdx = findRouteIndex(api, 5, "blue", "0,1");
  assert.ok(blueIdx >= 0);
  st.players.blue.coins[0].status = "active";
  st.players.blue.coins[0].routeIndex = blueIdx;
  st.players.blue.coins[1].status = "active";
  st.players.blue.coins[1].routeIndex = blueIdx;

  // Also place one red coin there to ensure self-coins are NOT cut
  st.players.red.coins[0].status = "active";
  st.players.red.coins[0].routeIndex = 1;

  assert.equal(api.isSafe("0,1"), false);
  const hits = api.resolveCuts(st.players.red, "0,1");
  assert.equal(hits.length, 2);
  assert.equal(st.players.blue.coins[0].status, "home");
  assert.equal(st.players.blue.coins[0].routeIndex, null);
  assert.equal(st.players.blue.coins[1].status, "home");
  assert.equal(st.players.red.coins[0].status, "active");
  assert.equal(st.players.red.hasCaptured, true);
  assert.equal(st.players.red.cuts, 2);
  assert.equal(st.stats.cuts, 2);

  // Safe X cell immunity (5x5 start "4,2" and center "2,2")
  assert.equal(api.isSafe("4,2"), true);
  assert.equal(api.isSafe("2,2"), true);
  st.players.blue.coins[2].status = "active";
  st.players.blue.coins[2].routeIndex = 0; // blue start "4,2"
  assert.deepEqual(plain(api.resolveCuts(st.players.red, "4,2")), []);
  assert.equal(st.players.blue.coins[2].status, "active");

  st.players.blue.coins[3].status = "active";
  st.players.blue.coins[3].routeIndex = 24; // center "2,2"
  assert.deepEqual(plain(api.resolveCuts(st.players.red, "2,2")), []);
  assert.equal(st.players.blue.coins[3].status, "active");

  // 7x7 inner safe X cell immunity ("1,1")
  const st7 = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    7,
    "local"
  );
  api.setState(st7);
  assert.equal(api.isSafe("1,1"), true);
  assert.equal(api.isSafe("3,3"), true);
  assert.equal(api.isSafe("0,2"), false);
  const blueInnerSafe = findRouteIndex(api, 7, "blue", "1,1");
  st7.players.blue.coins[0].status = "active";
  st7.players.blue.coins[0].routeIndex = blueInnerSafe;
  assert.deepEqual(plain(api.resolveCuts(st7.players.red, "1,1")), []);
  assert.equal(st7.players.blue.coins[0].status, "active");
});

// =========================================================================
// 5. EXTRA TURNS & 3× SPECIAL STREAK BUST
// =========================================================================
test("Extra turns, 3x consecutive special roll bust, and no-move bonus roll", () => {
  const { api } = loadApp();
  const st = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    5,
    "local"
  );
  api.setState(st);

  // Two consecutive Ashta (8) keep turn active
  api.applyThrow([0, 0, 0, 0]);
  assert.equal(st.streakNum, 8);
  assert.equal(st.streakCount, 1);
  assert.equal(st.lastThrow.busted, false);

  api.applyThrow([0, 0, 0, 0]);
  assert.equal(st.streakCount, 2);
  assert.equal(st.lastThrow.busted, false);

  // Third consecutive Ashta busts and advances turn to Blue
  api.applyThrow([0, 0, 0, 0]);
  assert.equal(st.turnIndex, 1);
  assert.equal(st.turnNumber, 2);
  assert.equal(st.phase, "await_throw");
  assert.equal(st.streakCount, 0);
  assert.equal(st.streakNum, null);

  // Different special roll resets streak count to 1 instead of busting
  api.applyThrow([1, 1, 1, 1]); // 4
  api.applyThrow([1, 1, 1, 1]); // 4 (streak 2)
  api.applyThrow([1, 0, 0, 0]); // 1 (resets to streak 1)
  assert.equal(st.turnIndex, 1);
  assert.equal(st.streakNum, 1);
  assert.equal(st.streakCount, 1);

  // Normal roll (2 or 3) clears streak
  api.applyThrow([1, 1, 0, 0]); // 2
  assert.equal(st.streakNum, null);
  assert.equal(st.streakCount, 0);

  // When all coins are finished/blocked and player rolls special 4 (no legal move), grants extra turn
  const noMoveSt = api.createMatchState(
    makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
    5,
    "local",
    { exactFinish: true }
  );
  noMoveSt.players.red.coins.forEach((c, i) => {
    if (i < 3) { c.status = "finished"; c.routeIndex = 24; }
    else { c.status = "active"; c.routeIndex = 23; } // needs exact 1
  });
  api.setState(noMoveSt);
  api.applyThrow([1, 1, 1, 1]); // roll 4 -> cannot move, cannot release, extraTurn!
  assert.equal(noMoveSt.turnIndex, 0);
  assert.equal(noMoveSt.phase, "await_throw");
  assert.equal(noMoveSt.stats.extraTurns, 1);
  assert.equal(noMoveSt.stats.throws, 1);
});

// =========================================================================
// 6. WINNER DETECTION
// =========================================================================
test("Winner detection flags exact final coin and index.html handles win state cleanly", () => {
  const { api } = loadApp();
  for (const size of [5, 7]) {
    const cfg = api.MODES[size];
    const st = api.createMatchState(
      makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
      size,
      "local",
      { captureGate: false, exactFinish: true }
    );
    st.players.red.coins.forEach((c, i) => {
      if (i < cfg.coinsPerPlayer - 1) { c.status = "finished"; c.routeIndex = cfg.finishIndex; }
      else { c.status = "active"; c.routeIndex = cfg.finishIndex - 1; }
    });
    api.setState(st);
    api.applyThrow([1, 0, 0, 0]); // roll 1 -> exact finish of last coin
    const legal = api.getLegalActions();
    assert.equal(legal.canRelease, 0);
    assert.equal(legal.moves.length, 1);
    assert.equal(legal.moves[0].wouldFinish, true);
    assert.equal(legal.moves[0].destIdx, cfg.finishIndex);
    assert.equal(legal.moves[0].destKey, cfg.centerKey);
    // Not all finished yet
    assert.equal(st.players.red.coins.every(c => c.status === "finished"), false);
    // After finishing the final coin, every coin is finished
    st.players.red.coins[cfg.coinsPerPlayer - 1].status = "finished";
    assert.equal(st.players.red.coins.every(c => c.status === "finished"), true);
  }

  // Verify both local and online move handlers check all-finished & set winnerId/ended/endTime
  const winChecks = INDEX_HTML.match(/p\.coins\.every\(c => c\.status === "finished"\)\)\s*\{\s*state\.winnerId = p\.id;\s*state\.phase = "ended";\s*ensureStats\(state\)\.endTime = Date\.now\(\);/g) || [];
  assert.equal(winChecks.length, 2, "Expected both local and online win checks to set winnerId, phase='ended', and stats.endTime");
});

// =========================================================================
// 7. SMARTER BOT AI & THREAT DETECTION
// =========================================================================
test("chooseBotAction prefers finishing, capturing, safe squares, and never returns illegal moves", () => {
  const { api } = loadApp();

  // (a) With 0 active coins and Ashta (8), bot releases coins
  let st = api.createMatchState(makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }), 5, "local");
  api.setState(st);
  api.applyThrow([0, 0, 0, 0]);
  assert.deepEqual(plain(api.chooseBotAction()), { kind: "release" });

  // (b) Prefers exact finish over normal move or release
  st = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { captureGate: false, exactFinish: true }
  );
  st.players.red.coins[0].status = "active";
  st.players.red.coins[0].routeIndex = 23; // 1 step to finish
  st.players.red.coins[1].status = "active";
  st.players.red.coins[1].routeIndex = 5;
  api.setState(st);
  api.applyThrow([1, 0, 0, 0]);
  assert.deepEqual(plain(api.chooseBotAction()), { kind: "move", coinId: "red-1" });

  // (c) Prefers capturing an enemy token over a normal safe advance
  st = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { captureGate: true, exactFinish: true }
  );
  st.players.red.coins[0].status = "active";
  st.players.red.coins[0].routeIndex = 1; // +2 -> idx 3 ("1,0") captures blue
  st.players.red.coins[1].status = "active";
  st.players.red.coins[1].routeIndex = 2; // +2 -> idx 4 ("2,0") safe square
  const blueTargetIdx = findRouteIndex(api, 5, "blue", "1,0");
  st.players.blue.coins[0].status = "active";
  st.players.blue.coins[0].routeIndex = blueTargetIdx;
  api.setState(st);
  api.applyThrow([1, 1, 0, 0]); // roll 2
  assert.deepEqual(plain(api.chooseBotAction()), { kind: "move", coinId: "red-1" });

  // (d) isKeyThreatened detects enemy 1-4 steps behind on non-safe cell, never on safe cell
  st = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { captureGate: false, exactFinish: true }
  );
  const blueChaserIdx = findRouteIndex(api, 5, "blue", "0,4"); // 1 step behind "0,3"
  st.players.blue.coins[0].status = "active";
  st.players.blue.coins[0].routeIndex = blueChaserIdx;
  api.setState(st);
  assert.equal(api.isKeyThreatened("red", "0,3"), true);
  assert.equal(api.isKeyThreatened("red", "0,2"), false); // safe square
  assert.equal(api.isKeyThreatened("red", "2,2"), false); // center safe

  // (e) Prefers unthreatened square over stepping into threat when both are non-safe
  st = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { captureGate: false, exactFinish: true }
  );
  st.players.red.coins[0].status = "active";
  st.players.red.coins[0].routeIndex = 13; // +2 -> idx 15 ("0,3") threatened by blue at "0,4"
  st.players.red.coins[1].status = "active";
  st.players.red.coins[1].routeIndex = 9;  // +2 -> idx 11 ("3,4") safe from blue at "0,4"
  st.players.blue.coins[0].status = "active";
  st.players.blue.coins[0].routeIndex = blueChaserIdx;
  api.setState(st);
  api.applyThrow([1, 1, 0, 0]); // roll 2
  assert.equal(api.isKeyThreatened("red", "0,3"), true);
  assert.equal(api.isKeyThreatened("red", "3,4"), false);
  assert.deepEqual(plain(api.chooseBotAction()), { kind: "move", coinId: "red-2" });

  // (f) Deterministic fuzz across 5x5 & 7x7: never returns an illegal action
  let seed = 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const shellOpts = [[1,0,0,0], [1,1,0,0], [1,1,1,0], [1,1,1,1], [0,0,0,0]];

  for (const size of [5, 7]) {
    const cfg = api.MODES[size];
    for (let trial = 0; trial < 40; trial++) {
      const fz = api.createMatchState(
        makeDraft({ red: { mode: "bot" }, yellow: { mode: "bot" }, blue: { mode: "bot" }, green: { mode: "bot" } }),
        size,
        "local",
        { captureGate: trial % 2 === 0, exactFinish: trial % 3 !== 0 }
      );
      fz.activeOrder.forEach(sid => {
        const pl = fz.players[sid];
        pl.hasCaptured = rand() > 0.5;
        pl.coins.forEach(c => {
          const r = rand();
          if (r < 0.3) { c.status = "home"; c.routeIndex = null; }
          else if (r < 0.85) { c.status = "active"; c.routeIndex = Math.floor(rand() * cfg.finishIndex); }
          else { c.status = "finished"; c.routeIndex = cfg.finishIndex; }
        });
      });
      fz.turnIndex = Math.floor(rand() * 4);
      api.setState(fz);
      const shells = shellOpts[Math.floor(rand() * shellOpts.length)];
      api.applyThrow(shells);
      if (fz.phase !== "await_move") continue;
      const legal = api.getLegalActions();
      const action = api.chooseBotAction();
      assert.ok(action, `Bot returned null when legal actions existed (size=${size}, trial=${trial})`);
      if (action.kind === "release") {
        assert.ok(legal.canRelease > 0, `Bot chose illegal release (size=${size}, trial=${trial})`);
      } else if (action.kind === "move") {
        assert.ok(legal.moves.some(m => m.coinId === action.coinId), `Bot chose illegal move ${action.coinId} (size=${size}, trial=${trial})`);
      } else {
        assert.fail(`Unknown bot action kind: ${action.kind}`);
      }
    }
  }
});

// =========================================================================
// 8. MATCH STATS, XSS ESCAPING, SAFE JSON, HAPTICS, PEERJS GUARD
// =========================================================================
test("Match stats tracking, ensureStats legacy fallback, and formatDuration", () => {
  const { api } = loadApp();
  const st = api.createMatchState(makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }), 5, "local");
  assert.equal(st.stats.throws, 0);
  assert.equal(st.stats.cuts, 0);
  assert.equal(st.stats.extraTurns, 0);
  assert.equal(typeof st.stats.startTime, "number");
  assert.equal(st.stats.endTime, null);

  api.setState(st);
  api.applyThrow([1, 0, 0, 0]);
  assert.equal(st.stats.throws, 1);

  // Legacy saved state without stats
  const legacy = { size: 5, players: {} };
  const s = api.ensureStats(legacy);
  assert.equal(s.throws, 0);
  assert.equal(s.cuts, 0);
  assert.equal(s.extraTurns, 0);
  assert.equal(legacy.stats, s);

  assert.equal(api.formatDuration(0), "0:00");
  assert.equal(api.formatDuration(-5000), "0:00");
  assert.equal(api.formatDuration(9000), "0:09");
  assert.equal(api.formatDuration(125000), "2:05");
});

test("esc() escapes XSS characters and safeReadJSON/safeWriteJSON handle corrupt JSON", () => {
  const { api, localStorage } = loadApp();

  assert.equal(
    api.esc(`<script>alert("x" & 'y')</script>`),
    "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
  );
  assert.equal(api.esc(null), "null");
  assert.equal(api.esc(undefined), "undefined");
  assert.equal(api.esc(42), "42");

  // Missing key
  assert.equal(api.safeReadJSON("no_such_key"), null);
  // Corrupt JSON
  localStorage.setItem("corrupt_key", "{bad json!!");
  assert.equal(api.safeReadJSON("corrupt_key"), null);
  // Round-trip & removal
  api.safeWriteJSON("ok_key", { a: 1, b: "తేలుగు" });
  assert.deepEqual(plain(api.safeReadJSON("ok_key")), { a: 1, b: "తేలుగు" });
  api.safeWriteJSON("ok_key", null);
  assert.equal(api.safeReadJSON("ok_key"), null);
});

test("handlePeerMissing gracefully degrades without throwing when PeerJS is absent", () => {
  const { api, byId } = loadApp();
  assert.doesNotThrow(() => api.handlePeerMissing());
  assert.equal(byId.get("netErr").textContent, api.I18N.en.peerMissingMsg);
  assert.equal(byId.get("netStatusBadge").textContent, api.I18N.en.peerMissingBadge);
  assert.equal(byId.get("netLiveText").textContent, api.I18N.en.peerMissingBanner);
  assert.equal(byId.get("netLiveBar").classList.contains("show"), true);
  assert.equal(byId.get("netLiveBar").classList.contains("warn"), true);
  assert.equal(byId.get("btnManualReconnect").style.display, "none");
});

test("triggerHaptic respects opt-in toggle, prefers-reduced-motion, and navigator.vibrate", () => {
  // Enabled + supported
  const on = loadApp({ reducedMotion: false, vibrateFn: () => true });
  on.byId.get("optHaptics").checked = true;
  on.api.triggerHaptic([20, 30]);
  assert.deepEqual(on.vibrateCalls, [[20, 30]]);

  // Disabled via toggle
  on.byId.get("optHaptics").checked = false;
  on.api.triggerHaptic([20, 30]);
  assert.equal(on.vibrateCalls.length, 1);

  // Blocked by prefers-reduced-motion
  const rm = loadApp({ reducedMotion: true, vibrateFn: () => true });
  rm.byId.get("optHaptics").checked = true;
  rm.api.triggerHaptic([25]);
  assert.equal(rm.vibrateCalls.length, 0);

  // Missing navigator.vibrate doesn't throw
  const noVib = loadApp({ reducedMotion: false });
  assert.doesNotThrow(() => noVib.api.triggerHaptic([15]));
});

// =========================================================================
// 9. I18N 1:1 PARITY (EN / TE + HTML data-i18n* + JS t(...) keys)
// =========================================================================
test("I18N.en and I18N.te have exact 1:1 parity and cover all HTML & JS keys", () => {
  const { api } = loadApp();
  const enKeys = Object.keys(api.I18N.en).sort();
  const teKeys = Object.keys(api.I18N.te).sort();

  assert.deepEqual(enKeys, teKeys, "I18N.en and I18N.te key sets must match 1:1");
  for (const k of enKeys) {
    assert.ok(String(api.I18N.en[k]).trim().length > 0, `Empty I18N.en.${k}`);
    assert.ok(String(api.I18N.te[k]).trim().length > 0, `Empty I18N.te.${k}`);
  }

  // All HTML data-i18n* attributes
  const usedKeys = new Set();
  for (const m of INDEX_HTML.matchAll(/\bdata-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
    usedKeys.add(m[1]);
  }
  // All JS t("key") / t('key') calls
  const scriptSrc = extractInlineScript(INDEX_HTML);
  for (const m of scriptSrc.matchAll(/\bt\(\s*["']([^"']+)["']\s*\)/g)) {
    usedKeys.add(m[1]);
  }

  const missingEn = [...usedKeys].filter(k => !(k in api.I18N.en));
  const missingTe = [...usedKeys].filter(k => !(k in api.I18N.te));
  assert.deepEqual(missingEn, [], `Missing keys in I18N.en: ${missingEn.join(", ")}`);
  assert.deepEqual(missingTe, [], `Missing keys in I18N.te: ${missingTe.join(", ")}`);
});

// =========================================================================
// 10. STATIC REPOSITORY & PWA INTEGRITY
// =========================================================================
test("manifest.json, sw.js, local assets, PeerJS SRI, and no native confirm()", () => {
  // manifest.json valid JSON and all declared icons exist
  const manifestPath = path.join(REPO_ROOT, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "manifest.json missing");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.ok(manifest.name && manifest.short_name && Array.isArray(manifest.icons) && manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    const iconFile = path.join(REPO_ROOT, icon.src.replace(/^\.\//, ""));
    assert.ok(fs.existsSync(iconFile), `manifest icon missing: ${icon.src}`);
  }

  // sw.js valid JS syntax via node --check
  const swPath = path.join(REPO_ROOT, "sw.js");
  assert.ok(fs.existsSync(swPath), "sw.js missing");
  execFileSync(process.execPath, ["--check", swPath], { stdio: "pipe" });

  // All local assets/*.png referenced in index.html exist
  const assetRefs = new Set([...INDEX_HTML.matchAll(/(?:\.\/)?(assets\/[A-Za-z0-9._-]+\.png)/g)].map(m => m[1]));
  assert.ok(assetRefs.size >= 3, "Expected local assets/*.png references in index.html");
  for (const rel of assetRefs) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Referenced asset missing: ${rel}`);
  }

  // PeerJS script tag has SHA-384 SRI integrity + crossorigin="anonymous"
  const peerMatch = INDEX_HTML.match(/<script[^>]*peerjs\/1\.5\.5\/peerjs\.min\.js[^>]*>/i);
  assert.ok(peerMatch, "PeerJS 1.5.5 script tag missing in index.html");
  assert.match(peerMatch[0], /\bintegrity="sha384-[A-Za-z0-9+/=]+"/);
  assert.match(peerMatch[0], /\bcrossorigin="anonymous"/);

  // No native confirm() calls left in inline script
  const scriptSrc = extractInlineScript(INDEX_HTML);
  const confirmCalls = scriptSrc.match(/\bconfirm\s*\(/g) || [];
  assert.deepEqual(confirmCalls, [], "Found unexpected native confirm() call(s)");
});

// =========================================================================
// 11. LIVE-QA REGRESSION TESTS (#35 / #36 / #37)
// =========================================================================
function collectNodeText(node) {
  if (!node) return "";
  let out = "";
  if (node.textContent) out += node.textContent + " ";
  if (node.innerHTML) out += node.innerHTML + " ";
  if (node.tagName === "INPUT" && node.value) out += node.value + " ";
  if (Array.isArray(node.children)) {
    for (const child of node.children) out += collectNodeText(child) + " ";
  }
  return out;
}

test("#btnStartMatch handles MouseEvent/PointerEvent cleanly and starts match", () => {
  const { api, byId } = loadApp();

  // Clicking #btnStartMatch dispatches a truthy Event object; must NOT be treated as overrideCfg
  assert.doesNotThrow(() => {
    byId.get("btnStartMatch").dispatchEvent({
      type: "click",
      target: byId.get("btnStartMatch"),
      preventDefault() {},
      stopPropagation() {}
    });
  });

  const st = api.getState();
  assert.ok(st, "Expected match state to be created on #btnStartMatch click");
  assert.equal(st.mode, "local");
  assert.equal(st.phase, "await_throw");
  assert.ok(st.activeOrder.length >= 2, "Expected at least 2 active players");
  assert.equal(byId.get("screen-game").classList.contains("active"), true);

  // Direct startNewMatch(fakeEvent) also safely falls back to setupDraft/chosenSize
  assert.doesNotThrow(() => api.startNewMatch({ type: "click", isTrusted: true }));
  assert.equal(api.getState().mode, "local");
  assert.equal(byId.get("screen-game").classList.contains("active"), true);
});

test("Language switching te -> en clears all dynamic Telugu strings and preserves custom names", () => {
  const { api, byId, document } = loadApp();
  const TE_RE = /[\u0C00-\u0C7F]/;

  // Start a local match so game HUD, #modeTag, .bhandaram-label, and #scoreGrid are populated
  byId.get("btnStartMatch").click();
  const st = api.getState();
  assert.ok(st);
  // Customize Player 1's name; leave Player 2 as unmodified default
  const p1Id = st.activeOrder[0];
  const p2Id = st.activeOrder[1];
  st.players[p1Id].name = "Swami";
  st.players[p2Id].name = "Player 2";

  // Switch EN -> TE
  api.applyLang("te");
  assert.equal(api.getCurrentLang(), "te");
  assert.match(byId.get("modeTag").textContent, TE_RE, "#modeTag should render in Telugu");
  assert.match(byId.get("turnSubText").textContent, TE_RE, "#turnSubText should render in Telugu");
  assert.match(byId.get("rollTitle").textContent, TE_RE, "#rollTitle should render in Telugu");
  assert.match(collectNodeText(byId.get("playerSetupRows")), TE_RE, "#playerSetupRows should render in Telugu");
  assert.match(collectNodeText(byId.get("netPlayerToken")), TE_RE, "#netPlayerToken options should render in Telugu");
  assert.equal(st.players[p1Id].name, "Swami", "Custom player name must NOT be overwritten on EN->TE");

  // Switch TE -> EN
  api.applyLang("en");
  assert.equal(api.getCurrentLang(), "en");
  assert.equal(st.players[p1Id].name, "Swami", "Custom player name must NOT be overwritten on TE->EN");

  const dynamicIds = [
    "modeTag",
    "turnPlayerTitle",
    "turnSubText",
    "rollTitle",
    "rollSub",
    "streakBadge",
    "playerSetupRows",
    "netPlayerToken",
    "scoreGrid"
  ];
  for (const id of dynamicIds) {
    const txt = collectNodeText(byId.get(id));
    assert.equal(TE_RE.test(txt), false, `Found leftover Telugu text in #${id} after switching back to English: ${txt.trim().slice(0, 120)}`);
  }

  // Center bhandaram label (if present in DOM) must also switch back to English
  const bLabels = document.querySelectorAll(".bhandaram-label");
  for (const bl of bLabels) {
    assert.equal(TE_RE.test(bl.textContent), false, `Leftover Telugu in .bhandaram-label: ${bl.textContent}`);
  }
});

test("No stray Telugu UI literals outside I18N.te/data tables and layout invariants hold", () => {
  const TE_RE = /[\u0C00-\u0C7F]/;
  const scriptLines = extractInlineScript(INDEX_HTML).split("\n");
  let inI18nTe = false;
  let braceDepth = 0;
  const stray = [];

  for (let i = 0; i < scriptLines.length; i++) {
    const line = scriptLines[i];
    if (!inI18nTe && /^\s*te:\s*\{/.test(line)) {
      inI18nTe = true;
      braceDepth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      continue;
    }
    if (inI18nTe) {
      braceDepth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      if (braceDepth <= 0) inI18nTe = false;
      continue;
    }
    if (!TE_RE.test(line)) continue;

    // Allowlisted intentional bilingual tables, toggle glyphs, and default-name swapper
    const allowed =
      /glyph\.textContent/.test(line) ||
      /langBtn\.textContent/.test(line) ||
      /currentLang === "te" \? "☀️ మట్టి"/.test(line) ||
      /currentLang === "te" \? "🌙 డార్క్"/.test(line) ||
      /const teDef = `ఆటగాడు \$\{idx \+ 1\}`/.test(line) ||
      /\bte:\s*"/.test(line) ||
      /\blabelTe:\s*"/.test(line);

    if (!allowed) stray.push(`script:${i + 1}: ${line.trim()}`);
  }
  assert.deepEqual(stray, [], `Found stray Telugu literals outside I18N.te/data tables:\n${stray.join("\n")}`);

  // Restored compact 3c4337c/bafbeda board layout & default mud theme
  assert.match(INDEX_HTML, /\.board-stage\s*\{[\s\S]*?position:\s*relative;/);
  assert.match(INDEX_HTML, /\.mud-label\.top\s*\{[^}]*transform:\s*translateX\(-50%\)/);
  assert.match(INDEX_HTML, /\.home-pocket\s*\{[\s\S]*?pointer-events:\s*none;/);
  const bhandaramRule = INDEX_HTML.match(/\.bhandaram-label\s*\{([\s\S]*?)\}/);
  assert.ok(bhandaramRule, "Missing .bhandaram-label CSS rule");
  assert.doesNotMatch(bhandaramRule[1], /\bbackground\s*:/, ".bhandaram-label should not have a pill background");
  assert.match(INDEX_HTML, /<html[^>]*\bdata-theme="mud"/i);
  const initThemeBlock = INDEX_HTML.match(/function initTheme\(\)\s*\{([\s\S]*?)\n      \}/);
  assert.ok(initThemeBlock, "Missing initTheme() function");
  assert.match(initThemeBlock[1], /applyTheme\("mud"\)/);
  assert.doesNotMatch(initThemeBlock[1], /prefers-color-scheme:\s*dark/);
});

// =========================================================================
// 12. BATCH #45/#46 TESTS (BOT DIFFICULTY, THREAT RISK, CALLOUT, SHARE, CI)
// =========================================================================
test("STEP_PROBS matches binomial 4-cowrie odds and getThreatRisk weights distances accurately", () => {
  const { api } = loadApp();
  const { STEP_PROBS } = api;

  // Binomial probabilities for 4 fair cowries (0->8: 1/16, 1->1: 4/16, 2->2: 6/16, 3->3: 4/16, 4->4: 1/16)
  const sum = STEP_PROBS[1] + STEP_PROBS[2] + STEP_PROBS[3] + STEP_PROBS[4] + STEP_PROBS[8];
  assert.ok(Math.abs(sum - 1) < 1e-12, `STEP_PROBS sum must equal 1, got ${sum}`);
  assert.equal(STEP_PROBS[2], 6 / 16);
  assert.equal(STEP_PROBS[1], 4 / 16);
  assert.equal(STEP_PROBS[3], 4 / 16);
  assert.equal(STEP_PROBS[4], 1 / 16);
  assert.equal(STEP_PROBS[8], 1 / 16);
  assert.ok(STEP_PROBS[2] > STEP_PROBS[1] && STEP_PROBS[1] === STEP_PROBS[3]);
  assert.ok(STEP_PROBS[3] > STEP_PROBS[4] && STEP_PROBS[4] === STEP_PROBS[8]);

  // Verify enemy at distances 1, 2, 3, 4, 8 behind a non-safe cell on 5x5
  const targetKey = "0,1"; // red idx 1, non-safe
  const blueRoute = api.ROUTES_BY_SIZE[5].blue;
  const blueTargetIdx = blueRoute.findIndex(([r, c]) => `${r},${c}` === targetKey);
  assert.ok(blueTargetIdx >= 8, `Expected blueTargetIdx >= 8, got ${blueTargetIdx}`);

  const riskAtDist = dist => {
    const st = api.createMatchState(
      makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }),
      5,
      "local",
      { captureGate: false, exactFinish: true }
    );
    st.players.blue.coins[0].status = "active";
    st.players.blue.coins[0].routeIndex = blueTargetIdx - dist;
    api.setState(st);
    return api.getThreatRisk("red", targetKey);
  };

  const r1 = riskAtDist(1);
  const r2 = riskAtDist(2);
  const r3 = riskAtDist(3);
  const r4 = riskAtDist(4);
  const r8 = riskAtDist(8);
  assert.equal(r1, 4 / 16);
  assert.equal(r2, 6 / 16);
  assert.equal(r3, 4 / 16);
  assert.equal(r4, 1 / 16);
  assert.equal(r8, 1 / 16);
  assert.ok(r2 > r1 && r1 === r3 && r3 > r4 && r4 === r8);

  // Safe squares always have 0 threat risk
  assert.equal(api.getThreatRisk("red", "0,2"), 0);
  assert.equal(api.getThreatRisk("red", "2,2"), 0);
});

test("Bot difficulty levels (easy, medium, hard) stay legal and hard minimizes probability-weighted risk", () => {
  const { api } = loadApp();

  // createMatchState persists botDifficulty option
  const hardCfg = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { botDifficulty: "hard", captureGate: false, exactFinish: true }
  );
  assert.equal(hardCfg.botDifficulty, "hard");
  api.setState(hardCfg);

  // Hard bot prefers low-risk cell (dist=4, p=1/16) over high-risk cell (dist=2, p=6/16)
  const blueRoute = api.ROUTES_BY_SIZE[5].blue;
  const blueIdx = 1; // "4,1"
  const highRiskKey = `${blueRoute[blueIdx + 2][0]},${blueRoute[blueIdx + 2][1]}`; // "3,0" (dist 2, non-safe)
  const lowRiskKey = `${blueRoute[blueIdx + 4][0]},${blueRoute[blueIdx + 4][1]}`;  // "1,0" (dist 4, non-safe)
  assert.equal(api.isSafe(highRiskKey), false);
  assert.equal(api.isSafe(lowRiskKey), false);

  const redHighFrom = findRouteIndex(api, 5, "red", highRiskKey) - 2;
  const redLowFrom = findRouteIndex(api, 5, "red", lowRiskKey) - 2;
  // Ensure both start indices are valid active outer indices (not overlapping)
  assert.ok(redHighFrom >= 0 && redLowFrom >= 0 && redHighFrom !== redLowFrom);

  const stRisk = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { botDifficulty: "hard", captureGate: true, exactFinish: true }
  );
  stRisk.players.blue.coins[0].status = "active";
  stRisk.players.blue.coins[0].routeIndex = blueIdx;
  stRisk.players.red.coins[0].status = "active";
  stRisk.players.red.coins[0].routeIndex = redHighFrom; // +2 -> highRiskKey (p=6/16)
  stRisk.players.red.coins[1].status = "active";
  stRisk.players.red.coins[1].routeIndex = redLowFrom;  // +2 -> lowRiskKey (p=1/16)
  api.setState(stRisk);
  api.applyThrow([1, 1, 0, 0]); // roll 2
  assert.ok(api.getThreatRisk("red", highRiskKey) > api.getThreatRisk("red", lowRiskKey));
  assert.deepEqual(plain(api.chooseBotAction("hard")), { kind: "move", coinId: "red-2" });

  // Hard bot still prioritizes exact finish over everything else
  const stFin = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { botDifficulty: "hard", captureGate: false, exactFinish: true }
  );
  stFin.players.red.coins[0].status = "active";
  stFin.players.red.coins[0].routeIndex = 23;
  stFin.players.red.coins[1].status = "active";
  stFin.players.red.coins[1].routeIndex = 5;
  api.setState(stFin);
  api.applyThrow([1, 0, 0, 0]);
  assert.deepEqual(plain(api.chooseBotAction("hard")), { kind: "move", coinId: "red-1" });

  // Hard bot prioritizes capture over safe normal move
  const stCap = api.createMatchState(
    makeDraft({ red: { mode: "bot" }, blue: { mode: "human" } }),
    5,
    "local",
    { botDifficulty: "hard", captureGate: true, exactFinish: true }
  );
  stCap.players.red.coins[0].status = "active";
  stCap.players.red.coins[0].routeIndex = 1; // +2 -> "1,0" captures blue
  stCap.players.red.coins[1].status = "active";
  stCap.players.red.coins[1].routeIndex = 2; // +2 -> "2,0" safe
  stCap.players.blue.coins[0].status = "active";
  stCap.players.blue.coins[0].routeIndex = findRouteIndex(api, 5, "blue", "1,0");
  api.setState(stCap);
  api.applyThrow([1, 1, 0, 0]);
  assert.deepEqual(plain(api.chooseBotAction("hard")), { kind: "move", coinId: "red-1" });

  // Deterministic fuzz across 5x5 & 7x7 for all 3 difficulties: never illegal
  let seed = 1337;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const shellOpts = [[1,0,0,0], [1,1,0,0], [1,1,1,0], [1,1,1,1], [0,0,0,0]];
  for (const diff of ["easy", "medium", "hard"]) {
    for (const size of [5, 7]) {
      const cfg = api.MODES[size];
      for (let trial = 0; trial < 25; trial++) {
        const fz = api.createMatchState(
          makeDraft({ red: { mode: "bot" }, yellow: { mode: "bot" }, blue: { mode: "bot" }, green: { mode: "bot" } }),
          size,
          "local",
          { botDifficulty: diff, captureGate: trial % 2 === 0, exactFinish: trial % 3 !== 0 }
        );
        fz.activeOrder.forEach(sid => {
          const pl = fz.players[sid];
          pl.hasCaptured = rand() > 0.5;
          pl.coins.forEach(c => {
            const r = rand();
            if (r < 0.3) { c.status = "home"; c.routeIndex = null; }
            else if (r < 0.85) { c.status = "active"; c.routeIndex = Math.floor(rand() * cfg.finishIndex); }
            else { c.status = "finished"; c.routeIndex = cfg.finishIndex; }
          });
        });
        fz.turnIndex = Math.floor(rand() * 4);
        api.setState(fz);
        api.applyThrow(shellOpts[Math.floor(rand() * shellOpts.length)]);
        if (fz.phase !== "await_move") continue;
        const legal = api.getLegalActions();
        const action = api.chooseBotAction(diff, rand);
        assert.ok(action, `Bot(${diff}) returned null with legal actions (size=${size}, trial=${trial})`);
        if (action.kind === "release") {
          assert.ok(legal.canRelease > 0, `Bot(${diff}) illegal release`);
        } else if (action.kind === "move") {
          assert.ok(legal.moves.some(m => m.coinId === action.coinId), `Bot(${diff}) illegal move ${action.coinId}`);
        } else {
          assert.fail(`Unknown action kind: ${action.kind}`);
        }
      }
    }
  }
});

test("Callout banner, board-shake, share card hooks, bot difficulty control, and absolute social URLs", () => {
  const { api, byId } = loadApp({ reducedMotion: false });

  // Required DOM IDs exist
  for (const id of ["calloutBanner", "btnWinnerShare", "winnerShareStatus", "optBotDifficulty"]) {
    assert.ok(byId.has(id), `Missing expected DOM element #${id}`);
  }
  assert.match(INDEX_HTML, /\.board-shake\b/, "Missing .board-shake CSS rule");

  // showCallout populates #calloutBanner; triggerBoardShake toggles .board-shake
  api.showCallout("Ashta (8)!", "ashta");
  assert.equal(byId.get("calloutBanner").classList.contains("show"), true);
  assert.equal(byId.get("calloutBanner").classList.contains("ashta"), true);
  assert.ok(collectNodeText(byId.get("calloutBanner")).includes("Ashta (8)!"));

  api.triggerBoardShake();
  assert.equal(byId.get("mugguGrid").classList.contains("board-shake"), true);

  // Reduced motion suppresses board-shake
  const rm = loadApp({ reducedMotion: true });
  rm.api.triggerBoardShake();
  assert.equal(rm.byId.get("mugguGrid").classList.contains("board-shake"), false);

  // buildResultCardData returns complete summary for ended match and null when ongoing
  const st = api.createMatchState(makeDraft({ red: { mode: "human" }, blue: { mode: "human" } }), 5, "local");
  assert.equal(api.buildResultCardData(st), null);
  st.winnerId = "red";
  st.phase = "ended";
  st.stats.throws = 12;
  st.stats.cuts = 3;
  st.stats.extraTurns = 4;
  st.stats.endTime = st.stats.startTime + 65000;
  const card = plain(api.buildResultCardData(st));
  assert.equal(card.winnerName, "Red");
  assert.equal(card.size, 5);
  assert.equal(card.throws, 12);
  assert.equal(card.cuts, 3);
  assert.equal(card.extraTurns, 4);
  assert.equal(card.duration, "1:05");
  assert.ok(card.footer.length > 0);

  // Absolute canonical / Open Graph / Twitter metadata
  const base = "https://swamyv21-beep.github.io/ASHTA-CHAMMA/";
  assert.match(INDEX_HTML, new RegExp(`<link[^>]*rel="canonical"[^>]*href="${base.replace(/\./g, "\\.")}"`, "i"));
  assert.match(INDEX_HTML, new RegExp(`<meta[^>]*property="og:url"[^>]*content="${base.replace(/\./g, "\\.")}"`, "i"));
  assert.match(INDEX_HTML, new RegExp(`<meta[^>]*property="og:image"[^>]*content="${base.replace(/\./g, "\\.")}assets/og-image\\.png"`, "i"));
  assert.match(INDEX_HTML, new RegExp(`<meta[^>]*name="twitter:image"[^>]*content="${base.replace(/\./g, "\\.")}assets/og-image\\.png"`, "i"));
});

test("GitHub Actions CI workflow exists and validates sw.js and rules.test.mjs", () => {
  const wfPath = path.join(REPO_ROOT, ".github", "workflows", "test.yml");
  assert.ok(fs.existsSync(wfPath), ".github/workflows/test.yml missing");
  const wf = fs.readFileSync(wfPath, "utf8");
  assert.match(wf, /permissions:\s*[\s\S]*contents:\s*read/);
  assert.match(wf, /node\s+--check\s+sw\.js/);
  assert.match(wf, /node\s+--test\s+tests\/rules\.test\.mjs/);
  assert.match(wf, /push:/);
  assert.match(wf, /pull_request:/);
});


