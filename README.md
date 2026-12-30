# Ashta Chamma (అష్ట చెమ్మా)

A standalone, single-file browser implementation of the traditional Telugu **Ashta Chamma** board game (`5×5` and `7×7` modes) with PWA support, online multiplayer, and no build step required.

## Features

- **5×5 & 7×7 boards** — Play with 4 coins (`5×5`) or 8 coins (`7×7`), with configurable rules (capture gate, exact finish, safe X cells & center bhandaram, 3× special-roll streak skip, and extra turns on 1, 4, 8, or captures).
- **Cowrie roll tray & haptics** — 4-cowrie animated tray with selectable **Mud**, **Wood**, and **Brass** surfaces, synthesized sound effects toggle, and optional mobile **Haptics** toggle (`navigator.vibrate`, respects `prefers-reduced-motion`).
- **Game modes & smarter Bot AI** — Local multiplayer (`2P` or custom player setup) and `1P vs 3 Bots`, powered by a heuristic bot (`chooseBotAction` + `isKeyThreatened`) that prioritizes finishes, captures, inner-lane entry, safe squares, and avoiding threats across both `5×5` and `7×7`.
- **Optional turn timer** — Choose `Off`, `15s`, or `30s` in setup. Pauses automatically during animations, modals, or hidden tabs and auto-rolls or plays the best legal move on timeout.
- **Online multiplayer (PeerJS + SRI)** — Re-enabled via PeerJS 1.5.5 CDN with a verified SHA-384 Subresource Integrity hash (`integrity` + `crossorigin="anonymous"`), plus a graceful offline/blocked fallback (`handlePeerMissing()`) so local play never breaks.
- **Entry rules quick reference** —
  | Roll | 5×5 (4 coins) | 7×7 (8 coins) |
  | --- | --- | --- |
  | Kannu (1) | 1 coin | 1 coin |
  | 2 / 3 | — | — |
  | Chemma (4) | 2 coins | 4 coins |
  | Ashta (8) | 4 coins | 8 (all) |
- **Themes & full English / Telugu I18N** — Classic **Mud** and **Dark** themes, `Noto Sans Telugu` webfont, and complete 184-key English (`en`) / Telugu (`te`) parity with persistent language preference.
- **Rematch, match stats & persistence** — Winner modal displays duration, throws, cuts, and extra turns alongside a **Rematch** button (same players, tokens, board size, and rules for local/bot games), celebratory confetti overlay, auto-save/resume banner, and local leaderboard.
- **Accessibility & responsiveness** — Keyboard-accessible controls, custom in-app confirmation modal (`#modalConfirm`, replacing native `confirm()`), `scope="col"` headers on leaderboard tables, ARIA dialog/live-region scoping, `prefers-reduced-motion` support, and mobile-friendly layouts.
- **PWA & offline support** — Installable `manifest.json`, crisp mud/gold/chalk PNG icons and social preview (`assets/`), and a resilient versioned service worker (`sw.js`, registered safely over `http:`/`https:` only; network-first for HTML, cache-first for static assets).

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
```

The suite (16 tests) loads `index.html`'s inline script directly inside Node `vm` and covers `5×5`/`7×7` geometry, entry rules, exact finish, cutting & safe squares, extra turns & 3× streak bust, winner detection, Bot AI heuristics & fuzzing, match stats, `esc()`/`safeReadJSON()` safety, PeerJS-missing fallback, haptics, 1:1 `en`/`te` I18N parity, `manifest.json`/`sw.js`/asset/SRI integrity, and live-QA regressions (`#btnStartMatch` click handling, `te→en` dynamic re-render with no stray Telugu UI literals, and board-stage grid layout invariants).

## Repository Layout

- `index.html` — Complete standalone game (HTML, CSS, SVG assets, and inline JavaScript).
- `manifest.json` — PWA web app manifest.
- `sw.js` — Versioned service worker for offline caching of local assets.
- `assets/` — Generated PNG icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) and social preview card (`og-image.png`).
- `tests/rules.test.mjs` — Zero-dependency Node test suite exercising `index.html` directly.
- `README.md` — Project overview, usage, and testing instructions.
- `.gitignore` — Ignores OS, editor, log, dependency, build, env, and temporary files.
