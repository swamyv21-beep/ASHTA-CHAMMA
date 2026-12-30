# Ashta Chamma (అష్ట చెమ్మా)

A standalone, single-file browser implementation of the traditional Telugu **Ashta Chamma** board game (`5×5` and `7×7` modes) with PWA support, hardened online multiplayer, CI checks, and no build step required.

## Features

- **5×5 & 7×7 boards** — Play with 4 coins (`5×5`) or 8 coins (`7×7`), with configurable rules (capture gate, exact finish, safe X cells & center bhandaram, 3× special-roll streak skip, and extra turns on 1, 4, 8, or captures).
- **Cowrie roll tray, callouts & haptics** — 4-cowrie animated tray with selectable **Mud**, **Wood**, and **Brass** surfaces, dramatic callout banners (`Ashta!`, `Chamma!`, `Cut!`, `Home!`), subtle cut hit-shake, ascending WebAudio hop pitch progression, sound effects toggle, and optional mobile **Haptics** toggle (`navigator.vibrate`; all animations respect `prefers-reduced-motion`).
- **Game modes & Bot Difficulty (`Easy` / `Medium` / `Hard`)** — Local multiplayer (`2P` or custom player setup) and `1P vs 3 Bots` with selectable `#optBotDifficulty`: **Easy** (casual weighted picks), **Medium** (heuristic scoring), and **Hard** (exact binomial `STEP_PROBS` threat-weighted evaluation via `getThreatRisk()` across both `5×5` and `7×7`, persisted across rematches).
- **Optional turn timer** — Choose `Off`, `15s`, or `30s` in setup. Pauses automatically during animations, modals, or hidden tabs and auto-rolls or plays the best legal move on timeout.
- **Online multiplayer (PeerJS + SRI + Hardening)** — PeerJS 1.5.5 CDN with a verified SHA-384 Subresource Integrity hash (`integrity` + `crossorigin="anonymous"`), graceful offline/blocked fallback (`handlePeerMissing()`), `18s` guest join timeout with Custom TURN guidance, strict `HELLO` token validation (prevents seat hijacking & host collision), incoming message schema validation (`isValidLobbySlots` / `isValidGameState` + `Object.hasOwn` token checks), animation-fallback state sync, queued guest requests during host animation, bounded host ID/reconnect retries, clean Online→Local teardown, `ERR` rejection disconnect, `#hash`-safe invite links, room-code sanitization, synced Auto-Rejoin checkboxes, and `2h` resume TTL expiration.
- **Entry rules quick reference** —
  | Roll | 5×5 (4 coins) | 7×7 (8 coins) |
  | --- | --- | --- |
  | Kannu (1) | 1 coin | 1 coin |
  | 2 / 3 | — | — |
  | Chemma (4) | 2 coins | 4 coins |
  | Ashta (8) | 4 coins | 8 (all) |
- **Themes & full English / Telugu I18N** — Classic **Mud** and **Dark** themes, `Noto Sans Telugu` webfont, and complete 238-key English (`en`) / Telugu (`te`) parity (including online lobby/status/error strings) with persistent language preference.
- **Rematch, match stats & shareable result card** — Winner modal displays duration, throws, cuts, and extra turns alongside a **Rematch** button (same players, tokens, board size, rules, and bot difficulty for local/bot games), celebratory confetti overlay, a **Share Result** button (`#btnWinnerShare` generating a `1200×630` PNG card via `navigator.share` with PNG download fallback), auto-save/resume banner, and local leaderboard (recording each online win once).
- **Accessibility & responsiveness** — Keyboard-accessible controls, custom in-app confirmation modal (`#modalConfirm`, replacing native `confirm()`), `scope="col"` headers on leaderboard tables, ARIA dialog/live-region scoping, `prefers-reduced-motion` support, and mobile-friendly layouts.
- **PWA, social metadata & offline support** — Installable `manifest.json`, crisp mud/gold/chalk PNG icons and social preview (`assets/`), absolute GitHub Pages canonical/OG/Twitter URLs (`https://swamyv21-beep.github.io/ASHTA-CHAMMA/`), and a resilient versioned service worker (`sw.js`, registered safely over `http:`/`https:` only; network-first for HTML, cache-first for static assets).
- **CI workflow** — GitHub Actions (`.github/workflows/test.yml`) runs `node --check sw.js`, inline `<script>` syntax validation, `node --test tests/rules.test.mjs`, and `node --test tests/online.test.mjs` on pushes and pull requests to `main`.

## Run Locally

No dependencies or build step are needed.

- **Direct:** Open `index.html` in a modern browser (service worker registration is automatically skipped on `file://`).
- **Local HTTP server (recommended for PWA/service worker testing):**
  ```bash
  python3 -m http.server 8000
  ```
  Then open `http://localhost:8000`.

## Running Tests

Zero external dependencies are required (Node.js 22+):

```bash
node --test tests/rules.test.mjs
node --test tests/online.test.mjs
```

- `tests/rules.test.mjs` (**20 tests**) loads `index.html`'s inline script inside Node `vm` and covers `5×5`/`7×7` geometry, entry rules, exact finish, cutting & safe squares, extra turns & 3× streak bust, winner detection, `STEP_PROBS` & `getThreatRisk()`, `easy`/`medium`/`hard` Bot AI heuristics & fuzzing, match stats, `esc()`/`safeReadJSON()` safety, PeerJS-missing fallback, haptics, 1:1 `en`/`te` I18N parity, live-QA regressions (`#btnStartMatch` click handling, `te→en` dynamic re-render with no stray Telugu UI literals, board-stage grid layout invariants), callout/shake/share-card hooks, absolute canonical/OG URLs, `manifest.json`/`sw.js`/asset/SRI integrity, and `.github/workflows/test.yml`.
- `tests/online.test.mjs` (**15 tests**) runs multi-tab MockPeerJS E2E simulations covering lobby sync, 4/4 rejection & disconnect cleanup, duplicate name/whitespace/prototype-token handling, `peer-unavailable`/`unavailable-id` retry cap/stale callbacks, `5×5`/`7×7` match sync, turn enforcement, multi-turn cut/extra-turn/win + single leaderboard recording, queued guest requests, reconnect + `PING` scoreboard recovery, bot takeover, `18s` timeout + `isResume` exit, Custom TURN validation & sync throw recovery, Online→Local teardown + synced Auto-Rejoin + `2h` TTL, adversarial payloads/seat-hijack protection/animation fallback, `#hash`-safe invite URLs, room-code sanitization, and Telugu online strings.

## Repository Layout

- `index.html` — Complete standalone game (HTML, CSS, SVG assets, and inline JavaScript).
- `manifest.json` — PWA web app manifest.
- `sw.js` — Versioned service worker for offline caching of local assets.
- `assets/` — Generated PNG icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) and social preview card (`og-image.png`).
- `tests/rules.test.mjs` — Zero-dependency unit, regression, and integrity test suite.
- `tests/online.test.mjs` — Zero-dependency multi-tab MockPeerJS E2E and hardening test suite.
- `.github/workflows/test.yml` — GitHub Actions CI workflow (Node 22 syntax checks + both test suites).
- `README.md` — Project overview, usage, and testing instructions.
- `.gitignore` — Ignores OS, editor, log, dependency, build, env, and temporary files.
