# Ashta Chamma (అష్ట చెమ్మా)

A standalone, single-file browser implementation of the traditional Telugu **Ashta Chamma** board game (`5×5` and `7×7` modes) with no build step required.

## Features

- **5×5 & 7×7 boards** — Play with 4 coins (`5×5`) or 8 coins (`7×7`), with configurable rules (capture gate, exact finish, safe X cells & center, 3× special-roll streak skip, and extra turns on 1, 4, 8, or captures).
- **Cowrie roll tray** — 4-cowrie animated tray with selectable **Mud**, **Wood**, and **Brass** surfaces.
- **Game modes** — Local multiplayer (`2P` or custom player setup) and `1P vs 3 Bots`.
- **Entry rules quick reference** —
  | Roll | 5×5 (4 coins) | 7×7 (8 coins) |
  | --- | --- | --- |
  | Kannu (1) | 1 coin | 1 coin |
  | 2 / 3 | — | — |
  | Chemma (4) | 2 coins | 4 coins |
  | Ashta (8) | 4 coins | 8 (all) |
- **Themes, language & audio** — Classic **Mud** and **Dark** themes, English / Telugu UI toggle, synthesized sound effects toggle, and `prefers-reduced-motion` support.
- **Persistence & results** — Auto-save/resume banner for local matches, local leaderboard modal, winner modal, and celebratory confetti overlay.
- **Accessibility & responsiveness** — Keyboard-accessible controls, ARIA dialog/live-region scoping, form labels, and mobile layouts.
- **Online multiplayer (optional setup)** — The online room UI is included, but **PeerJS is not bundled** (the CDN script was removed in commit `bafbeda`). Without loading/configuring PeerJS (or a compatible signaling/TURN setup), online room creation/joining will report that PeerJS is unavailable instead of throwing an error.

## Run Locally

No dependencies or build step are needed.

- **Direct:** Open `index.html` in a modern browser.
- **Local HTTP server (recommended):**
  ```bash
  python3 -m http.server 8000
  ```
  Then open `http://localhost:8000`.

## Repository Layout

- `index.html` — Complete standalone game (HTML, CSS, SVG assets, and inline JavaScript restored from commit `3c4337c` with HTML, CSS, accessibility, and PeerJS-guard fixes).
- `README.md` — Project overview and usage instructions.
- `.gitignore` — Ignores OS, editor, log, dependency, build, env, and temporary files.
