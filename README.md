# Friends And Feud (Family Feud Showdown)

A Jackbox-style multiplayer **Family Feud** party game built for live TV / projector displays, mobile phones, tablets, and PCs—with a dedicated **Game Host Console**, real-time WebSockets, loudness-normalized show audio & Fun SFX, and Cloudflare Workers + SQLite Durable Objects hosting.

![Friends And Feud TV Gameboard](docs/tv-gameboard.png)

![Friends And Feud TV Lobby](docs/tv-lobby.png)

---

## Routes & Screens

| Route | Purpose |
| --- | --- |
| `/` or `/tv` | **TV / Stream Display** — Full-screen studio board with LED dot-matrix backdrop, Lobby v8 with QR code + 4-letter Room Code, 28-second choreographed show intro, animated chrome-beveled tiles, Clean Strike UI (inline header `STRIKES ✕` pill + 1/2/3 staggered metallic-red X overlays), unified bottom announcer bar, centered MVP + Hall of Shame roasts, crowd GIF reactions, and loudness-normalized Web Audio playback. |
| `/play` or `/join` | **Participant Controller** — Works on Phone, Tablet, and PC (including `Spacebar` / `Enter` Face-Off buzzing on PC). Join with a Room Code, pick a randomized emoji or crop a session-only headshot, chat in private Lobby Team Huddles, Ready Up, full-screen Face-Off buzzer takeover, submit answers, cheeky Play or Pass cards, steal, and live Fast Money reveal mirror. |
| `/host` | **Owner / Game Host Console** — PIN-protected live director dashboard (responsive mobile tabs + 2-column desktop desk) with the secret answer key, live answer approval & overrides, reversible `Undo Last Action` (including undo-of-undo), dramatic `Reveal Next` / `Reveal All`, manual strikes, custom per-team score adjustments, TV Quick Banners, and tabbed Game Cues / Fun SFX Soundboard with music auto-ducking. |
| `/test` | **Split-Screen Test Studio** — Live TV + Host Console + 2 Player Phones in one browser tab with `Phone` / `Tablet` / `PC` viewport preview toggles. |
| `/healthz` | **Health Check** — Returns JSON uptime / runtime status. |

---

## Highlights & Game Flow

- **Authentic Family Feud Rules**
  - **Lobby, Team Huddle & Configurable Team Caps:** Participants join Team Blue or Team Gold (default 5 per team, configurable 1–10 in TV Options or Host Setup), choose an emoji or crop a session-only photo (never saved permanently and cleared on rematch), chat privately in their **Team Huddle**, and tap **Ready To Play**. Each team has a **Team Captain** in the Lobby who can rename their team or pass captaincy. Only the **Game Host** can start the show once all connected participants are ready.
  - **28-Second Opening Intro:** Plays the opening theme while spotlighting the show title, Team Blue, Team Gold, the matchup/Host, and a 5-4-3-2-1 countdown (pausable or skippable by the Host).
  - **Host-Read Face-Off & Full-Screen Buzzer:** Only the Host sees the survey question at first so they can read it aloud. Players get a full-screen **Face-Off Buzzer Takeover** on their phones. The first player to land an answer on the board wins **Play or Pass** (shown exclusively to the winning team).
  - **Host Answer Approval, Smart Matching & Reversible Undo:** Player answers queue to the Host Console with smart auto-match suggestions (handling typos, diacritics, abbreviations, and synonyms via `lib/matcher.js`). The Host taps **Approve**, overrides to any board tile, marks **Wrong**, lets them **Try Again**, or hits **`↺ Undo Last Action`** (which can even undo an accidental undo).
  - **Clean Strike UI & Steal:** Main-round strikes display inside a compact inline `STRIKES ✕` header pill alongside `MAIN ROUND`, while each wrong answer slams 1 / 2 / 3 staggered metallic-red Xs onto the board for 3 seconds. On Strike 3, play transitions to the opposing team's Steal attempt (with teammate suggestions) announced in the unified full-width bottom bar.
  - **Host Quick Banners & Fun SFX Soundboard:** Flash custom or 1-tap lower-third announcements (`🍻 Drink Break`, `🔥 Double Points`, `🤫 No Shouting`, `⚡ Buzzer Ready`) straight onto the TV bottom bar, and trigger loudness-normalized Game Cues or exclusive Fun SFX clips that smoothly auto-duck background music.
  - **Dramatic Missed-Answer Reveals:** The Host can flip unrevealed answers one at a time (`Reveal Next`) or all at once (`Reveal All`) with Ding SFX without altering round scores.
  - **Fast Money Finale & Live Phone Mirror:** 2-player, 5-prompt lightning finale aiming for 200 points with duplicate-answer detection (`Try Again` cue via `lib/fastmoney.js`), left-to-right answer reveals, and a live Fast Money scoreboard mirror on player phones.
  - **Game Over MVP Spotlight & Hall of Shame:** Centers the winning **🏆 Team MVP** with a bobbing crown, golden sheen, and cheeky hype quotes, followed by a delayed drop-in of tilted **🪦 Hall of Shame · Honorable Roasts** cards.
  - **Randomized Question Bank + Custom Questions:** Draws a shuffled, multiplier-balanced (`1× → 2× → 3×`) deck every game, plus a Lobby **Options** drawer to add custom survey questions/answers or import a JSON deck.
  - **Stream-Safe Mode:** One-click **Hide Code** toggle on the TV Lobby masks the QR code, Room Code, and join URL to prevent stream sniping.

---

## Project Structure

```text
.
├── src/
│   ├── worker.js                           # Cloudflare Worker HTTP/WS router, QR SVG & static assets
│   └── game-room.js                        # SQLite-backed Hibernatable WebSocket Durable Object (1 per room)
├── docs/
│   ├── tv-gameboard.png                    # 1920×1080 TV Gameboard screenshot
│   └── tv-lobby.png                        # 1920×1080 TV Lobby screenshot
├── public/
│   ├── tv.html                             # TV / Stream display UI
│   ├── play.html                           # Mobile / Tablet / PC participant controller
│   ├── host.html                           # PIN-authenticated Game Host console
│   ├── setup-theme.css                     # Shared royal-blue setup & role-selection theme
│   ├── test.html                           # Split-screen local/live test studio
│   ├── audio.js                            # Loudness-normalized show audio & auto-ducking Fun SFX
│   └── sounds/                             # Show MP3 cues & Fun SFX served from Cloudflare Edge Assets
├── lib/
│   ├── matcher.js                          # Fuzzy answer matcher (stemming, synonyms, Levenshtein typos)
│   └── fastmoney.js                        # Curated Fast Money prompt sets, scoring & duplicate checks
├── Sounds/                                 # Local Node server copy of show MP3 cues
├── survey_showdown_party_questions.json    # Default 24-round survey question bank (1×, 2×, 3×)
├── server.js                               # Local Node.js HTTP + WebSocket server (LAN / offline play)
├── wrangler.jsonc                          # Cloudflare Workers, Durable Objects, Assets & Custom Domain config
├── start-game.bat                          # Windows quick-launcher for local Node mode
└── package.json
```

---

## Running Locally

### Option 1: Local Node.js Server (LAN / Wi-Fi Mode)
```bash
npm install
npm start
```
Then open:
- TV Screen: `http://localhost:3000`
- Test Studio: `http://localhost:3000/test`
- Phones on the same Wi-Fi: scan the Lobby QR code or open `http://<your-lan-ip>:3000/play` and `/host`

*(On Windows, you can also double-click `start-game.bat`.)*

### Option 2: Local Cloudflare Workers + Durable Objects Dev Server
```bash
npm run cf:dev
```
Runs the exact Workers + SQLite Durable Objects runtime locally via Wrangler/Miniflare.

---

## Deploying to Cloudflare

Configured in `wrangler.jsonc` for **Cloudflare Workers + SQLite Durable Objects + Static Assets** (to attach your own custom domain without committing it to Git, copy `wrangler.jsonc` to `wrangler.local.jsonc` and add a `"routes"` entry):

```bash
# Sign in once
npx wrangler login

# Preview bundle without deploying
npm run cf:dry-run

# Deploy Worker, Durable Object migrations, and static assets
npm run cf:deploy
```

### Architecture Notes
- **1 Durable Object per Room Code** (`env.GAME_ROOMS.getByName(code)`) via `/ws/:code`, `/api/room/:code`, and `/api/photo/:code/:playerId`.
- **WebSocket Hibernation API** keeps idle rooms at zero duration cost between turns.
- **Durable Object Alarms** drive the 28-second `SHOW_INTRO` clock, `ROUND_INTRO` transition, and automatic 6-hour cleanup of abandoned rooms.
- **Session-Only Photos** are stored temporarily per-room (SQLite BLOB in Cloudflare / RAM in Node), served with `Cache-Control: no-store`, and wiped automatically when returning to the Lobby for a new game.

---

## Custom Question Deck JSON Format

You can add individual questions right inside the TV Lobby **Options** drawer, or import a full `.json` deck formatted like `survey_showdown_party_questions.json`:

```json
{
  "title": "SURVEY SHOWDOWN — LIVE",
  "teamNames": ["TEAM BLUE", "TEAM GOLD"],
  "rounds": [
    {
      "question": "Name a lie people tell when they are running late.",
      "multiplier": 1,
      "answers": [
        ["I'm on my way", 38],
        ["Five minutes away", 22],
        ["Just parking", 12]
      ]
    }
  ]
}
```
