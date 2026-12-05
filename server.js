'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

// Load local secrets (e.g. GIPHY_API_KEY) from gitignored .env if present
try {
  if (typeof process.loadEnvFile === 'function' && fs.existsSync(path.join(__dirname, '.env'))) {
    process.loadEnvFile(path.join(__dirname, '.env'));
  }
} catch {}

const { matchAnswer } = require('./lib/matcher');
const { FAST_MONEY_SETS, getRoundHeatTier, isRoundAdult, normalizeNsfwMode, pickFastMoneyPrompts, scoreFastMoneyGuess, isFastMoneyDuplicate } = require('./lib/fastmoney');
const { sanitizeGifUrl, fetchGiphyGifs } = require('./lib/gifs');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SOUNDS_DIR = path.join(__dirname, 'Sounds');
const QUESTIONS_PATH = path.join(__dirname, 'survey_showdown_party_questions.json');

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // excludes I and O for readability
const AVATARS = ['😎', '🔥', '🦊', '🐼', '🐸', '🦁', '🦄', '🐙', '👑', '⚡', '🎯', '🍕', '🌮', '🎸', '🚀', '💎'];

function loadDefaultDeck() {
  try {
    const raw = fs.readFileSync(QUESTIONS_PATH, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.rounds) && data.rounds.length) {
      return {
        title: data.title || 'Friends And Feud',
        teamNames: Array.isArray(data.teamNames) && data.teamNames.length === 2 ? data.teamNames : ['TEAM BLUE', 'TEAM GOLD'],
        rounds: data.rounds
      };
    }
  } catch (err) {
    console.warn('Could not read survey_showdown_party_questions.json:', err.message);
  }
  return {
    title: 'Friends And Feud',
    teamNames: ['TEAM BLUE', 'TEAM GOLD'],
    rounds: [
      {
        question: 'Name a lie people tell when they are running late.',
        multiplier: 1,
        answers: [
          ['I’m on my way', 38],
          ['Five minutes away', 22],
          ['Traffic is crazy', 15],
          ['Just parking', 12],
          ['Leaving now', 8],
          ['Couldn’t find my keys', 5]
        ]
      }
    ]
  };
}

const DEFAULT_DECK = loadDefaultDeck();

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  if (!urls.length) urls.push(`http://localhost:${port}`);
  return urls;
}

function genId() {
  return crypto.randomBytes(6).toString('hex');
}

function genRoomCode(rooms) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return 'SHOW';
}

function randIndex(max) {
  return max <= 1 ? 0 : crypto.randomInt(0, max);
}

function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randIndex(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function roundMultiplierForSlot(slotIndex, totalRounds) {
  if (totalRounds <= 1) return 1;
  if (totalRounds === 2) return slotIndex === 0 ? 1 : 2;
  if (totalRounds === 3) return slotIndex === 0 ? 1 : (slotIndex === 1 ? 2 : 3);
  const singleCut = Math.ceil(totalRounds * 0.5);
  const doubleCut = Math.ceil(totalRounds * 0.75);
  if (slotIndex < singleCut) return 1;
  if (slotIndex < doubleCut) return 2;
  return 3;
}

function pickBalancedRounds(allRounds, count, usedHistory = [], nsfwModeOrBool = 'off') {
  const mode = normalizeNsfwMode(nsfwModeOrBool);
  const n = Math.max(1, Math.min(allRounds.length, count));
  const usedSet = new Set((Array.isArray(usedHistory) ? usedHistory : []).map(q => String(q || '').trim().toLowerCase()).filter(Boolean));
  const custom = shuffleArray(allRounds.filter(r => r.isCustom));
  const bankAll = allRounds.filter(r => {
    if (r.isCustom) return false;
    const tier = getRoundHeatTier(r);
    if (mode === 'off') return tier === 'clean';
    if (mode === 'mix') return tier !== 'unhinged';
    return tier === 'unhinged';
  });

  const picked = custom.slice(0, n).map(cloneRound);
  let needed = n - picked.length;

  if (needed > 0 && bankAll.length > 0) {
    if (mode === 'only') {
      // Pure 18+ Unhinged mode: draw strictly from explicit 'unhinged' boards (prioritizing our 63 single-word explicit boards)
      const explicitPack = bankAll.filter(r => r.nsfwTier === 'unhinged');
      const extraExplicit = bankAll.filter(r => r.nsfwTier !== 'unhinged');
      let freshExplicit = shuffleArray(explicitPack.filter(r => !usedSet.has(String(r.question || '').trim().toLowerCase())));
      if (freshExplicit.length < needed) {
        const fsSet = new Set(freshExplicit.map(r => r.question));
        freshExplicit = [...freshExplicit, ...shuffleArray(explicitPack.filter(r => !fsSet.has(r.question)))];
      }
      const combined = [...freshExplicit, ...shuffleArray(extraExplicit)].slice(0, needed);
      shuffleArray(combined).forEach(r => picked.push(cloneRound(r)));
    } else if (mode === 'mix') {
      // Spicy Mix: ONLY flirty 'spicy' + 'clean' (ZERO explicit 'unhinged' words!)
      const spicyPack = bankAll.filter(r => r.nsfwTier === 'spicy');
      const otherSafe = bankAll.filter(r => r.nsfwTier !== 'spicy');
      let freshSpicy = shuffleArray(spicyPack.filter(r => !usedSet.has(String(r.question || '').trim().toLowerCase())));
      if (freshSpicy.length < needed) {
        const fsSet = new Set(freshSpicy.map(r => r.question));
        freshSpicy = [...freshSpicy, ...shuffleArray(spicyPack.filter(r => !fsSet.has(r.question)))];
      }
      let freshOther = shuffleArray(otherSafe.filter(r => !usedSet.has(String(r.question || '').trim().toLowerCase())));
      if (freshOther.length < needed) {
        const foSet = new Set(freshOther.map(r => r.question));
        freshOther = [...freshOther, ...shuffleArray(otherSafe.filter(r => !foSet.has(r.question)))];
      }
      const spicyQuota = Math.min(freshSpicy.length, Math.ceil(needed * 0.5));
      const otherQuota = Math.min(freshOther.length, needed - spicyQuota);
      const blended = shuffleArray([
        ...freshSpicy.slice(0, spicyQuota),
        ...freshOther.slice(0, otherQuota)
      ]);
      if (blended.length < needed) {
        blended.push(...freshSpicy.slice(spicyQuota, spicyQuota + (needed - blended.length)));
      }
      blended.slice(0, needed).forEach(r => picked.push(cloneRound(r)));
    } else {
      let freshBank = shuffleArray(bankAll.filter(r => !usedSet.has(String(r.question || '').trim().toLowerCase())));
      if (freshBank.length < needed) {
        const freshSet = new Set(freshBank.map(r => r.question));
        const recycled = shuffleArray(bankAll.filter(r => !freshSet.has(r.question)));
        freshBank = [...freshBank, ...recycled];
      }
      for (let i = 0; i < Math.min(needed, freshBank.length); i++) {
        picked.push(cloneRound(freshBank[i]));
      }
    }
  }

  return picked.map((rd, idx) => ({
    ...rd,
    multiplier: rd.isCustom ? rd.multiplier : roundMultiplierForSlot(idx, picked.length)
  }));
}

function cloneRound(r) {
  return {
    question: String(r.question || 'Survey question').slice(0, 180),
    multiplier: [1, 2, 3].includes(Number(r.multiplier)) ? Number(r.multiplier) : 1,
    isCustom: !!r.isCustom,
    nsfw: !!r.nsfw,
    nsfwTier: r.nsfwTier || null,
    answers: (Array.isArray(r.answers) ? r.answers : []).slice(0, 8).map(a => [
      String(Array.isArray(a) ? a[0] : 'Answer').slice(0, 60),
      Math.max(0, Math.min(999, Math.round(Number(Array.isArray(a) ? a[1] : 0) || 0)))
    ]),
    revealed: [],
    awardedTo: null,
    awardedPoints: 0
  };
}

const rooms = new Map();

function createRoom(requestedCode, requestedPin) {
  const cleanReq = String(requestedCode || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  const code = cleanReq.length === 4 && !rooms.has(cleanReq) ? cleanReq : genRoomCode(rooms);
  const cleanPin = String(requestedPin || '').replace(/[^0-9]/g, '').slice(0, 4);
  const hostPin = cleanPin.length === 4 ? cleanPin : String(1000 + Math.floor(Math.random() * 9000));
  const room = {
    code,
    hostPin,
    hostOwner: { name: '', connected: false },
    createdAt: Date.now(),
    title: DEFAULT_DECK.title,
    teamNames: [...DEFAULT_DECK.teamNames],
    teamPhotoBuf: [null, null],
    teamPhotoMime: ['', ''],
    teamPhotoVer: [0, 0],
    logoData: '',
    settings: {
      roundCount: 8,
      turnSeconds: 25,
      faceoffSeconds: 15,
      stealSeconds: 25,
      enableFastMoney: true,
      maxPerTeam: 5,
      enableNsfw: false,
      nsfwMode: 'off',
      sipOnStrike: false
    },
    deck: DEFAULT_DECK.rounds.map(cloneRound),
    usedQuestions: [],
    rounds: pickBalancedRounds(DEFAULT_DECK.rounds, 8, [], 'off'),
    roundIndex: 0,
    scores: [0, 0],
    strikes: 0,
    phase: 'LOBBY',
    players: [],
    controlTeam: null,
    turnCursor: [0, 0],
    faceoffCursor: [0, 0],
    activePlayerId: null,
    faceoff: {
      pair: [null, null],
      buzzedPlayerId: null,
      firstResponderId: null,
      firstAnswerRank: null,
      secondChancePlayerId: null,
      winnerTeam: null,
      winnerPlayerId: null,
      cpuPending: false
    },
    lastGuess: null,
    pendingGuess: null,
    lastUndoSnapshot: null,
    stealSuggestions: [],
    teamChats: { 0: [], 1: [] },
    timer: {
      secondsLeft: 0,
      totalSeconds: 0,
      running: false,
      paused: false
    },
    timerOnExpire: null,
    fastMoney: null,
    tvSockets: new Set(),
    hostSockets: new Set(),
    playerSockets: new Map(), // playerId -> Set<ws>
    faceoffGraceTimers: new Map(), // playerId -> Timeout
    lastActivityAt: Date.now(),
    tickInterval: null,
    phaseTimeout: null
  };
  rooms.set(code, room);
  return room;
}

function getTeamPlayers(room, team) {
  return room.players.filter(p => p.team === team);
}

function currentRound(room) {
  return room.rounds[room.roundIndex] || room.rounds[0];
}

function roundBank(room) {
  const r = currentRound(room);
  if (!r) return 0;
  return r.answers.reduce((sum, a, i) => sum + (r.revealed.includes(i) ? Number(a[1] || 0) : 0), 0) * r.multiplier;
}

function clearFaceoffGrace(room, playerId = null) {
  if (!room?.faceoffGraceTimers) return;
  if (playerId) {
    const tid = room.faceoffGraceTimers.get(playerId);
    if (tid) { clearTimeout(tid); room.faceoffGraceTimers.delete(playerId); }
    return;
  }
  for (const tid of room.faceoffGraceTimers.values()) clearTimeout(tid);
  room.faceoffGraceTimers.clear();
}

function replaceOfflineFaceoffPlayer(room, offlinePlayerId) {
  clearFaceoffGrace(room, offlinePlayerId);
  if (!room || room.phase !== 'FACEOFF' || !Array.isArray(room.faceoff?.pair)) return;
  const p = findPlayer(room, offlinePlayerId);
  if (p && p.connected) return;
  const pairIdx = room.faceoff.pair.indexOf(offlinePlayerId);
  if (pairIdx === -1) return;
  const team = p ? p.team : pairIdx;
  if (team !== 0 && team !== 1) return;
  const candidates = getTeamPlayers(room, team).filter(x => x.connected && x.id !== offlinePlayerId);
  if (!candidates.length) return;
  const cursor = room.faceoffCursor?.[team] || 0;
  const nextPl = candidates[cursor % candidates.length];
  if (room.faceoffCursor) room.faceoffCursor[team] = cursor + 1;
  room.faceoff.pair[pairIdx] = nextPl.id;
  if (room.faceoff.secondChancePlayerId === offlinePlayerId) {
    room.faceoff.secondChancePlayerId = nextPl.id;
  }
  if (room.faceoff.buzzedPlayerId === offlinePlayerId) {
    room.faceoff.buzzedPlayerId = null;
    if (room.pendingGuess?.playerId === offlinePlayerId) room.pendingGuess = null;
  }
  sendToPlayer(room, nextPl.id, { type: 'toast', kind: 'info', message: '⚡ Teammate disconnected — you are up at the buzzer!' });
  broadcastState(room);
}

function scheduleFaceoffGrace(room, playerId) {
  if (!room || room.phase !== 'FACEOFF' || !Array.isArray(room.faceoff?.pair)) return;
  if (!room.faceoff.pair.includes(playerId)) return;
  clearFaceoffGrace(room, playerId);
  const tid = setTimeout(() => replaceOfflineFaceoffPlayer(room, playerId), 15000);
  room.faceoffGraceTimers.set(playerId, tid);
}

function stopTimers(room) {
  if (room.tickInterval) {
    clearInterval(room.tickInterval);
    room.tickInterval = null;
  }
  if (room.phaseTimeout) {
    clearTimeout(room.phaseTimeout);
    room.phaseTimeout = null;
  }
  clearFaceoffGrace(room);
  room.timer.running = false;
  room.timer.paused = false;
  room.timerOnExpire = null;
}

function startCountdown(room, seconds, onExpire) {
  stopTimers(room);
  room.timer = {
    secondsLeft: seconds,
    totalSeconds: seconds,
    running: true,
    paused: false
  };
  room.timerOnExpire = onExpire;
  room.tickInterval = setInterval(() => {
    if (!rooms.has(room.code)) {
      stopTimers(room);
      return;
    }
    if (room.timer.paused) return;
    room.timer.secondsLeft = Math.max(0, room.timer.secondsLeft - 1);
    if (room.phase !== 'SHOW_INTRO' && room.timer.secondsLeft > 0 && room.timer.secondsLeft <= 5) {
      broadcastFX(room, 'tick');
    }
    broadcastState(room);
    if (room.timer.secondsLeft <= 0) {
      const cb = room.timerOnExpire;
      stopTimers(room);
      if (cb) cb();
    }
  }, 1000);
}

function broadcastFX(room, kind, payload = {}) {
  const msg = JSON.stringify({ type: 'fx', kind, payload });
  for (const ws of room.tvSockets) {
    if (ws.readyState === 1) ws.send(msg);
  }
  if (kind === 'reaction') {
    for (const set of room.playerSockets.values()) {
      for (const ws of set) {
        if (ws.readyState === 1) ws.send(msg);
      }
    }
  }
}

function buildPublicRound(round, includeHidden) {
  if (!round) return null;
  const qRevealed = !!round.questionRevealed;
  return {
    question: includeHidden || qRevealed ? round.question : null,
    questionRevealed: qRevealed,
    multiplier: round.multiplier,
    totalAnswers: round.answers.length,
    revealed: [...round.revealed],
    awardedTo: round.awardedTo,
    awardedPoints: round.awardedPoints,
    answers: round.answers.map((a, idx) => {
      const isRev = round.revealed.includes(idx);
      if (includeHidden || isRev) {
        return { text: a[0], points: a[1], revealed: isRev };
      }
      return { text: null, points: null, revealed: false };
    })
  };
}

function sanitizeRoomState(room, audienceRole) {
  const r = currentRound(room);
  const isHost = audienceRole === 'host';
  const isTvOrHost = audienceRole === 'tv' || isHost;
  const includeHiddenAnswers = isHost; // ONLY the private Host Phone Console sees unrevealed answers!
  let fm = null;
  if (room.fastMoney) {
    const f = room.fastMoney;
    const n = f.prompts.length;
    const step = f.revealStep || 0;
    const isPlay = room.phase === 'FAST_MONEY_PLAY';
    const isReveal = room.phase === 'FAST_MONEY_REVEAL';
    const isOver = room.phase === 'GAME_OVER';
    let activeSlot = null;
    let activePromptIndex = null;
    let activePromptText = null;
    const isTieMode = f.mode === 'tiebreaker';
    const ansSteps = n * 3;
    const maxSteps = n * 5;
    if (isPlay) {
      activePromptIndex = Math.min(f.currentIndex || 0, Math.max(0, n - 1));
      activePromptText = f.prompts[activePromptIndex]?.prompt || null;
    } else if (isReveal && step >= 1 && step <= maxSteps) {
      if (step <= ansSteps) {
        activePromptIndex = Math.floor((step - 1) / 3);
        const inRow = (step - 1) % 3; // 0 = Question, 1 = P1 Answer, 2 = P2 Answer
        activeSlot = inRow === 2 ? 2 : 1;
      } else {
        const ptsIdx = step - ansSteps - 1;
        activePromptIndex = Math.floor(ptsIdx / 2);
        activeSlot = (ptsIdx % 2) === 0 ? 1 : 2;
      }
      activePromptText = f.prompts[activePromptIndex]?.prompt || null;
    }
    let runningTotal = 0;
    let runningP1Total = 0;
    let runningP2Total = 0;
    if (isOver) {
      runningP1Total = f.p1Total || 0;
      runningP2Total = f.p2Total || 0;
      runningTotal = f.totalPoints || 0;
    } else if (isReveal) {
      for (let i = 0; i < n; i++) {
        if (step >= ansSteps + i * 2 + 1) runningP1Total += f.p1Answers[i]?.points || 0;
        if (step >= ansSteps + i * 2 + 2) runningP2Total += f.p2Answers[i]?.points || 0;
      }
      runningTotal = runningP1Total + runningP2Total;
    }
    const p1Sched = Array.isArray(f.p1Schedule) && f.p1Schedule.length ? f.p1Schedule : f.prompts.map(() => f.players[0]);
    const p2Sched = Array.isArray(f.p2Schedule) && f.p2Schedule.length ? f.p2Schedule : f.prompts.map(() => f.players[1]);
    const activeP1Id = activePromptIndex !== null ? p1Sched[activePromptIndex] : f.players[0];
    const activeP2Id = activePromptIndex !== null ? p2Sched[activePromptIndex] : f.players[1];
    const p1Locked = isPlay && activePromptIndex !== null ? Boolean(f.p1Answers[activePromptIndex]) : false;
    const p2Locked = isPlay && activePromptIndex !== null ? Boolean(f.p2Answers[activePromptIndex]) : false;
    fm = {
      mode: f.mode || 'comeback',
      bonusPoints: f.bonusPoints || 150,
      goalPoints: f.goalPoints || 200,
      wonBonus: !!f.wonBonus,
      team: f.team,
      players: f.players,
      p1Schedule: p1Sched,
      p2Schedule: p2Sched,
      activeP1Id,
      activeP2Id,
      promptCount: n,
      revealStep: step,
      maxRevealSteps: maxSteps,
      activeSlot,
      activePromptIndex,
      activePromptText,
      p1Locked,
      p2Locked,
      p1DuplicateWarning: f.p1DuplicateWarning || null,
      p2DuplicateWarning: f.p2DuplicateWarning || null,
      runningTotal,
      runningP1Total,
      runningP2Total,
      p1Total: isHost || isOver || (isReveal && step >= maxSteps - 1) ? (f.p1Total || 0) : runningP1Total,
      p2Total: isHost || isOver || (isReveal && step >= maxSteps) ? (f.p2Total || 0) : runningP2Total,
      prompts: f.prompts.map((p, i) => {
        const p1AnsStep = i * 3 + 2;
        const p2AnsStep = i * 3 + 3;
        const p1PtsStep = ansSteps + i * 2 + 1;
        const p2PtsStep = ansSteps + i * 2 + 2;
        const p1AnsShown = isHost || isOver || (isReveal && step >= p1AnsStep);
        const p1PtsShown = isHost || isOver || (isReveal && step >= p1PtsStep);
        const p1Pending = isReveal && step >= p1AnsStep && step < p1PtsStep;
        const p2AnsShown = isHost || isOver || (isReveal && step >= p2AnsStep);
        const p2PtsShown = isHost || isOver || (isReveal && step >= p2PtsStep);
        const p2Pending = isReveal && step >= p2AnsStep && step < p2PtsStep;
        return {
          prompt: isHost ? p.prompt : ((isPlay || isReveal) && activePromptIndex === i ? p.prompt : null),
          topAnswers: isHost ? p.answers : undefined,
          p1PlayerId: p1Sched[i],
          p2PlayerId: p2Sched[i],
          p1Guess: p1AnsShown ? (f.p1Answers[i]?.guess ?? null) : null,
          p1Matched: isHost || p1PtsShown ? (f.p1Answers[i]?.matched ?? null) : null,
          p1Points: p1PtsShown ? (f.p1Answers[i]?.points ?? 0) : null,
          p1Pending,
          p2Guess: p2AnsShown ? (f.p2Answers[i]?.guess ?? null) : null,
          p2Matched: isHost || p2PtsShown ? (f.p2Answers[i]?.matched ?? null) : null,
          p2Points: p2PtsShown ? (f.p2Answers[i]?.points ?? 0) : null,
          p2Pending
        };
      }),
      revealedCount: f.revealedCount || 0,
      totalPoints: isHost || isOver || (isReveal && step >= maxSteps) ? (f.totalPoints || 0) : runningTotal,
      currentIndex: f.currentIndex || 0,
      duplicateWarning: f.duplicateWarning || null
    };
  }

  return {
    code: room.code,
    ...(isTvOrHost ? { hostPin: room.hostPin } : {}),
    hostOwner: room.hostOwner,
    hostHandover: isHost && room.hostHandover ? { targetName: room.hostHandover.targetName, targetPlayerId: room.hostHandover.targetPlayerId, token: room.hostHandover.token } : null,
    title: room.title,
    teamNames: room.teamNames,
    teamPhotos: [0, 1].map(t => (room.teamPhotoBuf?.[t] ? `/api/photo/${room.code}/team_${t}?v=${room.teamPhotoVer?.[t] || 1}` : '')),
    logoData: room.logoData,
    settings: room.settings,
    phase: room.phase,
    roundIndex: room.roundIndex,
    totalRounds: room.rounds.length,
    deckSize: room.deck.length,
    roundList: isHost ? room.rounds.map((rd, idx) => ({ index: idx, question: rd.question, multiplier: rd.multiplier })) : undefined,
    scores: room.scores,
    bank: roundBank(room),
    strikes: room.strikes,
    controlTeam: room.controlTeam,
    activePlayerId: room.activePlayerId,
    turnCursors: [...(room.turnCursor || [0, 0])],
    faceoffCursors: [...(room.faceoffCursor || [0, 0])],
    onDeckPlayerId: (() => {
      if (room.phase === 'MAIN_ROUND' && (room.controlTeam === 0 || room.controlTeam === 1)) {
        const tp = getTeamPlayers(room, room.controlTeam);
        if (tp.length > 1) {
          const nxt = tp[(room.turnCursor[room.controlTeam] || 0) % tp.length];
          if (nxt && nxt.id !== room.activePlayerId) return nxt.id;
        }
      }
      return null;
    })(),
    faceoff: room.faceoff,
    lastGuess: room.lastGuess,
    undoActionLabel: isHost ? (room.lastUndoSnapshot?.label || '') : '',
    undoIsRedo: isHost ? !!room.lastUndoSnapshot?.isUndo : false,
    pendingGuess: room.pendingGuess
      ? (isHost
          ? room.pendingGuess
          : {
              playerId: room.pendingGuess.playerId,
              playerName: room.pendingGuess.playerName,
              playerTeam: room.pendingGuess.playerTeam,
              phase: room.pendingGuess.phase,
              text: room.pendingGuess.text,
              timestamp: room.pendingGuess.timestamp
            })
      : null,
    stealSuggestions: room.stealSuggestions,
    timer: room.timer,
    round: buildPublicRound(r, includeHiddenAnswers),
    fastMoney: fm,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      photo: p.photoBuf ? `/api/photo/${room.code}/${p.id}?v=${p.photoVer || 1}` : '',
      team: p.team,
      connected: p.connected,
      isVip: p.isVip,
      ready: !!p.ready,
      stats: p.stats
    }))
  };
}

function broadcastState(room) {
  const tvPayload = JSON.stringify({ type: 'state', state: sanitizeRoomState(room, 'tv') });
  for (const ws of room.tvSockets) {
    if (ws.readyState === 1) ws.send(tvPayload);
  }
  const hostPayload = JSON.stringify({ type: 'state', state: sanitizeRoomState(room, 'host') });
  for (const ws of room.hostSockets) {
    if (ws.readyState === 1) ws.send(hostPayload);
  }
  const phonePayload = JSON.stringify({ type: 'state', state: sanitizeRoomState(room, 'player') });
  for (const set of room.playerSockets.values()) {
    for (const ws of set) {
      if (ws.readyState === 1) ws.send(phonePayload);
    }
  }
}

function broadcastToTeam(room, team, payloadObj) {
  const payload = JSON.stringify(payloadObj);
  for (const [playerId, set] of room.playerSockets.entries()) {
    const player = findPlayer(room, playerId);
    if (!player || player.team !== team) continue;
    for (const ws of set) {
      if (ws.readyState === 1) ws.send(payload);
    }
  }
}

function isFastMoneyPlayingPlayer(room, playerId) {
  const f = room?.fastMoney;
  if (!f || !playerId) return false;
  if (room.phase === 'FAST_MONEY_PICK') {
    return Array.isArray(f.players) && f.players.includes(playerId);
  }
  if (room.phase === 'FAST_MONEY_PLAY') {
    const n = Array.isArray(f.prompts) ? f.prompts.length : 0;
    const idx = Math.min(f.currentIndex || 0, Math.max(0, n - 1));
    const p1Sched = Array.isArray(f.p1Schedule) && f.p1Schedule.length ? f.p1Schedule : [];
    const p2Sched = Array.isArray(f.p2Schedule) && f.p2Schedule.length ? f.p2Schedule : [];
    const activeP1Id = p1Sched[idx] || f.players?.[0] || null;
    const activeP2Id = p2Sched[idx] || f.players?.[1] || null;
    return playerId === activeP1Id || playerId === activeP2Id;
  }
  return false;
}

function canTeamUseChat(room, player) {
  const team = player?.team;
  if (!room || (team !== 0 && team !== 1)) return false;
  if (room.phase === 'LOBBY') return true;
  if (room.phase === 'MAIN_ROUND') return room.controlTeam !== null && team !== room.controlTeam;
  if (room.phase === 'STEAL') return true;
  if (room.phase === 'PLAY_OR_PASS') return room.faceoff && room.faceoff.winnerTeam !== null && team !== room.faceoff.winnerTeam;
  if (room.phase === 'FAST_MONEY_PICK' || room.phase === 'FAST_MONEY_PLAY') {
    if (!room.fastMoney) return false;
    return !isFastMoneyPlayingPlayer(room, player.id);
  }
  return false;
}

function findPlayer(room, id) {
  return room.players.find(p => p.id === id) || null;
}

function ensureTeamVips(room) {
  for (const team of [0, 1]) {
    const members = room.players.filter(p => p.team === team);
    if (!members.length) continue;
    const vips = members.filter(p => p.isVip);
    if (vips.length === 0) {
      members[0].isVip = true;
    } else if (vips.length > 1) {
      vips.slice(1).forEach(p => { p.isVip = false; });
    }
  }
}

function assignFaceoffPair(room) {
  const blue = getTeamPlayers(room, 0);
  const gold = getTeamPlayers(room, 1);
  const bPlayer = blue.length ? blue[room.faceoffCursor[0] % blue.length] : null;
  const gPlayer = gold.length ? gold[room.faceoffCursor[1] % gold.length] : null;
  if (blue.length) room.faceoffCursor[0]++;
  if (gold.length) room.faceoffCursor[1]++;
  return [bPlayer ? bPlayer.id : null, gPlayer ? gPlayer.id : null];
}

function startRound(room, index) {
  stopTimers(room);
  room.roundIndex = Math.max(0, Math.min(room.rounds.length - 1, index));
  const r = currentRound(room);
  r.revealed = [];
  r.questionRevealed = false;
  r.awardedTo = null;
  r.awardedPoints = 0;
  room.strikes = 0;
  room.controlTeam = null;
  room.activePlayerId = null;
  room.lastGuess = null;
  room.pendingGuess = null;
  room.lastUndoSnapshot = null;
  room.stealSuggestions = [];
  const pair = assignFaceoffPair(room);
  room.faceoff = {
    pair,
    buzzedPlayerId: null,
    firstResponderId: null,
    firstAnswerRank: null,
    secondChancePlayerId: null,
    winnerTeam: null,
    winnerPlayerId: null,
    cpuPending: false
  };
  room.phase = 'ROUND_INTRO';
  broadcastState(room);

  room.phaseTimeout = setTimeout(() => {
    enterFaceoff(room);
  }, 2400);
}

function enterFaceoff(room) {
  stopTimers(room);
  room.phase = 'FACEOFF';
  room.faceoff.buzzedPlayerId = null;
  room.faceoff.firstResponderId = null;
  room.faceoff.firstAnswerRank = null;
  room.faceoff.secondChancePlayerId = null;
  room.activePlayerId = null;

  // If one team has 0 human players (solo/single-team mode), let the active team player buzz or answer directly!
  const [bId, gId] = room.faceoff.pair;
  if (!bId && !gId) {
    room.phase = 'LOBBY';
    broadcastState(room);
    return;
  }
  broadcastState(room);
}

function handleFaceoffBuzz(room, player) {
  if (room.phase !== 'FACEOFF') return;
  if (room.faceoff.buzzedPlayerId || room.faceoff.secondChancePlayerId) return;
  if (!room.faceoff.pair.includes(player.id)) return;

  room.faceoff.buzzedPlayerId = player.id;
  room.activePlayerId = player.id;
  player.stats.buzzWins++;
  broadcastFX(room, 'buzz', { playerId: player.id, name: player.name, team: player.team });
  broadcastState(room);
}

function queueGuessForHost(room, player, guessText) {
  const r = currentRound(room);
  const res = matchAnswer(guessText, r.answers, r.revealed);
  room.pendingGuess = {
    playerId: player.id,
    playerName: player.name,
    playerTeam: player.team,
    phase: room.phase,
    text: guessText,
    suggestedIndex: res.status === 'match' ? res.index : null,
    suggestedAnswer: res.status === 'match' ? res.answer : null,
    duplicateAnswer: res.status === 'duplicate' ? res.answer : null,
    timestamp: Date.now()
  };
  broadcastState(room);
}

function resolveFaceoffGuess(room, player, guessText, forcedResult = null) {
  if (room.phase !== 'FACEOFF' || room.activePlayerId !== player.id) return;
  if (!forcedResult && room.pendingGuess) return;
  const r = currentRound(room);
  if (r) r.questionRevealed = true;
  if (!forcedResult && room.hostSockets.size > 0) {
    queueGuessForHost(room, player, guessText);
    return;
  }
  stopTimers(room);
  room.pendingGuess = null;
  const res = forcedResult || matchAnswer(guessText, r.answers, r.revealed);

  if (res.status === 'match') {
    r.revealed.push(res.index);
    const pts = res.points * r.multiplier;
    player.stats.correct++;
    player.stats.points += pts;
    player.stats.streak = (player.stats.streak || 0) + 1;
    player.stats.bestStreak = Math.max(player.stats.bestStreak || 0, player.stats.streak);
    room.lastGuess = {
      playerId: player.id,
      playerName: player.name,
      text: guessText,
      outcome: 'match',
      points: pts,
      tileIndex: res.index,
      timestamp: Date.now()
    };
    broadcastFX(room, 'correct', { tileIndex: res.index });

    // Whoever gets an answer on the board first in the Face-Off immediately wins and chooses Play or Pass!
    winFaceoff(room, player.team, player.id);
    return;
  } else {
    // Miss during face-off
    room.lastGuess = {
      playerId: player.id,
      playerName: player.name,
      text: guessText || '(Time expired)',
      outcome: 'miss',
      points: 0,
      tileIndex: null,
      timestamp: Date.now()
    };
    if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
    broadcastFX(room, 'wrong');

    const otherId = room.faceoff.pair.find(id => id && id !== player.id) || null;
    if (!room.faceoff.firstResponderId) {
      if (otherId) {
        room.faceoff.firstResponderId = player.id;
        room.faceoff.firstAnswerRank = null;
        room.faceoff.secondChancePlayerId = otherId;
        room.activePlayerId = otherId;
        broadcastState(room);
        return;
      }
      // Single-team fallback: give them another buzz
      room.faceoff.buzzedPlayerId = null;
      room.activePlayerId = null;
      broadcastState(room);
      return;
    } else {
      // Second responder also missed!
      if (room.faceoff.firstAnswerRank !== null) {
        const firstPlayer = findPlayer(room, room.faceoff.firstResponderId);
        winFaceoff(room, firstPlayer.team, firstPlayer.id);
      } else {
        // Both missed -> next pair of players buzzes!
        room.faceoff.pair = assignFaceoffPair(room);
        enterFaceoff(room);
      }
    }
  }
}

function winFaceoff(room, team, playerId) {
  stopTimers(room);
  const r = currentRound(room);
  if (r) r.questionRevealed = true;
  room.faceoff.winnerTeam = team;
  room.faceoff.winnerPlayerId = playerId;
  room.activePlayerId = playerId;
  // If opposing team has 0 human players, auto-play!
  const otherTeamPlayers = getTeamPlayers(room, team === 0 ? 1 : 0);
  if (otherTeamPlayers.length === 0) {
    startMainRound(room, team);
    return;
  }
  room.phase = 'PLAY_OR_PASS';
  broadcastState(room);
}

function startMainRound(room, team) {
  stopTimers(room);
  const r = currentRound(room);
  if (r) r.questionRevealed = true;
  room.controlTeam = team;
  room.phase = 'MAIN_ROUND';
  advanceMainTurn(room, true);
}

function advanceMainTurn(room, resetToNextAfterFaceoff = false) {
  const teamPlayers = getTeamPlayers(room, room.controlTeam);
  if (!teamPlayers.length) {
    // Fallback if somehow controlling team is empty
    const other = room.controlTeam === 0 ? 1 : 0;
    if (getTeamPlayers(room, other).length) {
      room.controlTeam = other;
    } else {
      room.phase = 'LOBBY';
      broadcastState(room);
      return;
    }
  }
  const activeTeamPlayers = getTeamPlayers(room, room.controlTeam);
  if (resetToNextAfterFaceoff && room.faceoff.winnerPlayerId && room.controlTeam === room.faceoff.winnerTeam) {
    const idx = activeTeamPlayers.findIndex(p => p.id === room.faceoff.winnerPlayerId);
    if (idx >= 0) {
      room.turnCursor[room.controlTeam] = (idx + 1) % activeTeamPlayers.length;
    }
  }
  const cursor = room.turnCursor[room.controlTeam] % activeTeamPlayers.length;
  const nextPlayer = activeTeamPlayers[cursor];
  room.turnCursor[room.controlTeam] = (cursor + 1) % activeTeamPlayers.length;
  room.activePlayerId = nextPlayer.id;
  broadcastState(room);
}

function handleMainGuess(room, player, guessText, fromTimeout = false, forcedResult = null) {
  if (room.phase !== 'MAIN_ROUND' || room.activePlayerId !== player.id) return;
  if (!forcedResult && room.pendingGuess) return;
  if (!forcedResult && !fromTimeout && room.hostSockets.size > 0) {
    queueGuessForHost(room, player, guessText);
    return;
  }
  const r = currentRound(room);
  const res = forcedResult || (fromTimeout ? { status: 'miss' } : matchAnswer(guessText, r.answers, r.revealed));

  if (!forcedResult && res.status === 'duplicate' && !fromTimeout) {
    // Don't strike for repeating an already revealed answer!
    sendToPlayer(room, player.id, {
      type: 'toast',
      kind: 'warn',
      message: `"${res.answer}" is already on the board! Try another answer.`
    });
    return;
  }

  stopTimers(room);
  room.pendingGuess = null;

  if (res.status === 'match') {
    r.revealed.push(res.index);
    const pts = res.points * r.multiplier;
    player.stats.correct++;
    player.stats.points += pts;
    player.stats.streak = (player.stats.streak || 0) + 1;
    player.stats.bestStreak = Math.max(player.stats.bestStreak || 0, player.stats.streak);
    room.lastGuess = {
      playerId: player.id,
      playerName: player.name,
      text: guessText,
      outcome: 'match',
      points: pts,
      tileIndex: res.index,
      timestamp: Date.now()
    };
    broadcastFX(room, 'correct', { tileIndex: res.index });

    if (r.revealed.length >= r.answers.length) {
      // Cleared the board!
      awardRound(room, room.controlTeam);
    } else {
      broadcastState(room);
      room.phaseTimeout = setTimeout(() => {
        if (room.phase === 'MAIN_ROUND') advanceMainTurn(room);
      }, 1300);
    }
    return;
  }

  // Miss -> Strike!
  room.strikes = Math.min(3, room.strikes + 1);
  room.lastGuess = {
    playerId: player.id,
    playerName: player.name,
    text: fromTimeout ? '(Time expired)' : guessText,
    outcome: 'miss',
    points: 0,
    tileIndex: null,
    timestamp: Date.now()
  };
  if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
  broadcastFX(room, 'wrong', { strikes: room.strikes });

  if (room.strikes >= 3) {
    const stealTeam = room.controlTeam === 0 ? 1 : 0;
    const stealPlayers = getTeamPlayers(room, stealTeam);
    if (stealPlayers.length === 0) {
      // Solo team mode: 3 strikes ends round and awards what's in the bank!
      broadcastState(room);
      room.phaseTimeout = setTimeout(() => {
        awardRound(room, room.controlTeam);
      }, 1600);
      return;
    }
    broadcastState(room);
    room.phaseTimeout = setTimeout(() => {
      enterSteal(room, stealTeam);
    }, 1700);
  } else {
    broadcastState(room);
    room.phaseTimeout = setTimeout(() => {
      if (room.phase === 'MAIN_ROUND') advanceMainTurn(room);
    }, 1500);
  }
}

function enterSteal(room, stealTeam) {
  stopTimers(room);
  room.phase = 'STEAL';
  room.pendingGuess = null;
  room.stealSuggestions = [];
  const stealPlayers = getTeamPlayers(room, stealTeam);
  const captain = stealPlayers.find(p => p.isVip) || stealPlayers[0] || null;
  room.activePlayerId = captain ? captain.id : null;
  broadcastState(room);
}

function resolveSteal(room, player, guessText, fromTimeout = false, forcedResult = null) {
  if (room.phase !== 'STEAL') return;
  const stealTeam = room.controlTeam === 0 ? 1 : 0;
  if (player && player.team !== stealTeam) return;
  if (!forcedResult && room.pendingGuess) return;
  if (!forcedResult && !fromTimeout && room.hostSockets.size > 0 && player) {
    queueGuessForHost(room, player, guessText);
    return;
  }
  stopTimers(room);
  room.pendingGuess = null;

  const r = currentRound(room);
  const res = forcedResult || (!guessText ? { status: 'miss' } : matchAnswer(guessText, r.answers, r.revealed));

  if (res.status === 'match') {
    r.revealed.push(res.index);
    const pts = res.points * r.multiplier;
    if (player) {
      player.stats.correct++;
      player.stats.points += pts;
      player.stats.stealWins = (player.stats.stealWins || 0) + 1;
      player.stats.streak = (player.stats.streak || 0) + 1;
      player.stats.bestStreak = Math.max(player.stats.bestStreak || 0, player.stats.streak);
    }
    room.lastGuess = {
      playerId: player ? player.id : null,
      playerName: player ? player.name : room.teamNames[stealTeam],
      text: guessText,
      outcome: 'steal_win',
      points: pts,
      tileIndex: res.index,
      timestamp: Date.now()
    };
    broadcastFX(room, 'correct', { tileIndex: res.index });
    awardRound(room, stealTeam);
  } else {
    room.lastGuess = {
      playerId: player ? player.id : null,
      playerName: player ? player.name : room.teamNames[stealTeam],
      text: fromTimeout && !guessText ? '(Time expired)' : guessText,
      outcome: 'steal_fail',
      points: 0,
      tileIndex: null,
      timestamp: Date.now()
    };
    if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
    broadcastFX(room, 'wrong');
    awardRound(room, room.controlTeam);
  }
}

function awardRound(room, winnerTeam) {
  stopTimers(room);
  const r = currentRound(room);
  if (r) r.questionRevealed = true;
  const pts = roundBank(room);
  if (r.awardedTo !== null) {
    room.scores[r.awardedTo] = Math.max(0, room.scores[r.awardedTo] - r.awardedPoints);
  }
  room.scores[winnerTeam] += pts;
  r.awardedTo = winnerTeam;
  r.awardedPoints = pts;
  room.phase = 'ROUND_END';
  room.activePlayerId = null;
  broadcastFX(room, 'win');
  broadcastState(room);
}

function revealMissedTile(room, tileIndex) {
  const r = currentRound(room);
  if (!r || !r.answers[tileIndex]) return;
  if (!r.revealed.includes(tileIndex)) {
    r.revealed.push(tileIndex);
    broadcastFX(room, 'correct', { tileIndex });
    broadcastState(room);
  }
}

function advanceAfterRound(room) {
  stopTimers(room);
  if (room.roundIndex + 1 < room.rounds.length) {
    startRound(room, room.roundIndex + 1);
    return;
  }
  if (room.settings.enableFastMoney) {
    const isTie = room.scores[0] === room.scores[1];
    if (isTie && getTeamPlayers(room, 0).length >= 1 && getTeamPlayers(room, 1).length >= 1) {
      startFastMoneyPick(room, null, 'tiebreaker');
      return;
    }
    const losingTeam = room.scores[0] < room.scores[1] ? 0 : 1;
    const winningTeam = losingTeam === 0 ? 1 : 0;
    const bonusPts = 150;
    // Only play Comeback Fast Money if winning the +150 pt bonus would actually beat the leading team
    if (room.scores[losingTeam] + bonusPts > room.scores[winningTeam] && getTeamPlayers(room, losingTeam).length >= 1) {
      startFastMoneyPick(room, losingTeam, 'comeback');
      return;
    }
  }
  room.phase = 'GAME_OVER';
  broadcastFX(room, 'win');
  broadcastState(room);
}

function recordUsedQuestions(room, list) {
  if (!Array.isArray(room.usedQuestions)) room.usedQuestions = [];
  const seen = new Set(room.usedQuestions);
  for (const q of list) {
    const clean = String(q || '').trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      room.usedQuestions.push(clean);
    }
  }
  if (room.usedQuestions.length >= room.deck.length - 12) {
    room.usedQuestions = room.usedQuestions.slice(-20);
  }
}

function startFastMoneyPick(room, team, mode = 'comeback') {
  stopTimers(room);
  const setIndex = randIndex(FAST_MONEY_SETS.length);
  const set = pickFastMoneyPrompts(room.deck, room.rounds, 5, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
  recordUsedQuestions(room, set.map(p => p.prompt));
  let p1 = null;
  let p2 = null;
  let p1Schedule = [];
  let p2Schedule = [];
  if (mode === 'tiebreaker') {
    const t0 = shuffleArray(getTeamPlayers(room, 0));
    const t1 = shuffleArray(getTeamPlayers(room, 1));
    p1 = t0[0]?.id || null;
    p2 = t1[0]?.id || null;
    p1Schedule = set.map((_, i) => t0[i % t0.length]?.id || null);
    p2Schedule = set.map((_, i) => t1[i % t1.length]?.id || null);
  } else {
    const teamPlayers = shuffleArray(getTeamPlayers(room, team));
    p1 = teamPlayers[0]?.id || null;
    p2 = teamPlayers[1]?.id || teamPlayers[0]?.id || null;
    p1Schedule = set.map(() => p1);
    p2Schedule = set.map(() => p2);
  }
  room.fastMoney = {
    mode,
    bonusPoints: 150,
    goalPoints: 200,
    wonBonus: false,
    team: mode === 'tiebreaker' ? null : team,
    players: [p1, p2],
    p1Schedule,
    p2Schedule,
    setIndex,
    prompts: set,
    p1Answers: [],
    p2Answers: [],
    currentIndex: 0,
    revealedCount: 0,
    revealStep: 0,
    scoredAwarded: false,
    awardedDelta: [0, 0],
    p1Total: 0,
    p2Total: 0,
    totalPoints: 0,
    duplicateWarning: null
  };
  room.phase = 'FAST_MONEY_PICK';
  room.activePlayerId = p1;
  broadcastState(room);
}

function beginFastMoneyPlayer(room) {
  stopTimers(room);
  const fm = room.fastMoney;
  if (!fm) return;
  fm.currentIndex = 0;
  fm.duplicateWarning = null;
  fm.p1DuplicateWarning = null;
  fm.p2DuplicateWarning = null;
  room.phase = 'FAST_MONEY_PLAY';
  room.activePlayerId = null;
  broadcastState(room);
}

function submitFastMoneyAnswer(room, player, text) {
  const fm = room.fastMoney;
  if (!fm || room.phase !== 'FAST_MONEY_PLAY') return;
  const idx = fm.currentIndex || 0;
  const promptObj = fm.prompts[idx];
  if (!promptObj) return;

  const expectedP1 = fm.p1Schedule ? fm.p1Schedule[idx] : fm.players[0];
  const expectedP2 = fm.p2Schedule ? fm.p2Schedule[idx] : fm.players[1];
  const isSolo = expectedP1 && expectedP1 === expectedP2;
  let slot = 0;
  if (isSolo) {
    if (player.id !== expectedP1) return;
    slot = !fm.p1Answers[idx] ? 1 : (!fm.p2Answers[idx] ? 2 : 0);
  } else {
    if (player.id === expectedP1) slot = 1;
    else if (player.id === expectedP2) slot = 2;
    if (slot === 1 && fm.p1Answers[idx]) return;
    if (slot === 2 && fm.p2Answers[idx]) return;
  }
  if (!slot) return;

  const clean = String(text || '').trim().slice(0, 60);
  if (fm.mode !== 'tiebreaker') {
    const otherAns = slot === 1 ? fm.p2Answers[idx] : fm.p1Answers[idx];
    if (otherAns && clean && isFastMoneyDuplicate(otherAns.guess, clean, promptObj)) {
      const warn = 'Duplicate answer! Say something else!';
      if (slot === 1) fm.p1DuplicateWarning = warn;
      else fm.p2DuplicateWarning = warn;
      fm.duplicateWarning = warn;
      broadcastFX(room, 'fm_duplicate');
      broadcastState(room);
      return;
    }
  }

  if (slot === 1) fm.p1DuplicateWarning = null;
  else fm.p2DuplicateWarning = null;
  fm.duplicateWarning = null;

  const scored = scoreFastMoneyGuess(clean, promptObj);
  const arr = slot === 1 ? fm.p1Answers : fm.p2Answers;
  arr[idx] = { guess: clean || '—', matched: scored.matched, points: scored.points };
  if (player && scored.points > 0) {
    player.stats.fmPoints = (player.stats.fmPoints || 0) + scored.points;
  }

  if (fm.p1Answers[idx] && fm.p2Answers[idx]) {
    fm.p1DuplicateWarning = null;
    fm.p2DuplicateWarning = null;
    fm.duplicateWarning = null;
    fm.currentIndex = idx + 1;
    if (fm.currentIndex >= fm.prompts.length) {
      finishFastMoneyPlay(room);
      return;
    }
  }
  broadcastState(room);
}

function reassignFastMoneySlot(room, slot) {
  const fm = room.fastMoney;
  if (!fm || (room.phase !== 'FAST_MONEY_PLAY' && room.phase !== 'FAST_MONEY_PICK')) return false;
  const idx = fm.currentIndex || 0;
  const sched = slot === 1 ? fm.p1Schedule : fm.p2Schedule;
  const currentId = (Array.isArray(sched) ? sched[idx] : fm.players?.[slot - 1]) || null;
  const targetTeam = fm.mode === 'tiebreaker' ? (slot === 1 ? 0 : 1) : fm.team;
  const connectedTeam = room.players.filter(p => p.team === targetTeam && p.connected);
  if (!connectedTeam.length) return false;
  const otherSlotId = slot === 1 ? (fm.p2Schedule?.[idx] || fm.players?.[1]) : (fm.p1Schedule?.[idx] || fm.players?.[0]);
  const replacement =
    connectedTeam.find(p => p.id !== currentId && p.id !== otherSlotId) ||
    connectedTeam.find(p => p.id !== currentId) ||
    connectedTeam[0];
  if (!replacement) return false;
  fm.players[slot - 1] = replacement.id;
  if (Array.isArray(sched)) {
    for (let i = idx; i < sched.length; i++) {
      if (!sched[i] || sched[i] === currentId) sched[i] = replacement.id;
    }
  }
  sendToPlayer(room, replacement.id, { type: 'toast', kind: 'info', message: '⚡ You were subbed into Fast Money — answer now!' });
  broadcastState(room);
  return true;
}

function skipFastMoneySlot(room, slot) {
  const fm = room.fastMoney;
  if (!fm || room.phase !== 'FAST_MONEY_PLAY') return;
  const idx = fm.currentIndex || 0;
  if (idx >= fm.prompts.length) return;
  const arr = slot === 1 ? fm.p1Answers : fm.p2Answers;
  if (!arr[idx]) {
    arr[idx] = { guess: '—', matched: null, points: 0 };
  }
  if (fm.p1Answers[idx] && fm.p2Answers[idx]) {
    fm.p1DuplicateWarning = null;
    fm.p2DuplicateWarning = null;
    fm.duplicateWarning = null;
    fm.currentIndex = idx + 1;
    if (fm.currentIndex >= fm.prompts.length) {
      finishFastMoneyPlay(room);
      return;
    }
  }
  broadcastState(room);
}

function finishFastMoneyPlay(room) {
  stopTimers(room);
  const fm = room.fastMoney;
  if (!fm) return;
  for (let i = 0; i < fm.prompts.length; i++) {
    if (!fm.p1Answers[i]) fm.p1Answers[i] = { guess: '—', matched: null, points: 0 };
    if (!fm.p2Answers[i]) fm.p2Answers[i] = { guess: '—', matched: null, points: 0 };
  }
  recalcFastMoneyTotal(room);
  fm.revealedCount = 0;
  fm.revealStep = 0;
  fm.scoredAwarded = false;
  fm.awardedDelta = [0, 0];
  room.phase = 'FAST_MONEY_REVEAL';
  room.activePlayerId = null;
  broadcastState(room);
}

function recalcFastMoneyTotal(room) {
  const fm = room.fastMoney;
  if (!fm) return 0;
  let p1Total = 0;
  let p2Total = 0;
  for (let i = 0; i < fm.prompts.length; i++) {
    p1Total += fm.p1Answers[i]?.points || 0;
    p2Total += fm.p2Answers[i]?.points || 0;
  }
  fm.p1Total = p1Total;
  fm.p2Total = p2Total;
  fm.totalPoints = p1Total + p2Total;
  fm.wonBonus = fm.mode !== 'tiebreaker' && fm.totalPoints >= (fm.goalPoints || 200);
  return fm.totalPoints;
}

function applyFastMoneyFinalScore(room) {
  const fm = room.fastMoney;
  if (!fm) return;
  recalcFastMoneyTotal(room);
  const prev = Array.isArray(fm.awardedDelta) ? fm.awardedDelta : [0, 0];
  room.scores[0] = Math.max(0, room.scores[0] - prev[0]);
  room.scores[1] = Math.max(0, room.scores[1] - prev[1]);
  let nextDelta = [0, 0];
  if (fm.mode === 'tiebreaker') {
    nextDelta = [fm.p1Total, fm.p2Total];
  } else if (fm.wonBonus && (fm.team === 0 || fm.team === 1)) {
    nextDelta[fm.team] = fm.bonusPoints || 150;
  }
  room.scores[0] += nextDelta[0];
  room.scores[1] += nextDelta[1];
  fm.awardedDelta = nextDelta;
}

function revealNextFastMoney(room) {
  const fm = room.fastMoney;
  if (!fm || room.phase !== 'FAST_MONEY_REVEAL') return;
  const n = fm.prompts.length;
  const ansSteps = n * 3;
  const maxSteps = n * 5;
  const prevStep = fm.revealStep || 0;

  if (prevStep < maxSteps) {
    let prevTotal = 0;
    for (let i = 0; i < n; i++) {
      if (prevStep >= ansSteps + i * 2 + 1) prevTotal += fm.p1Answers[i]?.points || 0;
      if (prevStep >= ansSteps + i * 2 + 2) prevTotal += fm.p2Answers[i]?.points || 0;
    }

    const nextStep = prevStep + 1;
    fm.revealStep = nextStep;
    fm.revealedCount = nextStep <= ansSteps ? 0 : Math.floor((nextStep - ansSteps) / 2);

    let isP1, rowIdx, subStep; // 1 = Show Question, 2 = Show Answer, 3 = Reveal Score
    if (nextStep <= ansSteps) {
      rowIdx = Math.floor((nextStep - 1) / 3);
      const inRow = (nextStep - 1) % 3; // 0 = Question, 1 = P1 Answer, 2 = P2 Answer
      isP1 = inRow !== 2;
      subStep = inRow === 0 ? 1 : 2;
    } else {
      const ptsIdx = nextStep - ansSteps - 1;
      rowIdx = Math.floor(ptsIdx / 2);
      isP1 = (ptsIdx % 2) === 0;
      subStep = 3;
    }

    if (subStep === 2) {
      broadcastFX(room, 'fm_reveal', { slot: isP1 ? 1 : 2, index: rowIdx });
    } else if (subStep === 3) {
      const entry = isP1 ? fm.p1Answers[rowIdx] : fm.p2Answers[rowIdx];
      const pts = entry?.points || 0;
      const newTotal = prevTotal + pts;
      if (pts > 0) {
        if (fm.mode !== 'tiebreaker' && prevTotal < (fm.goalPoints || 200) && newTotal >= (fm.goalPoints || 200)) {
          broadcastFX(room, 'win');
        } else {
          broadcastFX(room, 'fm_ding');
        }
      } else {
        broadcastFX(room, 'fm_zero');
      }
    }

    if (nextStep === maxSteps && !fm.scoredAwarded) {
      fm.scoredAwarded = true;
      applyFastMoneyFinalScore(room);
      if (fm.mode === 'tiebreaker' && fm.p1Total !== fm.p2Total) {
        broadcastFX(room, 'win');
      }
    }
    broadcastState(room);
  } else {
    room.phase = 'GAME_OVER';
    broadcastFX(room, 'win');
    broadcastState(room);
  }
}

function hostOverrideAccept(room, tileIndex) {
  const r = currentRound(room);
  if (!r || !r.answers[tileIndex] || r.revealed.includes(tileIndex)) return;
  r.revealed.push(tileIndex);
  const pts = Number(r.answers[tileIndex][1] || 0) * r.multiplier;
  const prevGuess = room.lastGuess;
  const guessPlayer = prevGuess?.playerId ? findPlayer(room, prevGuess.playerId) : null;

  if (prevGuess && (prevGuess.outcome === 'miss' || prevGuess.outcome === 'steal_fail')) {
    if (guessPlayer) {
      guessPlayer.stats.correct++;
      guessPlayer.stats.points += pts;
      guessPlayer.stats.misses = Math.max(0, (guessPlayer.stats.misses || 0) - 1);
      guessPlayer.stats.streak = (guessPlayer.stats.streak || 0) + 1;
      guessPlayer.stats.bestStreak = Math.max(guessPlayer.stats.bestStreak || 0, guessPlayer.stats.streak);
    }
    room.lastGuess = {
      ...prevGuess,
      outcome: prevGuess.outcome === 'steal_fail' ? 'steal_win' : 'match',
      points: pts,
      tileIndex
    };
  }
  broadcastFX(room, 'correct', { tileIndex });

  // Handle Host Override during FACEOFF (first answer on board wins Play or Pass immediately)
  if (room.phase === 'FACEOFF' && guessPlayer) {
    winFaceoff(room, guessPlayer.team, guessPlayer.id);
    return;
  }

  // Handle Host Override undoing a 3rd strike that just moved to STEAL
  if (room.phase === 'STEAL' && prevGuess?.outcome === 'miss' && guessPlayer && guessPlayer.team === room.controlTeam) {
    stopTimers(room);
    room.phase = 'MAIN_ROUND';
    room.strikes = Math.max(0, room.strikes - 1);
    if (r.revealed.length >= r.answers.length) {
      awardRound(room, room.controlTeam);
    } else {
      advanceMainTurn(room);
    }
    return;
  }

  if (room.phase === 'MAIN_ROUND') {
    if (prevGuess?.outcome === 'miss') {
      room.strikes = Math.max(0, room.strikes - 1);
    }
    if (r.revealed.length >= r.answers.length) {
      awardRound(room, room.controlTeam);
      return;
    }
  } else if (room.phase === 'ROUND_END' && prevGuess?.outcome === 'steal_fail') {
    const stealTeam = room.controlTeam === 0 ? 1 : 0;
    awardRound(room, stealTeam);
    return;
  } else if (room.phase === 'ROUND_END' && r.awardedTo !== null) {
    const newBank = roundBank(room);
    const diff = newBank - r.awardedPoints;
    room.scores[r.awardedTo] = Math.max(0, room.scores[r.awardedTo] + diff);
    r.awardedPoints = newBank;
  } else if (room.phase === 'STEAL') {
    const stealTeam = room.controlTeam === 0 ? 1 : 0;
    awardRound(room, stealTeam);
    return;
  }
  broadcastState(room);
}

function sendToPlayer(room, playerId, obj) {
  const set = room.playerSockets.get(playerId);
  if (!set) return;
  const payload = JSON.stringify(obj);
  for (const ws of set) {
    if (ws.readyState === 1) ws.send(payload);
  }
}

function resetToLobby(room) {
  stopTimers(room);
  broadcastFX(room, 'music_stop');
  room.phase = 'LOBBY';
  room.lastActivityAt = Date.now();
  room.scores = [0, 0];
  room.bank = 0;
  room.strikes = 0;
  room.roundIndex = 0;
  room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
  room.controlTeam = null;
  room.activePlayerId = null;
  room.faceoff = { pair: [], buzzedPlayerId: null, buzzedTeam: null, firstAnswer: null, secondChancePlayerId: null, secondAnswer: null, winnerTeam: null, winnerPlayerId: null };
  room.lastGuess = null;
  room.pendingGuess = null;
  room.lastUndoSnapshot = null;
  room.fastMoney = null;
  room.teamChats = { 0: [], 1: [] };
  room.teamPhotoBuf = [null, null];
  room.teamPhotoMime = ['', ''];
  room.teamPhotoVer = [(room.teamPhotoVer?.[0] || 0) + 1, (room.teamPhotoVer?.[1] || 0) + 1];
  room.players.forEach(p => {
    p.stats = { points: 0, correct: 0, misses: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 };
    p.ready = false;
    p.lastWingGifAt = 0;
    // Clear session-only headshots so each new game re-asks players for a fresh photo
    p.photoBuf = null;
    p.photoMime = '';
    p.photoVer = (p.photoVer || 0) + 1;
    if (p.team !== 0 && p.team !== 1) {
      const bCount = room.players.filter(x => x.team === 0).length;
      const gCount = room.players.filter(x => x.team === 1).length;
      p.team = bCount <= gCount ? 0 : 1;
    }
  });
  ensureTeamVips(room);
  broadcastState(room);
  broadcastToTeam(room, 0, { type: 'team_chat', team: 0, messages: [] });
  broadcastToTeam(room, 1, { type: 'team_chat', team: 1, messages: [] });
}

function startShowIntro(room) {
  stopTimers(room);
  room.phase = 'SHOW_INTRO';
  room.roundIndex = 0;
  room.strikes = 0;
  room.controlTeam = null;
  room.activePlayerId = null;
  room.lastGuess = null;
  startCountdown(room, 28, () => {
    if (room.phase === 'SHOW_INTRO') {
      broadcastFX(room, 'music_stop');
      startRound(room, 0);
    }
  });
  broadcastFX(room, 'music_intro');
  broadcastState(room);
}

const UNDOABLE_HOST_ACTIONS = {
  judge_approve: 'Approve Answer',
  judge_wrong: 'Mark Wrong',
  judge_retry: 'Ask Retry',
  override_accept: 'Judge Override',
  add_strike: 'Add Strike',
  clear_strikes: 'Clear Strikes',
  skip_turn: 'Skip Turn',
  award_round: 'Award Round',
  force_play_or_pass: 'Play / Pass',
  reset_buzzer: 'Undo Early Buzz',
  reveal_tile: 'Reveal Tile',
  reveal_next_missed: 'Reveal Missed',
  adjust_score: 'Score Adjust',
  next_round: 'Next Round'
};

function captureUndoState(room) {
  return {
    phase: room.phase,
    scores: [...(room.scores || [0, 0])],
    roundIndex: room.roundIndex,
    strikes: room.strikes,
    controlTeam: room.controlTeam,
    activePlayerId: room.activePlayerId,
    turnCursor: [...(room.turnCursor || [0, 0])],
    faceoffCursor: [...(room.faceoffCursor || [0, 0])],
    faceoff: JSON.parse(JSON.stringify(room.faceoff || {})),
    pendingGuess: room.pendingGuess ? JSON.parse(JSON.stringify(room.pendingGuess)) : null,
    lastGuess: room.lastGuess ? JSON.parse(JSON.stringify(room.lastGuess)) : null,
    stealSuggestions: JSON.parse(JSON.stringify(room.stealSuggestions || [])),
    rounds: (room.rounds || []).map(r => ({
      revealed: [...(r.revealed || [])],
      awardedTo: r.awardedTo ?? null,
      awardedPoints: r.awardedPoints || 0,
      questionRevealed: !!r.questionRevealed
    })),
    playerStats: Object.fromEntries((room.players || []).map(p => [p.id, JSON.parse(JSON.stringify(p.stats || {}))]))
  };
}

function restoreUndoState(room, snap) {
  stopTimers(room);
  room.phase = snap.phase;
  room.scores = [...snap.scores];
  room.roundIndex = snap.roundIndex;
  room.strikes = snap.strikes;
  room.controlTeam = snap.controlTeam;
  room.activePlayerId = snap.activePlayerId;
  room.turnCursor = [...snap.turnCursor];
  room.faceoffCursor = [...snap.faceoffCursor];
  room.faceoff = JSON.parse(JSON.stringify(snap.faceoff));
  room.pendingGuess = snap.pendingGuess ? JSON.parse(JSON.stringify(snap.pendingGuess)) : null;
  room.lastGuess = snap.lastGuess ? JSON.parse(JSON.stringify(snap.lastGuess)) : null;
  room.stealSuggestions = JSON.parse(JSON.stringify(snap.stealSuggestions || []));
  if (Array.isArray(room.rounds) && Array.isArray(snap.rounds)) {
    snap.rounds.forEach((sr, idx) => {
      const r = room.rounds[idx];
      if (!r) return;
      r.revealed = [...sr.revealed];
      r.awardedTo = sr.awardedTo;
      r.awardedPoints = sr.awardedPoints;
      r.questionRevealed = !!sr.questionRevealed;
    });
  }
  if (snap.playerStats && Array.isArray(room.players)) {
    room.players.forEach(p => {
      if (snap.playerStats[p.id]) p.stats = JSON.parse(JSON.stringify(snap.playerStats[p.id]));
    });
  }
}

function handleHostAction(room, msg) {
  if (UNDOABLE_HOST_ACTIONS[msg.action]) {
    room.lastUndoSnapshot = {
      label: UNDOABLE_HOST_ACTIONS[msg.action],
      origLabel: UNDOABLE_HOST_ACTIONS[msg.action],
      isUndo: false,
      state: captureUndoState(room)
    };
  }
  switch (msg.action) {
    case 'undo_last_action': {
      const prev = room.lastUndoSnapshot;
      if (!prev || !prev.state) break;
      const currentSnap = captureUndoState(room);
      const nextIsUndo = !prev.isUndo;
      room.lastUndoSnapshot = {
        label: nextIsUndo ? prev.origLabel : prev.origLabel,
        origLabel: prev.origLabel,
        isUndo: nextIsUndo,
        state: currentSnap
      };
      restoreUndoState(room, prev.state);
      broadcastState(room);
      break;
    }
    case 'start_game': {
      room.lastUndoSnapshot = null;
      const livePlayers = room.players.filter(p => p.connected);
      if (livePlayers.length === 0 || !livePlayers.every(p => p.ready)) return;
      room.scores = [0, 0];
      room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
      recordUsedQuestions(room, room.rounds.map(r => r.question));
      room.turnCursor = [0, 0];
      room.faceoffCursor = [0, 0];
      room.players.forEach(p => {
        p.stats = { points: 0, correct: 0, misses: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 };
      });
      if (msg.skipIntro) startRound(room, 0);
      else startShowIntro(room);
      break;
    }
    case 'skip_intro': {
      if (room.phase === 'SHOW_INTRO') {
        stopTimers(room);
        broadcastFX(room, 'music_stop');
        startRound(room, 0);
      }
      break;
    }
    case 'update_settings': {
      if (typeof msg.title === 'string' && msg.title.trim()) {
        room.title = msg.title.trim().slice(0, 44);
      }
      if (Array.isArray(msg.teamNames) && msg.teamNames.length === 2) {
        room.teamNames = [
          String(msg.teamNames[0] || 'TEAM BLUE').trim().slice(0, 24) || 'TEAM BLUE',
          String(msg.teamNames[1] || 'TEAM GOLD').trim().slice(0, 24) || 'TEAM GOLD'
        ];
      }
      if (typeof msg.logoData === 'string') {
        room.logoData = msg.logoData;
      }
      if (msg.settings && typeof msg.settings === 'object') {
        if (msg.settings.roundCount !== undefined) {
          room.settings.roundCount = Math.max(1, Math.min(room.deck.length, Number(msg.settings.roundCount) || 8));
          if (room.phase === 'LOBBY') {
            room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
          }
        }
        if (msg.settings.turnSeconds !== undefined) {
          room.settings.turnSeconds = Math.max(10, Math.min(60, Number(msg.settings.turnSeconds) || 25));
        }
        if (msg.settings.faceoffSeconds !== undefined) {
          room.settings.faceoffSeconds = Math.max(8, Math.min(45, Number(msg.settings.faceoffSeconds) || 15));
        }
        if (msg.settings.stealSeconds !== undefined) {
          room.settings.stealSeconds = Math.max(10, Math.min(60, Number(msg.settings.stealSeconds) || 25));
        }
        if (msg.settings.enableFastMoney !== undefined) {
          room.settings.enableFastMoney = !!msg.settings.enableFastMoney;
        }
        if (msg.settings.maxPerTeam !== undefined) {
          room.settings.maxPerTeam = Math.max(1, Math.min(10, Math.round(Number(msg.settings.maxPerTeam) || 5)));
        }
        if (msg.settings.nsfwMode !== undefined || msg.settings.enableNsfw !== undefined) {
          const nextMode = msg.settings.nsfwMode !== undefined
            ? normalizeNsfwMode(msg.settings.nsfwMode)
            : (msg.settings.enableNsfw ? 'mix' : 'off');
          const prevMode = normalizeNsfwMode(room.settings.nsfwMode ?? room.settings.enableNsfw);
          room.settings.nsfwMode = nextMode;
          room.settings.enableNsfw = nextMode !== 'off';
          if (nextMode === 'off' && msg.settings.sipOnStrike === undefined) {
            room.settings.sipOnStrike = false;
          } else if (nextMode === 'only' && prevMode === 'off' && msg.settings.sipOnStrike === undefined) {
            room.settings.sipOnStrike = true;
          }
          if (prevMode !== nextMode && room.phase === 'LOBBY') {
            room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, nextMode);
          }
        }
        if (msg.settings.sipOnStrike !== undefined) {
          room.settings.sipOnStrike = !!msg.settings.sipOnStrike;
        }
      }
      broadcastState(room);
      break;
    }
    case 'import_deck': {
      if (Array.isArray(msg.rounds) && msg.rounds.length) {
        room.deck = msg.rounds.map(cloneRound);
        room.settings.roundCount = Math.min(room.settings.roundCount, room.deck.length);
        if (room.phase === 'LOBBY') {
          room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
        }
        broadcastState(room);
      }
      break;
    }
    case 'add_custom_round': {
      const q = String(msg.question || '').trim().slice(0, 140);
      const mult = [1, 2, 3].includes(Number(msg.multiplier)) ? Number(msg.multiplier) : 1;
      const rawAnswers = Array.isArray(msg.answers) ? msg.answers : [];
      const cleaned = rawAnswers
        .map(a => [String(a?.[0] || '').trim().slice(0, 50), Math.max(1, Math.min(100, Number(a?.[1]) || 0))])
        .filter(a => a[0] && a[1] > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8);
      if (q && cleaned.length >= 1) {
        const customRound = cloneRound({ question: q, multiplier: mult, isCustom: true, answers: cleaned });
        room.deck.unshift(customRound);
        if (room.phase === 'LOBBY') {
          room.rounds = pickBalancedRounds(room.deck, room.settings.roundCount, room.usedQuestions, room.settings.nsfwMode || room.settings.enableNsfw);
        }
        broadcastState(room);
      }
      break;
    }
    case 'swap_player_team': {
      const p = findPlayer(room, msg.playerId);
      if (p) {
        p.isVip = false;
        p.team = p.team === 0 ? 1 : 0;
        ensureTeamVips(room);
        broadcastState(room);
      }
      break;
    }
    case 'assign_player_team': {
      const p = findPlayer(room, msg.playerId);
      if (p) {
        const nextTeam = msg.team === 0 || msg.team === 1 ? msg.team : null;
        p.isVip = false;
        p.team = nextTeam;
        ensureTeamVips(room);
        sendToPlayer(room, p.id, {
          type: 'toast',
          kind: 'info',
          message: nextTeam === null ? '👁️ Host moved you to Spectator mode.' : `🎉 Host added you to ${room.teamNames[nextTeam]}!`
        });
        if (nextTeam === null) {
          if (room.pendingGuess?.playerId === p.id) room.pendingGuess = null;
          if (room.phase === 'FAST_MONEY_PLAY' && room.fastMoney) {
            const idx = room.fastMoney.currentIndex || 0;
            const p1Id = room.fastMoney.p1Schedule?.[idx] || room.fastMoney.players?.[0];
            const p2Id = room.fastMoney.p2Schedule?.[idx] || room.fastMoney.players?.[1];
            if (p1Id === p.id && !reassignFastMoneySlot(room, 1)) skipFastMoneySlot(room, 1);
            if (p2Id === p.id && !reassignFastMoneySlot(room, 2)) skipFastMoneySlot(room, 2);
            break;
          }
          if (room.phase === 'MAIN_ROUND' && room.activePlayerId === p.id) {
            advanceMainTurn(room);
            break;
          }
          if (room.phase === 'STEAL' && room.activePlayerId === p.id) {
            const stealTeam = room.controlTeam === 0 ? 1 : 0;
            const nextCap = getTeamPlayers(room, stealTeam)[0] || null;
            room.activePlayerId = nextCap ? nextCap.id : null;
          }
        }
        broadcastState(room);
      }
      break;
    }
    case 'pass_host': {
      const target = msg.targetPlayerId ? findPlayer(room, msg.targetPlayerId) : null;
      const transferToken = genId();
      room.hostHandover = {
        token: transferToken,
        targetPlayerId: target ? target.id : null,
        targetName: target ? target.name : 'Next Host',
        createdAt: Date.now()
      };
      if (target && target.connected) {
        sendToPlayer(room, target.id, {
          type: 'host_invite',
          roomCode: room.code,
          pin: room.hostPin,
          transferToken,
          fromHost: room.hostOwner?.name || 'Game Host',
          name: target.name
        });
      }
      broadcastState(room);
      break;
    }
    case 'cancel_pass_host': {
      room.hostHandover = null;
      broadcastState(room);
      break;
    }
    case 'kick_player': {
      const idx = room.players.findIndex(p => p.id === msg.playerId);
      if (idx >= 0) {
        const [removed] = room.players.splice(idx, 1);
        if (!room.kickHistory || typeof room.kickHistory !== 'object') room.kickHistory = {};
        const prev = (removed.token && room.kickHistory[removed.token]) || { count: 0, until: 0 };
        const kickCount = (prev.count || 0) + 1;
        const timeoutSec = kickCount === 1 ? 15 : kickCount === 2 ? 30 : 60;
        const until = Date.now() + timeoutSec * 1000;
        if (removed.token) {
          room.kickHistory[removed.token] = { count: kickCount, until };
        }
        if (room.pendingGuess?.playerId === removed.id) {
          room.pendingGuess = null;
        }
        const socks = room.playerSockets.get(removed.id);
        if (socks) {
          for (const s of socks) {
            if (s.readyState === 1) {
              try {
                s.send(JSON.stringify({
                  type: 'kicked',
                  retryAfterSec: timeoutSec,
                  kickCount,
                  until,
                  message: `You were kicked by the Host. You can rejoin in ${timeoutSec}s.`
                }));
              } catch {}
            }
            try { s.close(4001, 'Kicked'); } catch {}
          }
          room.playerSockets.delete(removed.id);
        }
        ensureTeamVips(room);
        if (room.phase === 'FAST_MONEY_PLAY' && room.fastMoney) {
          const idx = room.fastMoney.currentIndex || 0;
          const p1Id = room.fastMoney.p1Schedule?.[idx] || room.fastMoney.players?.[0];
          const p2Id = room.fastMoney.p2Schedule?.[idx] || room.fastMoney.players?.[1];
          if (p1Id === removed.id && !reassignFastMoneySlot(room, 1)) skipFastMoneySlot(room, 1);
          if (p2Id === removed.id && !reassignFastMoneySlot(room, 2)) skipFastMoneySlot(room, 2);
        } else if (room.phase === 'MAIN_ROUND' && room.activePlayerId === removed.id) {
          advanceMainTurn(room);
        } else if (room.phase === 'STEAL' && room.activePlayerId === removed.id) {
          const stealTeam = room.controlTeam === 0 ? 1 : 0;
          const nextCap = getTeamPlayers(room, stealTeam)[0] || null;
          room.activePlayerId = nextCap ? nextCap.id : null;
          broadcastState(room);
        } else {
          broadcastState(room);
        }
      }
      break;
    }
    case 'override_accept': {
      hostOverrideAccept(room, Number(msg.tileIndex));
      break;
    }
    case 'judge_approve': {
      const pg = room.pendingGuess;
      const r = currentRound(room);
      const idx = Number(msg.tileIndex);
      if (!pg || !r || !r.answers[idx] || r.revealed.includes(idx)) break;
      const p = findPlayer(room, pg.playerId);
      const forced = { status: 'match', index: idx, answer: r.answers[idx][0], points: Number(r.answers[idx][1] || 0) };
      room.pendingGuess = null;
      if (room.phase === 'FACEOFF' && p) resolveFaceoffGuess(room, p, pg.text, forced);
      else if (room.phase === 'MAIN_ROUND' && p) handleMainGuess(room, p, pg.text, false, forced);
      else if (room.phase === 'STEAL') resolveSteal(room, p, pg.text, false, forced);
      break;
    }
    case 'judge_wrong': {
      const pg = room.pendingGuess;
      if (!pg) break;
      const p = findPlayer(room, pg.playerId);
      const forced = { status: 'miss' };
      room.pendingGuess = null;
      if (room.phase === 'FACEOFF' && p) resolveFaceoffGuess(room, p, pg.text, forced);
      else if (room.phase === 'MAIN_ROUND' && p) handleMainGuess(room, p, pg.text, false, forced);
      else if (room.phase === 'STEAL') resolveSteal(room, p, pg.text, false, forced);
      break;
    }
    case 'judge_retry': {
      const pg = room.pendingGuess;
      if (!pg) break;
      room.pendingGuess = null;
      sendToPlayer(room, pg.playerId, {
        type: 'toast',
        kind: 'warn',
        message: 'Host says: Try another answer!'
      });
      broadcastState(room);
      break;
    }
    case 'toggle_tile': {
      const r = currentRound(room);
      const idx = Number(msg.tileIndex);
      if (!r || !r.answers[idx]) break;
      if (r.revealed.includes(idx)) {
        r.revealed = r.revealed.filter(i => i !== idx);
      } else {
        r.revealed.push(idx);
        broadcastFX(room, 'correct', { tileIndex: idx });
      }
      if (room.phase === 'ROUND_END' && r.awardedTo !== null) {
        const newBank = roundBank(room);
        room.scores[r.awardedTo] = Math.max(0, room.scores[r.awardedTo] + (newBank - r.awardedPoints));
        r.awardedPoints = newBank;
      }
      broadcastState(room);
      break;
    }
    case 'add_strike': {
      if (room.phase === 'MAIN_ROUND') {
        room.strikes = Math.min(3, room.strikes + 1);
        broadcastFX(room, 'wrong', { strikes: room.strikes });
        if (room.strikes >= 3) {
          const stealTeam = room.controlTeam === 0 ? 1 : 0;
          if (getTeamPlayers(room, stealTeam).length > 0) {
            enterSteal(room, stealTeam);
            break;
          }
        }
        broadcastState(room);
      } else {
        broadcastFX(room, 'wrong', { strikes: 1 });
      }
      break;
    }
    case 'clear_strikes': {
      room.strikes = 0;
      broadcastState(room);
      break;
    }
    case 'skip_turn': {
      room.pendingGuess = null;
      if (room.phase === 'MAIN_ROUND') {
        stopTimers(room);
        advanceMainTurn(room);
      } else if (room.phase === 'FACEOFF') {
        room.faceoff.pair = assignFaceoffPair(room);
        enterFaceoff(room);
      }
      break;
    }
    case 'adjust_score': {
      const team = msg.team === 1 ? 1 : 0;
      const delta = Number(msg.delta) || 0;
      room.scores[team] = Math.max(0, room.scores[team] + delta);
      broadcastState(room);
      break;
    }
    case 'award_round': {
      const team = msg.team === 1 ? 1 : 0;
      awardRound(room, team);
      break;
    }
    case 'next_round': {
      if (room.phase === 'SHOW_INTRO') {
        stopTimers(room);
        broadcastFX(room, 'music_stop');
        startRound(room, 0);
      } else if (room.phase === 'ROUND_END') {
        advanceAfterRound(room);
      } else if (room.phase === 'FAST_MONEY_PICK') {
        beginFastMoneyPlayer(room, 1);
      } else if (room.phase === 'FAST_MONEY_REVEAL') {
        revealNextFastMoney(room);
      } else {
        startRound(room, Math.min(room.rounds.length - 1, room.roundIndex + 1));
      }
      break;
    }
    case 'reveal_question': {
      const r = currentRound(room);
      if (r) {
        r.hostShownQuestion = true;
        if (!r.questionRevealed) {
          r.questionRevealed = true;
          broadcastState(room);
        }
      }
      break;
    }
    case 'reset_buzzer': {
      if (room.phase === 'FACEOFF' && (room.faceoff.buzzedPlayerId || room.activePlayerId)) {
        stopTimers(room);
        const earlyId = room.faceoff.buzzedPlayerId || room.activePlayerId;
        const earlyPlayer = earlyId ? findPlayer(room, earlyId) : null;
        if (earlyPlayer && room.faceoff.buzzedPlayerId === earlyPlayer.id && !room.faceoff.secondChancePlayerId) {
          earlyPlayer.stats.buzzWins = Math.max(0, (earlyPlayer.stats.buzzWins || 0) - 1);
        }
        const hadPendingFaceoffGuess = !!(room.pendingGuess && room.pendingGuess.phase === 'FACEOFF');
        if (hadPendingFaceoffGuess) {
          room.pendingGuess = null;
          const r = currentRound(room);
          if (r && r.revealed.length === 0 && !r.hostShownQuestion) {
            r.questionRevealed = false;
          }
        }
        room.faceoff.buzzedPlayerId = null;
        room.faceoff.firstResponderId = null;
        room.faceoff.firstAnswerRank = null;
        room.faceoff.secondChancePlayerId = null;
        room.activePlayerId = null;
        if (earlyPlayer) {
          sendToPlayer(room, earlyPlayer.id, {
            type: 'toast',
            kind: 'warn',
            message: '↺ Host reset the buzzer — wait for the question, then buzz in!'
          });
        }
        broadcastState(room);
      }
      break;
    }
    case 'reveal_next_missed': {
      if (room.phase !== 'ROUND_END') break;
      const r = currentRound(room);
      if (r) {
        r.questionRevealed = true;
        const nextIdx = r.answers.findIndex((_, i) => !r.revealed.includes(i));
        if (nextIdx !== -1) {
          r.revealed.push(nextIdx);
          broadcastFX(room, 'correct', { tileIndex: nextIdx });
          broadcastState(room);
        }
      }
      break;
    }
    case 'reveal_all_missed': {
      const r = currentRound(room);
      if (r) {
        r.questionRevealed = true;
        r.revealed = r.answers.map((_, i) => i);
        broadcastFX(room, 'correct');
        broadcastState(room);
      }
      break;
    }
    case 'start_fast_money': {
      if (room.phase === 'FAST_MONEY_PICK') {
        beginFastMoneyPlayer(room, 1);
      }
      break;
    }
    case 'reassign_fast_money': {
      const slot = Number(msg.slot) === 2 ? 2 : 1;
      reassignFastMoneySlot(room, slot);
      break;
    }
    case 'skip_fast_money_slot': {
      const slot = Number(msg.slot) === 2 ? 2 : 1;
      skipFastMoneySlot(room, slot);
      break;
    }
    case 'reveal_fast_money': {
      revealNextFastMoney(room);
      break;
    }
    case 'set_fm_points': {
      const fm = room.fastMoney;
      if (!fm) break;
      const slot = Number(msg.slot) === 2 ? 2 : 1;
      const idx = Number(msg.index);
      const pts = Math.max(0, Math.min(100, Math.round(Number(msg.points) || 0)));
      const list = slot === 1 ? fm.p1Answers : fm.p2Answers;
      if (!Number.isNaN(idx) && list[idx]) {
        list[idx].points = pts;
        if (fm.scoredAwarded) {
          applyFastMoneyFinalScore(room);
        } else {
          recalcFastMoneyTotal(room);
        }
        broadcastState(room);
      }
      break;
    }
    case 'toggle_pause_timer': {
      if (room.timer.running) {
        room.timer.paused = !room.timer.paused;
        broadcastState(room);
      }
      break;
    }
    case 'force_play_or_pass': {
      if (room.phase === 'PLAY_OR_PASS') {
        const chosenTeam = msg.choice === 'pass' ? (room.faceoff.winnerTeam === 0 ? 1 : 0) : room.faceoff.winnerTeam;
        broadcastFX(room, 'music_intro_5s');
        startMainRound(room, chosenTeam);
      }
      break;
    }
    case 'jump_round': {
      const idx = Number(msg.roundIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < room.rounds.length) {
        startRound(room, idx);
      }
      break;
    }
    case 'play_sfx': {
      const allowed = ['buzz', 'correct', 'wrong', 'fm_ding', 'fm_duplicate', 'fm_reveal', 'fm_zero', 'music_intro', 'music_intro_5s', 'music_bed', 'music_win', 'music_stop', 'courage_crisis', 'courage_bald', 'courage_gibberish', 'sfx_stop'];
      if (allowed.includes(msg.sfx)) {
        broadcastFX(room, msg.sfx);
      }
      break;
    }
    case 'tv_banner': {
      const text = String(msg.text || '').trim().slice(0, 90);
      if (text) {
        const icon = String(msg.icon || '📢').trim().slice(0, 6) || '📢';
        const label = String(msg.label || 'HOST ANNOUNCEMENT').trim().slice(0, 32) || 'HOST ANNOUNCEMENT';
        const allowedTones = ['host', 'fire', 'steal', 'buzz', 'hit', 'strike', 'decision'];
        const tone = allowedTones.includes(msg.tone) ? msg.tone : 'host';
        const durationMs = Math.max(2500, Math.min(12000, Number(msg.durationMs) || 5500));
        broadcastFX(room, 'tv_banner', { icon, label, text, tone, durationMs });
      }
      break;
    }
    case 'return_lobby': {
      resetToLobby(room);
      break;
    }
  }
}

// In-memory mtime-checked caches for static files (with gzip) & MP3 sounds for instant serving
const staticCache = new Map();
const soundCache = new Map();

function getCachedStatic(filePath, ext) {
  const stat = fs.statSync(filePath);
  const hit = staticCache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
  const raw = fs.readFileSync(filePath);
  const compressible = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.json' || ext === '.svg';
  const gz = compressible ? zlib.gzipSync(raw, { level: 6 }) : null;
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const entry = { mtimeMs: stat.mtimeMs, raw, gz, etag };
  staticCache.set(filePath, entry);
  return entry;
}

function getCachedSound(soundPath) {
  const stat = fs.statSync(soundPath);
  const hit = soundCache.get(soundPath);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
  const buf = fs.readFileSync(soundPath);
  const entry = { mtimeMs: stat.mtimeMs, buf };
  soundCache.set(soundPath, entry);
  return entry;
}

// HTTP Server
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4'
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) }));
    return;
  }

  if (pathname === '/api/network') {
    const hostHeader = req.headers.host || `localhost:${PORT}`;
    const lanUrls = getLanUrls(PORT);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ port: PORT, lanUrls, requestOrigin: `${url.protocol}//${hostHeader}` }));
    return;
  }

  if (pathname === '/api/qr') {
    const text = url.searchParams.get('text') || `http://${getLanUrls(PORT)[0]}/play`;
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg',
        margin: 1,
        width: 240,
        color: { dark: '#091944', light: '#ffffff' }
      });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(svg);
    } catch (e) {
      res.writeHead(500);
      res.end('QR error');
    }
    return;
  }

  if (pathname === '/api/questions') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(DEFAULT_DECK));
    return;
  }

  if (pathname === '/api/gifs') {
    const q = url.searchParams.get('q') || '';
    fetchGiphyGifs(q, process.env.GIPHY_API_KEY || '', 48)
      .then(data => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=120' });
        res.end(JSON.stringify(data));
      })
      .catch(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ source: 'curated', gifs: [] }));
      });
    return;
  }

  const roomInfoMatch = pathname.match(/^\/api\/room\/([A-Z]{4})$/i);
  if (roomInfoMatch) {
    const r = rooms.get(roomInfoMatch[1].toUpperCase());
    if (!r) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ title: r.title, teamNames: r.teamNames, hasHost: r.hostSockets.size > 0 }));
    return;
  }

  const photoMatch = pathname.match(/^\/api\/photo\/([A-Z]{4})\/([a-z0-9_-]+)$/i);
  if (photoMatch) {
    const r = rooms.get(photoMatch[1].toUpperCase());
    const id = photoMatch[2];
    if (r && (id === 'team_0' || id === 'team_1')) {
      const t = id === 'team_1' ? 1 : 0;
      const buf = r.teamPhotoBuf?.[t];
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': r.teamPhotoMime?.[t] || 'image/jpeg',
        'Cache-Control': 'no-store'
      });
      res.end(buf);
      return;
    }
    const p = r ? findPlayer(r, id) : null;
    if (!p || !p.photoBuf) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': p.photoMime || 'image/jpeg',
      'Cache-Control': 'no-store'
    });
    res.end(p.photoBuf);
    return;
  }

  if (pathname.startsWith('/sounds/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname.slice('/sounds/'.length));
    } catch {
      res.writeHead(400);
      res.end('Bad path');
      return;
    }
    const safeName = path.basename(decoded);
    const soundPath = path.join(SOUNDS_DIR, safeName);
    if (!soundPath.startsWith(SOUNDS_DIR) || !fs.existsSync(soundPath) || fs.statSync(soundPath).isDirectory()) {
      res.writeHead(404);
      res.end('Sound not found');
      return;
    }
    const { buf } = getCachedSound(soundPath);
    const ext = path.extname(soundPath).toLowerCase();
    const mime = MIME[ext] || 'audio/mpeg';
    const range = req.headers.range;
    if (range) {
      const m = range.match(/bytes=(\d*)-(\d*)/);
      const start = m && m[1] ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(buf.length - 1, Number(m[2])) : buf.length - 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${buf.length}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(buf.subarray(start, end + 1));
    } else {
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': buf.length,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(buf);
    }
    return;
  }

  let filePath;
  if (pathname === '/' || pathname === '/tv') {
    filePath = path.join(PUBLIC_DIR, 'tv.html');
  } else if (pathname === '/play' || pathname === '/join') {
    filePath = path.join(PUBLIC_DIR, 'play.html');
  } else if (pathname === '/host') {
    filePath = path.join(PUBLIC_DIR, 'host.html');
  } else if (pathname === '/test') {
    filePath = path.join(PUBLIC_DIR, 'test.html');
  } else {
    const safeRel = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
    filePath = path.join(PUBLIC_DIR, safeRel);
  }

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const cached = getCachedStatic(filePath, ext);
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const useGzip = !!(cached.gz && acceptEnc.includes('gzip'));
  const body = useGzip ? cached.gz : cached.raw;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache'
  };
  if (ext !== '.html') {
    if (req.headers['if-none-match'] === cached.etag) {
      res.writeHead(304, { ETag: cached.etag });
      res.end();
      return;
    }
    headers.ETag = cached.etag;
  }
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(body);
});

// WebSocket Server
const wss = new WebSocketServer({ server });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  let role = null; // 'tv' | 'host' | 'player'
  let roomCode = null;
  let playerId = null;

  ws.on('message', raw => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'ping') return;
    if (roomCode && rooms.has(roomCode)) {
      rooms.get(roomCode).lastActivityAt = Date.now();
    }

    if (msg.type === 'create_room') {
      const existing = msg.roomCode ? rooms.get(String(msg.roomCode).toUpperCase()) : null;
      const room = existing || createRoom(msg.roomCode, msg.hostPin);
      role = 'tv';
      roomCode = room.code;
      room.tvSockets.add(ws);
      ws.send(JSON.stringify({ type: 'room_created', roomCode: room.code, state: sanitizeRoomState(room, 'tv') }));
      return;
    }

    if (msg.type === 'join_host') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const pin = String(msg.pin || '').trim();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', message: `Room "${code}" not found. Open the TV screen first.` }));
        return;
      }
      if (pin !== room.hostPin) {
        ws.send(JSON.stringify({ type: 'error', message: 'Incorrect 4-digit Host PIN. Check the TV Host badge.' }));
        return;
      }
      const reqHostToken = String(msg.hostToken || '').trim();
      const reqTransferToken = String(msg.transferToken || '').trim();
      const hasActiveHost = room.hostSockets.size > 0 && !!room.hostSessionToken;
      const isSameHost = !!(reqHostToken && room.hostSessionToken && reqHostToken === room.hostSessionToken);
      const isValidTransfer = !!(room.hostHandover && (!room.hostHandover.token || reqTransferToken === room.hostHandover.token || !room.hostHandover.targetPlayerId));

      if (hasActiveHost && !isSameHost && !isValidTransfer) {
        ws.send(JSON.stringify({
          type: 'error',
          code: 'host_locked',
          message: `Host control is locked by ${room.hostOwner?.name || 'the current Host'}. Ask them to pass Host to you.`
        }));
        return;
      }

      const hostName = String(msg.name || '').trim().slice(0, 20) || 'Game Host';
      let activeToken = room.hostSessionToken;
      if (!activeToken || isValidTransfer || !hasActiveHost) {
        const oldHosts = [...room.hostSockets];
        activeToken = isSameHost && activeToken ? activeToken : (reqHostToken && !hasActiveHost ? reqHostToken : genId());
        if (isValidTransfer) {
          activeToken = genId();
          room.hostHandover = null;
          for (const oldWs of oldHosts) {
            if (oldWs !== ws && oldWs.readyState === 1) {
              try { oldWs.send(JSON.stringify({ type: 'host_transferred', message: `Host control was passed to ${hostName}.` })); } catch {}
              try { oldWs.close(4002, 'Host Transferred'); } catch {}
            }
            room.hostSockets.delete(oldWs);
          }
        }
        room.hostSessionToken = activeToken;
      }

      role = 'host';
      roomCode = room.code;
      room.hostSockets.add(ws);
      room.hostOwner = { name: hostName, connected: true };
      ws.send(JSON.stringify({ type: 'host_joined', roomCode: room.code, hostToken: activeToken, state: sanitizeRoomState(room, 'host') }));
      broadcastState(room);
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', message: `Room "${code}" not found. Check the code on the TV screen.` }));
        return;
      }

      const token = String(msg.token || '').trim() || genId();
      const kickRec = room.kickHistory && room.kickHistory[token];
      if (kickRec && kickRec.until > Date.now()) {
        const secsLeft = Math.max(1, Math.ceil((kickRec.until - Date.now()) / 1000));
        ws.send(JSON.stringify({
          type: 'error',
          code: 'kick_timeout',
          retryAfterSec: secsLeft,
          until: kickRec.until,
          message: `You were kicked by the Host. Try again in ${secsLeft}s.`
        }));
        return;
      }
      let player = room.players.find(p => p.token === token);
      if (!player && msg.name) {
        const normName = String(msg.name || '').trim().toLowerCase();
        if (normName) {
          const offlineMatch = room.players.find(p => !p.connected && p.name.trim().toLowerCase() === normName);
          if (offlineMatch) {
            const oldKick = room.kickHistory && offlineMatch.token && room.kickHistory[offlineMatch.token];
            if (!oldKick || oldKick.until <= Date.now()) {
              player = offlineMatch;
              player.token = token;
            }
          }
        }
      }

      const parsePhoto = val => {
        if (typeof val !== 'string' || val.length > 160000) return null;
        const m = val.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
        if (!m) return null;
        return { mime: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), buf: Buffer.from(m[2], 'base64') };
      };

      if (!player) {
        const name = String(msg.name || '').trim().slice(0, 18) || `Player ${room.players.length + 1}`;
        const usedAvatars = new Set(room.players.map(p => p.avatar));
        const availAvatars = AVATARS.filter(a => !usedAvatars.has(a));
        const randomPool = availAvatars.length ? availAvatars : AVATARS;
        const avatar = AVATARS.includes(msg.avatar) ? msg.avatar : randomPool[Math.floor(Math.random() * randomPool.length)];
        const parsedPhoto = parsePhoto(msg.photo);
        let team = null;
        if (room.phase === 'LOBBY') {
          const cap = Math.max(1, Math.min(10, Number(room.settings.maxPerTeam) || 5));
          const bCount = getTeamPlayers(room, 0).length;
          const gCount = getTeamPlayers(room, 1).length;
          const reqTeam = msg.team === 0 || msg.team === 1 ? msg.team : null;
          if (reqTeam !== null) {
            const reqCount = reqTeam === 0 ? bCount : gCount;
            const otherTeam = reqTeam === 0 ? 1 : 0;
            const otherCount = otherTeam === 0 ? bCount : gCount;
            if (reqCount >= cap) {
              if (otherCount < cap) {
                ws.send(JSON.stringify({ type: 'error', message: `${room.teamNames[reqTeam]} is full (max ${cap} per team). Choose ${room.teamNames[otherTeam]} or Auto.` }));
                return;
              }
              team = null; // Both teams full -> join as spectator
            } else {
              team = reqTeam;
            }
          } else {
            if (bCount >= cap && gCount >= cap) team = null;
            else if (bCount >= cap) team = 1;
            else if (gCount >= cap) team = 0;
            else team = bCount <= gCount ? 0 : 1;
          }
        }
        player = {
          id: genId(),
          token,
          name,
          avatar,
          photoBuf: parsedPhoto ? parsedPhoto.buf : null,
          photoMime: parsedPhoto ? parsedPhoto.mime : '',
          photoVer: parsedPhoto ? 1 : 0,
          team,
          connected: true,
          isVip: team !== null && getTeamPlayers(room, team).length === 0,
          ready: false,
          stats: { points: 0, correct: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 }
        };
        room.players.push(player);
        ensureTeamVips(room);
      } else {
        if (typeof msg.name === 'string' && msg.name.trim()) {
          player.name = msg.name.trim().slice(0, 18);
        }
        if (AVATARS.includes(msg.avatar)) {
          player.avatar = msg.avatar;
        }
        if (typeof msg.photo === 'string' && msg.photo.trim()) {
          const parsedPhoto = parsePhoto(msg.photo);
          if (parsedPhoto) {
            player.photoBuf = parsedPhoto.buf;
            player.photoMime = parsedPhoto.mime;
            player.photoVer = (player.photoVer || 0) + 1;
          }
        }
        if ((msg.team === 0 || msg.team === 1) && room.phase === 'LOBBY' && msg.team !== player.team) {
          const cap = Math.max(1, Math.min(10, Number(room.settings.maxPerTeam) || 5));
          if (getTeamPlayers(room, msg.team).length < cap) {
            player.team = msg.team;
          }
        }
        player.connected = true;
        clearFaceoffGrace(room, player.id);
      }
      room.lastActivityAt = Date.now();

      role = 'player';
      roomCode = room.code;
      playerId = player.id;
      if (!room.playerSockets.has(player.id)) room.playerSockets.set(player.id, new Set());
      room.playerSockets.get(player.id).add(ws);

      ws.send(
        JSON.stringify({
          type: 'joined',
          roomCode: room.code,
          playerId: player.id,
          token: player.token,
          state: sanitizeRoomState(room, 'player')
        })
      );
      const teamMsgs = (room.teamChats && Array.isArray(room.teamChats[player.team])) ? room.teamChats[player.team] : [];
      ws.send(JSON.stringify({ type: 'team_chat', team: player.team, messages: teamMsgs }));
      broadcastState(room);
      return;
    }

    const room = roomCode ? rooms.get(roomCode) : null;
    if (!room) return;

    if (msg.type === 'host_action') {
      // ONLY the Game Host can start the game
      if (msg.action === 'start_game') {
        if (role === 'host') handleHostAction(room, msg);
        return;
      }
      if (role === 'tv' || role === 'host') {
        handleHostAction(room, msg);
      } else if (role === 'player' && msg.action === 'start_fast_money') {
        handleHostAction(room, msg);
      }
      return;
    }

    if (role !== 'player') return;
    const player = findPlayer(room, playerId);
    if (!player) return;

    if (msg.type === 'leave_room' && room.phase === 'LOBBY') {
      const idx = room.players.findIndex(p => p.id === player.id);
      if (idx >= 0) {
        const [left] = room.players.splice(idx, 1);
        const socks = room.playerSockets.get(left.id);
        if (socks) {
          for (const s of socks) {
            if (s.readyState === 1) {
              try { s.send(JSON.stringify({ type: 'left_room' })); } catch {}
            }
            try { s.close(1000, 'Left room'); } catch {}
          }
          room.playerSockets.delete(left.id);
        }
        ensureTeamVips(room);
        broadcastState(room);
      }
      return;
    }

    if (msg.type === 'toggle_ready' && room.phase === 'LOBBY') {
      player.ready = typeof msg.ready === 'boolean' ? msg.ready : !player.ready;
      broadcastState(room);
      return;
    }

    if (msg.type === 'switch_team' && room.phase === 'LOBBY') {
      const targetTeam = player.team === 0 ? 1 : 0;
      const cap = Math.max(1, Math.min(10, Number(room.settings.maxPerTeam) || 5));
      if (getTeamPlayers(room, targetTeam).length >= cap) {
        ws.send(JSON.stringify({ type: 'error', message: `${room.teamNames[targetTeam]} is full (max ${cap} per team)!` }));
        return;
      }
      player.isVip = false;
      player.team = targetTeam;
      ensureTeamVips(room);
      broadcastState(room);
      return;
    }

    if (msg.type === 'set_team_name' && room.phase === 'LOBBY') {
      if (!player.isVip) return;
      const clean = String(msg.name || '').trim().slice(0, 24);
      if (!clean) return;
      room.teamNames[player.team] = clean.toUpperCase();
      broadcastState(room);
      return;
    }

    if (msg.type === 'set_team_photo' && room.phase === 'LOBBY') {
      if (!player.isVip) return;
      const t = player.team === 1 ? 1 : 0;
      const val = msg.photo;
      const m = typeof val === 'string' && val.length <= 160000
        ? val.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i)
        : null;
      if (!Array.isArray(room.teamPhotoBuf)) room.teamPhotoBuf = [null, null];
      if (!Array.isArray(room.teamPhotoMime)) room.teamPhotoMime = ['', ''];
      if (!Array.isArray(room.teamPhotoVer)) room.teamPhotoVer = [0, 0];
      room.teamPhotoBuf[t] = m ? Buffer.from(m[2], 'base64') : null;
      room.teamPhotoMime[t] = m ? (m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()) : '';
      room.teamPhotoVer[t] = (room.teamPhotoVer[t] || 0) + 1;
      broadcastState(room);
      return;
    }

    if (msg.type === 'pass_vip') {
      if (!player.isVip) return;
      const target = findPlayer(room, msg.targetPlayerId);
      if (!target || target.id === player.id || target.team !== player.team || !target.connected) return;
      player.isVip = false;
      target.isVip = true;
      ensureTeamVips(room);
      if (room.phase === 'STEAL' && room.activePlayerId === player.id && !room.pendingGuess) {
        room.activePlayerId = target.id;
      }
      sendToPlayer(room, target.id, { type: 'toast', kind: 'info', message: `👑 ${player.name} passed Team Captain to you!` });
      sendToPlayer(room, player.id, { type: 'toast', kind: 'info', message: `👑 Passed Team Captain to ${target.name}!` });
      broadcastState(room);
      return;
    }

    if (msg.type === 'pass_steal_captain' && room.phase === 'STEAL') {
      const stealTeam = room.controlTeam === 0 ? 1 : 0;
      if (player.team !== stealTeam || room.activePlayerId !== player.id || room.pendingGuess) return;
      const target = findPlayer(room, msg.targetPlayerId);
      if (!target || target.id === player.id || target.team !== stealTeam || !target.connected) return;
      room.activePlayerId = target.id;
      sendToPlayer(room, target.id, { type: 'toast', kind: 'info', message: `🔥 ${player.name} passed Steal Decider to you — lock in the answer!` });
      sendToPlayer(room, player.id, { type: 'toast', kind: 'info', message: `★ Passed Steal Decider to ${target.name}!` });
      broadcastState(room);
      return;
    }

    if (msg.type === 'update_photo') {
      const val = msg.photo;
      const m = typeof val === 'string' && val.length <= 160000
        ? val.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i)
        : null;
      player.photoBuf = m ? Buffer.from(m[2], 'base64') : null;
      player.photoMime = m ? (m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()) : '';
      player.photoVer = (player.photoVer || 0) + 1;
      broadcastState(room);
      return;
    }

    if (msg.type === 'update_avatar') {
      if (AVATARS.includes(msg.avatar)) {
        player.avatar = msg.avatar;
        player.photoBuf = null;
        player.photoMime = '';
        player.photoVer = (player.photoVer || 0) + 1;
        broadcastState(room);
      }
      return;
    }

    if (msg.type === 'buzz') {
      handleFaceoffBuzz(room, player);
      return;
    }

    if (msg.type === 'play_or_pass' && room.phase === 'PLAY_OR_PASS') {
      const wid = room.faceoff.winnerPlayerId || room.activePlayerId;
      const wPlayer = wid ? findPlayer(room, wid) : null;
      const allowedId = (wPlayer && wPlayer.connected)
        ? wPlayer.id
        : (getTeamPlayers(room, room.faceoff.winnerTeam)[0]?.id || wid);
      if (player.id === allowedId) {
        const chosenTeam = msg.choice === 'pass' ? (room.faceoff.winnerTeam === 0 ? 1 : 0) : room.faceoff.winnerTeam;
        broadcastFX(room, 'music_intro_5s');
        startMainRound(room, chosenTeam);
      }
      return;
    }

    if (msg.type === 'submit_answer') {
      const guess = String(msg.text || '').trim().slice(0, 70);
      if (room.phase === 'FACEOFF') {
        resolveFaceoffGuess(room, player, guess);
      } else if (room.phase === 'MAIN_ROUND') {
        handleMainGuess(room, player, guess, false);
      } else if (room.phase === 'STEAL') {
        const stealTeam = room.controlTeam === 0 ? 1 : 0;
        if (player.team === stealTeam) {
          resolveSteal(room, player, guess, false);
        }
      } else if (room.phase === 'FAST_MONEY_PLAY') {
        submitFastMoneyAnswer(room, player, guess);
      }
      return;
    }

    if (msg.type === 'steal_suggest' && room.phase === 'STEAL') {
      const stealTeam = room.controlTeam === 0 ? 1 : 0;
      if (player.team === stealTeam) {
        const txt = String(msg.text || '').trim().slice(0, 60);
        if (txt) {
          room.stealSuggestions.push({ playerId: player.id, playerName: player.name, text: txt });
          if (room.stealSuggestions.length > 12) room.stealSuggestions.shift();
          broadcastState(room);
        }
      }
      return;
    }

    if (msg.type === 'team_chat' || msg.type === 'steal_chat') {
      if (canTeamUseChat(room, player)) {
        const txt = String(msg.text || '').trim().slice(0, 160);
        const gifUrl = sanitizeGifUrl(msg.gifUrl);
        if (txt || gifUrl) {
          if (!room.teamChats) room.teamChats = { 0: [], 1: [] };
          if (!Array.isArray(room.teamChats[player.team])) room.teamChats[player.team] = [];
          room.teamChats[player.team].push({
            id: genId(),
            playerId: player.id,
            playerName: player.name,
            avatar: player.avatar || '😎',
            photo: player.photoBuf ? `/api/photo/${room.code}/${player.id}?v=${player.photoVer || 1}` : '',
            team: player.team,
            text: txt,
            gifUrl,
            timestamp: Date.now()
          });
          if (room.teamChats[player.team].length > 80) room.teamChats[player.team].shift();
          broadcastToTeam(room, player.team, { type: 'team_chat', team: player.team, messages: room.teamChats[player.team] });
        }
      }
      return;
    }

    if (msg.type === 'set_fm_players' && room.phase === 'FAST_MONEY_PICK' && room.fastMoney) {
      if (player.team === room.fastMoney.team || player.isVip) {
        const p1 = findPlayer(room, msg.p1);
        const p2 = findPlayer(room, msg.p2);
        if (p1 && p1.team === room.fastMoney.team) room.fastMoney.players[0] = p1.id;
        if (p2 && p2.team === room.fastMoney.team) room.fastMoney.players[1] = p2.id;
        broadcastState(room);
      }
      return;
    }

    if (msg.type === 'reaction') {
      const allowed = ['👏', '🔥', '😂', '😱', '💀', '💯', '🍆'];
      const emoji = allowed.includes(msg.emoji) ? msg.emoji : '👏';
      const photo = player.photoBuf ? `/api/photo/${room.code}/${player.id}?v=${player.photoVer || 1}` : '';
      broadcastFX(room, 'reaction', { emoji, name: player.name, avatar: player.avatar, photo, team: player.team });
      return;
    }

    if (msg.type === 'react_gif') {
      if (player.team !== 0 && player.team !== 1) return;
      const boardPhases = ['FACEOFF', 'ROUND_INTRO', 'PLAY_OR_PASS', 'MAIN_ROUND', 'STEAL', 'ROUND_END'];
      if (!boardPhases.includes(room.phase)) {
        ws.send(JSON.stringify({ type: 'toast', kind: 'warn', message: 'TV GIFs can be played during active rounds!' }));
        return;
      }
      let safeGif = '';
      try {
        const u = new URL(String(msg.gifUrl || ''));
        if (u.protocol === 'https:' && /(^|\.)giphy\.com$|(^|\.)giphycdn\.com$/i.test(u.hostname)) safeGif = u.toString();
      } catch { }
      if (!safeGif) return;
      const now = Date.now();
      const elapsed = now - (player.lastWingGifAt || 0);
      if (elapsed < 60000) {
        const leftSec = Math.max(1, Math.ceil((60000 - elapsed) / 1000));
        ws.send(JSON.stringify({ type: 'toast', kind: 'warn', message: `⏳ GIF cooldown! You can play another TV GIF in ${leftSec}s.` }));
        return;
      }
      player.lastWingGifAt = now;
      broadcastFX(room, 'wing_gif', { team: player.team, playerId: player.id, playerName: player.name, gifUrl: safeGif, durationMs: 5000 });
      return;
    }
  });

  ws.on('close', () => {
    const room = roomCode ? rooms.get(roomCode) : null;
    if (!room) return;
    if (role === 'tv') {
      room.tvSockets.delete(ws);
    } else if (role === 'host') {
      room.hostSockets.delete(ws);
      if (room.hostSockets.size === 0) {
        room.hostOwner.connected = false;
        broadcastState(room);
      }
    } else if (role === 'player' && playerId) {
      const set = room.playerSockets.get(playerId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          room.playerSockets.delete(playerId);
          const p = findPlayer(room, playerId);
          if (p) {
            p.connected = false;
            if (room.phase === 'FACEOFF' && Array.isArray(room.faceoff?.pair) && room.faceoff.pair.includes(playerId)) {
              scheduleFaceoffGrace(room, playerId);
            }
            broadcastState(room);
          }
        }
      }
    }
  });
});

// Keep WebSockets alive through Cloudflare / reverse-proxy idle timeouts (every 25s)
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 25000).unref();

// Close inactive lobbies after 10 minutes of inactivity, and clean up empty rooms older than 6 hours
setInterval(() => {
  const now = Date.now();
  const lobbyCutoff = now - 10 * 60 * 1000;
  const emptyCutoff = now - 6 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const lastAct = room.lastActivityAt || room.createdAt || now;
    if (room.phase === 'LOBBY' && lastAct < lobbyCutoff) {
      const expirePayload = JSON.stringify({
        type: 'error',
        code: 'lobby_expired',
        message: 'Lobby closed after 10 minutes of inactivity. Start a new room to play!'
      });
      for (const s of room.tvSockets) { try { s.send(expirePayload); s.close(4003, 'Lobby Inactive'); } catch {} }
      for (const s of room.hostSockets) { try { s.send(expirePayload); s.close(4003, 'Lobby Inactive'); } catch {} }
      for (const set of room.playerSockets.values()) {
        for (const s of set) { try { s.send(expirePayload); s.close(4003, 'Lobby Inactive'); } catch {} }
      }
      stopTimers(room);
      rooms.delete(code);
      continue;
    }
    const hasSockets = room.tvSockets.size > 0 || room.hostSockets.size > 0 || room.playerSockets.size > 0;
    if (!hasSockets && room.createdAt < emptyCutoff) {
      stopTimers(room);
      rooms.delete(code);
    }
  }
}, 30 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => {
  const lanUrls = getLanUrls(PORT);
  console.log('\n====================================================');
  console.log('  FRIENDS AND FEUD — JACKBOX-STYLE EDITION');
  console.log('====================================================');
  console.log(`  TV / Stream Screen : http://localhost:${PORT}`);
  console.log(`  Game Host / Owner  : http://localhost:${PORT}/host`);
  console.log(`  Test Studio        : http://localhost:${PORT}/test`);
  for (const u of lanUrls) {
    console.log(`  Phone Join URL     : ${u}/play`);
    console.log(`  Phone Host URL     : ${u}/host`);
  }
  console.log('====================================================\n');
});

