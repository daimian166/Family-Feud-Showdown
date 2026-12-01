# Friends And Feud (Family Feud Showdown)

A Jackbox-style multiplayer **Family Feud** party game built for live TV / projector displays, mobile phones, tablets, and PCs—with a dedicated **Game Host Console**, real-time WebSockets, show audio cues, and Cloudflare Workers + Durable Objects hosting.

<img width="2560" height="1355" alt="image" src="https://github.com/user-attachments/assets/064ec355-d2d6-4042-a210-8e5767a69022" />

---

## Routes & Screens

| Route | Purpose |
| --- | --- |
| `/` or `/tv` | **TV / Stream Display** — Full-screen studio board, QR code + 4-letter Room Code, 28-second choreographed show intro, animated chrome-beveled tiles, 3D red `[X]` strike overlays, crowd reactions, and built-in sound playback. |
| `/play` or `/join` | **Participant Controller** — Works on Phone, Tablet, and PC (including `Spacebar` / `Enter` Face-Off buzzing on PC). Join with a Room Code, pick a randomized emoji or upload/crop a session-only headshot, Ready Up, buzz in, submit answers, Play or Pass, steal, and play Fast Money. |
| `/host` | **Owner / Game Host Console** — PIN-protected live director dashboard (responsive single-column on phones, 2-column desk on tablets/PCs) with the secret answer key, live answer approval & overrides, dramatic `Reveal Next` / `Reveal All`, manual strikes, score adjustments, TV soundboard remote, and roster management. |
| `/test` | **Split-Screen Test Studio** — Live TV + Host Console + 2 Player Phones in one browser tab with `Phone` / `Tablet` / `PC` viewport preview toggles. |
| `/healthz` | **Health Check** — Returns JSON uptime / runtime status. |

---

## Highlights & Game Flow

- **Authentic Family Feud Rules**
  - **Lobby & Ready Trigger:** Participants join Team Blue or Team Gold, choose an emoji or crop a session-only photo (never saved permanently and cleared on rematch), and tap **Ready To Play**. Each team has a **Team VIP** in the Lobby who can rename their team or pass VIP to a teammate. Only the **Game Host** can start the show once all connected participants are ready.
  - **28-Second Opening Intro:** Plays the opening theme while spotlighting the show title, Team Blue, Team Gold, the matchup/Host, and a 5-4-3-2-1 countdown (pausable or skippable by the Host).
  - **Host-Read Face-Off:** Only the Host sees the survey question at first so they can read it aloud. The question stays hidden on the TV and player screens until the first buzzed-in player submits their answer. The first player to land an answer on the board wins **Play or Pass** (shown exclusively to the winning team).
  - **Host Answer Approval & Smart Matching:** Player answers queue to the Host Console with smart auto-match suggestions (handling typos, abbreviations, and synonyms via `lib/matcher.js`). The Host taps **Approve**, overrides to any board tile, marks **Wrong** (red `[X]` + wrong buzzer), or lets them **Try Again**.
  - **3 Strikes & Steal:** Playing teams answer in rotation until they clear the board or hit 3 strikes, handing a Steal attempt (with teammate suggestions) to the opposing team.
  - **Dramatic Missed-Answer Reveals:** The Host can flip unrevealed answers one at a time (`Reveal Next`) or all at once (`Reveal All`) with Ding SFX without altering round scores.
  - **Fast Money Finale:** 2-player, 5-prompt lightning finale aiming for 200 points with duplicate-answer detection (`lib/fastmoney.js`).
  - **Randomized Question Bank + Custom Questions:** Draws a shuffled, multiplier-balanced (`1× → 2× → 3×`) deck from the 24-question bank every game, plus a Lobby **Options** drawer to add custom survey questions/answers or import a JSON deck.
  - **Stream-Safe Mode:** One-click **Hide Code** toggle on the TV Lobby and top HUD masks the QR code, Room Code, and join URL to prevent stream sniping.

---

## Project Structure

```text
.
├── src/
│   ├── worker.js                           # Cloudflare Worker HTTP/WS router, QR SVG & static assets
│   └── game-room.js                        # SQLite-backed Hibernatable WebSocket Durable Object (1 per room)
├── public/
│   ├── tv.html                             # TV / Stream display UI
│   ├── play.html                           # Mobile / Tablet / PC participant controller
│   ├── host.html                           # PIN-authenticated Game Host console
│   ├── test.html                           # Split-screen local/live test studio
│   ├── audio.js                            # Show audio & SFX manager
│   └── sounds/                             # Show MP3 cues served from Cloudflare Edge Assets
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
