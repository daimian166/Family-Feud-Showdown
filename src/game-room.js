import { DurableObject } from 'cloudflare:workers';
import matcher from '../lib/matcher.js';
import fastmoney from '../lib/fastmoney.js';
import gifsLib from '../lib/gifs.js';
import defaultDeckJson from '../survey_showdown_party_questions.json';

const { matchAnswer } = matcher;
const { FAST_MONEY_SETS, getRoundHeatTier, isRoundAdult, normalizeNsfwMode, pickFastMoneyPrompts, scoreFastMoneyGuess, isFastMoneyDuplicate } = fastmoney;
const { sanitizeGifUrl } = gifsLib;

const AVATARS = ['😎', '🔥', '🦊', '🐼', '🐸', '🦁', '🦄', '🐙', '👑', '⚡', '🎯', '🍕', '🌮', '🎸', '🚀', '💎'];

const DEFAULT_DECK = {
  title: defaultDeckJson?.title || 'Friends And Feud',
  teamNames:
    Array.isArray(defaultDeckJson?.teamNames) && defaultDeckJson.teamNames.length === 2
      ? defaultDeckJson.teamNames
      : ['TEAM BLUE', 'TEAM GOLD'],
  rounds: Array.isArray(defaultDeckJson?.rounds) ? defaultDeckJson.rounds : []
};

function secureHex(bytes = 6) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

function securePin() {
  const arr = new Uint16Array(1);
  crypto.getRandomValues(arr);
  return String(1000 + (arr[0] % 9000));
}

function randIndex(max) {
  if (max <= 1) return 0;
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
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

function cloneRound(r) {
  return {
    question: String(r.question || 'Survey question').slice(0, 180),
    multiplier: [1, 2, 3].includes(Number(r.multiplier)) ? Number(r.multiplier) : 1,
    isCustom: !!r.isCustom,
    nsfw: !!r.nsfw,
    nsfwTier: r.nsfwTier || null,
    questionRevealed: !!r.questionRevealed,
    answers: (Array.isArray(r.answers) ? r.answers : []).slice(0, 8).map(a => [
      String(Array.isArray(a) ? a[0] : 'Answer').slice(0, 60),
      Math.max(0, Math.min(999, Math.round(Number(Array.isArray(a) ? a[1] : 0) || 0)))
    ]),
    revealed: Array.isArray(r.revealed) ? [...r.revealed] : [],
    awardedTo: r.awardedTo ?? null,
    awardedPoints: Number(r.awardedPoints) || 0
  };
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

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS player_photos (
          player_id TEXT PRIMARY KEY,
          mime TEXT NOT NULL,
          data BLOB NOT NULL
        );
      `);
      this.loadRoomFromStorage();
    });
  }

  loadRoomFromStorage() {
    const rows = this.ctx.storage.sql.exec('SELECT value FROM room_kv WHERE key = ?', 'state').toArray();
    if (rows.length) {
      try {
        this.room = JSON.parse(rows[0].value);
        if (this.room && /^SURVEY SHOWDOWN/i.test(this.room.title || '')) {
          this.room.title = 'Friends And Feud';
        }
        if (this.room && Array.isArray(this.room.deck) && this.room.deck.filter(r => r.nsfwTier === 'unhinged').length < 60) {
          const customs = this.room.deck.filter(r => r.isCustom).map(cloneRound);
          this.room.deck = [...customs, ...DEFAULT_DECK.rounds.map(cloneRound)];
          if (this.room.settings) {
            if (this.room.settings.enableNsfw === undefined) this.room.settings.enableNsfw = false;
            if (!this.room.settings.nsfwMode) this.room.settings.nsfwMode = this.room.settings.enableNsfw ? 'mix' : 'off';
            if (this.room.settings.sipOnStrike === undefined) this.room.settings.sipOnStrike = false;
          }
          if (this.room.phase === 'LOBBY') {
            this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings?.roundCount || 8, this.room.usedQuestions, this.room.settings?.nsfwMode || 'off');
          }
        }
      } catch {
        this.room = null;
      }
    }
  }

  saveRoom() {
    if (!this.room) return;
    this.room.updatedAt = Date.now();
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO room_kv (key, value) VALUES (?, ?)',
      'state',
      JSON.stringify(this.room)
    );
  }

  initRoom(code, requestedPin) {
    if (this.room) return this.room;
    const cleanPin = String(requestedPin || '').replace(/[^0-9]/g, '').slice(0, 4);
    const hostPin = cleanPin.length === 4 ? cleanPin : securePin();
    this.room = {
      code,
      hostPin,
      hostOwner: { name: '', connected: false },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastActivityAt: Date.now(),
      faceoffGrace: {},
      title: DEFAULT_DECK.title,
      teamNames: [...DEFAULT_DECK.teamNames],
      teamHasPhoto: [false, false],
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
      alarmKind: null,
      fastMoney: null,
      fastMoneySetCursor: 0
    };
    this.saveRoom();
    return this.room;
  }

  getSocketsByRole(targetRole) {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      if (att.role === targetRole) out.push(ws);
    }
    return out;
  }

  hasConnectedHost() {
    return this.getSocketsByRole('host').length > 0;
  }

  currentRound() {
    return this.room?.rounds?.[this.room.roundIndex] || null;
  }

  roundBank() {
    const r = this.currentRound();
    if (!r) return 0;
    return r.answers.reduce((sum, a, i) => sum + (r.revealed.includes(i) ? Number(a[1] || 0) : 0), 0) * r.multiplier;
  }

  findPlayer(id) {
    return this.room?.players.find(p => p.id === id) || null;
  }

  getTeamPlayers(team) {
    const all = this.room.players.filter(p => p.team === team);
    const active = all.filter(p => p.connected);
    return active.length ? active : all;
  }

  ensureTeamVips() {
    for (const team of [0, 1]) {
      const members = this.room.players.filter(p => p.team === team);
      if (!members.length) continue;
      const vips = members.filter(p => p.isVip);
      if (vips.length === 0) {
        members[0].isVip = true;
      } else if (vips.length > 1) {
        vips.slice(1).forEach(p => { p.isVip = false; });
      }
    }
  }

  buildPublicRound(round, includeHidden) {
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

  sanitizeState(audienceRole) {
    const room = this.room;
    const r = this.currentRound();
    const isHost = audienceRole === 'host';
    const isTvOrHost = audienceRole === 'tv' || isHost;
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
      teamPhotos: [0, 1].map(t => (room.teamHasPhoto?.[t] ? `/api/photo/${room.code}/team_${t}?v=${room.teamPhotoVer?.[t] || 1}` : '')),
      logoData: room.logoData,
      settings: room.settings,
      phase: room.phase,
      roundIndex: room.roundIndex,
      totalRounds: room.rounds.length,
      deckSize: room.deck.length,
      roundList: isHost ? room.rounds.map((rd, idx) => ({ index: idx, question: rd.question, multiplier: rd.multiplier })) : undefined,
      scores: room.scores,
      bank: this.roundBank(),
      strikes: room.strikes,
      controlTeam: room.controlTeam,
      activePlayerId: room.activePlayerId,
      turnCursors: [...(room.turnCursor || [0, 0])],
      faceoffCursors: [...(room.faceoffCursor || [0, 0])],
      onDeckPlayerId: (() => {
        if (room.phase === 'MAIN_ROUND' && (room.controlTeam === 0 || room.controlTeam === 1)) {
          const tp = this.getTeamPlayers(room.controlTeam);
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
        ? isHost
          ? room.pendingGuess
          : {
              playerId: room.pendingGuess.playerId,
              playerName: room.pendingGuess.playerName,
              playerTeam: room.pendingGuess.playerTeam,
              phase: room.pendingGuess.phase,
              text: room.pendingGuess.text,
              timestamp: room.pendingGuess.timestamp
            }
        : null,
      stealSuggestions: room.stealSuggestions,
      timer: room.timer,
      round: this.buildPublicRound(r, isHost),
      fastMoney: fm,
      players: room.players.map(p => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        photo: p.hasPhoto ? `/api/photo/${room.code}/${p.id}?v=${p.photoVer || 1}` : '',
        team: p.team,
        connected: p.connected,
        isVip: p.isVip,
        ready: !!p.ready,
        stats: p.stats
      }))
    };
  }

  sendJson(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }

  sendToPlayer(playerId, obj) {
    const raw = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      if (att.role === 'player' && att.playerId === playerId) {
        try { ws.send(raw); } catch {}
      }
    }
  }

  broadcastState() {
    this.saveRoom();
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const cache = {};
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() || {};
      const role = att.role;
      if (!role) continue;
      if (!cache[role]) {
        cache[role] = JSON.stringify({ type: 'state', state: this.sanitizeState(role) });
      }
      try { ws.send(cache[role]); } catch {}
    }
  }

  broadcastToTeam(team, payloadObj) {
    const raw = JSON.stringify(payloadObj);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      if (att.role !== 'player' || !att.playerId) continue;
      const player = this.findPlayer(att.playerId);
      if (!player || player.team !== team) continue;
      try { ws.send(raw); } catch {}
    }
  }

  isFastMoneyPlayingPlayer(playerId) {
    const f = this.room?.fastMoney;
    if (!f || !playerId) return false;
    if (this.room.phase === 'FAST_MONEY_PICK') {
      return Array.isArray(f.players) && f.players.includes(playerId);
    }
    if (this.room.phase === 'FAST_MONEY_PLAY') {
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

  canTeamUseChat(player) {
    const r = this.room;
    const team = player?.team;
    if (!r || (team !== 0 && team !== 1)) return false;
    if (r.phase === 'LOBBY') return true;
    if (r.phase === 'MAIN_ROUND') return r.controlTeam !== null && team !== r.controlTeam;
    if (r.phase === 'STEAL') return true;
    if (r.phase === 'PLAY_OR_PASS') return r.faceoff && r.faceoff.winnerTeam !== null && team !== r.faceoff.winnerTeam;
    if (r.phase === 'FAST_MONEY_PICK' || r.phase === 'FAST_MONEY_PLAY') {
      if (!r.fastMoney) return false;
      return !this.isFastMoneyPlayingPlayer(player.id);
    }
    return false;
  }

  broadcastFX(kind, payload = {}) {
    const raw = JSON.stringify({ type: 'fx', kind, payload });
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      if (att.role === 'tv' || att.role === 'host') {
        try { ws.send(raw); } catch {}
      }
    }
  }

  async scheduleAlarm(delayMs, kind) {
    this.room.alarmKind = kind;
    this.saveRoom();
    await this.ctx.storage.setAlarm(Date.now() + delayMs);
  }

  async clearTimers() {
    this.room.timer = { secondsLeft: 0, totalSeconds: 0, running: false, paused: false };
    this.room.alarmKind = null;
    this.room.faceoffGrace = {};
    await this.ctx.storage.deleteAlarm();
  }

  replaceOfflineFaceoffPlayer(offlinePlayerId) {
    if (!this.room || this.room.phase !== 'FACEOFF' || !Array.isArray(this.room.faceoff?.pair)) return false;
    const p = this.findPlayer(offlinePlayerId);
    if (p && p.connected) return false;
    const pairIdx = this.room.faceoff.pair.indexOf(offlinePlayerId);
    if (pairIdx === -1) return false;
    const team = p ? p.team : pairIdx;
    if (team !== 0 && team !== 1) return false;
    const candidates = this.getTeamPlayers(team).filter(x => x.connected && x.id !== offlinePlayerId);
    if (!candidates.length) return false;
    const cursor = this.room.faceoffCursor?.[team] || 0;
    const nextPl = candidates[cursor % candidates.length];
    if (this.room.faceoffCursor) this.room.faceoffCursor[team] = cursor + 1;
    this.room.faceoff.pair[pairIdx] = nextPl.id;
    if (this.room.faceoff.secondChancePlayerId === offlinePlayerId) {
      this.room.faceoff.secondChancePlayerId = nextPl.id;
    }
    if (this.room.faceoff.buzzedPlayerId === offlinePlayerId) {
      this.room.faceoff.buzzedPlayerId = null;
      if (this.room.pendingGuess?.playerId === offlinePlayerId) this.room.pendingGuess = null;
    }
    this.sendToPlayer(nextPl.id, { type: 'toast', kind: 'info', message: '⚡ Teammate disconnected — you are up at the buzzer!' });
    return true;
  }

  async processFaceoffGraceTimers() {
    if (!this.room || this.room.phase !== 'FACEOFF' || !this.room.faceoffGrace) return;
    const now = Date.now();
    let changed = false;
    let nextExpiry = null;
    for (const [pid, rec] of Object.entries(this.room.faceoffGrace)) {
      if (!rec || now >= rec.expiresAt) {
        delete this.room.faceoffGrace[pid];
        if (this.replaceOfflineFaceoffPlayer(pid)) changed = true;
      } else if (nextExpiry === null || rec.expiresAt < nextExpiry) {
        nextExpiry = rec.expiresAt;
      }
    }
    if (changed) this.broadcastState();
    if (nextExpiry !== null && !this.room.alarmKind) {
      await this.scheduleAlarm(Math.max(500, nextExpiry - Date.now()), 'faceoff_grace');
    }
  }

  async scheduleLobbyInactivityAlarm() {
    if (!this.room || this.room.phase !== 'LOBBY' || this.room.alarmKind && this.room.alarmKind !== 'lobby_inactivity') return;
    const lastAct = this.room.lastActivityAt || this.room.createdAt || Date.now();
    const remaining = Math.max(1000, lastAct + 10 * 60 * 1000 - Date.now());
    await this.scheduleAlarm(remaining, 'lobby_inactivity');
  }

  async alarm() {
    if (!this.room) this.loadRoomFromStorage();
    if (!this.room) return;

    const kind = this.room.alarmKind;
    if (kind === 'lobby_inactivity') {
      this.room.alarmKind = null;
      if (this.room.phase !== 'LOBBY') return;
      const lastAct = this.room.lastActivityAt || this.room.createdAt || Date.now();
      const elapsed = Date.now() - lastAct;
      if (elapsed >= 10 * 60 * 1000 - 1500) {
        const expireMsg = {
          type: 'error',
          code: 'lobby_expired',
          message: 'Lobby closed after 10 minutes of inactivity. Start a new room to play!'
        };
        for (const s of this.ctx.getWebSockets()) {
          this.sendJson(s, expireMsg);
          try { s.close(4003, 'Lobby Inactive'); } catch {}
        }
        try {
          this.ctx.storage.sql.exec('DELETE FROM player_photos');
          this.ctx.storage.sql.exec('DELETE FROM room_state');
        } catch {}
        this.room = null;
        return;
      }
      await this.scheduleLobbyInactivityAlarm();
      return;
    }

    if (kind === 'faceoff_grace') {
      this.room.alarmKind = null;
      await this.processFaceoffGraceTimers();
      return;
    }
    if (kind === 'show_intro') {
      if (this.room.phase !== 'SHOW_INTRO' || !this.room.timer.running) return;
      if (this.room.timer.paused) {
        await this.scheduleAlarm(1000, 'show_intro');
        return;
      }
      this.room.timer.secondsLeft = Math.max(0, this.room.timer.secondsLeft - 1);
      if (this.room.timer.secondsLeft <= 0) {
        this.room.timer.running = false;
        this.room.alarmKind = null;
        this.broadcastFX('music_stop');
        await this.startRound(0);
      } else {
        this.broadcastState();
        await this.scheduleAlarm(1000, 'show_intro');
      }
      return;
    }

    if (kind === 'round_intro') {
      if (this.room.phase === 'ROUND_INTRO') {
        this.room.alarmKind = null;
        await this.enterFaceoff();
      }
      return;
    }

    if (kind === 'idle_gc') {
      if (this.ctx.getWebSockets().length === 0) {
        this.ctx.storage.sql.exec('DELETE FROM room_kv; DELETE FROM player_photos;');
        this.room = null;
      }
    }
  }

  assignFaceoffPair() {
    const blue = this.getTeamPlayers(0);
    const gold = this.getTeamPlayers(1);
    const bPlayer = blue.length ? blue[this.room.faceoffCursor[0] % blue.length] : null;
    const gPlayer = gold.length ? gold[this.room.faceoffCursor[1] % gold.length] : null;
    if (blue.length) this.room.faceoffCursor[0]++;
    if (gold.length) this.room.faceoffCursor[1]++;
    return [bPlayer ? bPlayer.id : null, gPlayer ? gPlayer.id : null];
  }

  async startShowIntro() {
    await this.clearTimers();
    this.room.phase = 'SHOW_INTRO';
    this.room.roundIndex = 0;
    this.room.strikes = 0;
    this.room.controlTeam = null;
    this.room.activePlayerId = null;
    this.room.lastGuess = null;
    this.room.pendingGuess = null;
    this.room.lastUndoSnapshot = null;
    this.room.timer = { secondsLeft: 28, totalSeconds: 28, running: true, paused: false };
    this.broadcastFX('music_intro');
    this.broadcastState();
    await this.scheduleAlarm(1000, 'show_intro');
  }

  async startRound(index) {
    await this.clearTimers();
    this.room.roundIndex = Math.max(0, Math.min(this.room.rounds.length - 1, index));
    const r = this.currentRound();
    r.revealed = [];
    r.questionRevealed = false;
    r.awardedTo = null;
    r.awardedPoints = 0;
    this.room.strikes = 0;
    this.room.controlTeam = null;
    this.room.activePlayerId = null;
    this.room.lastGuess = null;
    this.room.pendingGuess = null;
    this.room.lastUndoSnapshot = null;
    this.room.stealSuggestions = [];
    const pair = this.assignFaceoffPair();
    this.room.faceoff = {
      pair,
      buzzedPlayerId: null,
      firstResponderId: null,
      firstAnswerRank: null,
      secondChancePlayerId: null,
      winnerTeam: null,
      winnerPlayerId: null,
      cpuPending: false
    };
    this.room.phase = 'ROUND_INTRO';
    this.broadcastState();
    await this.scheduleAlarm(2400, 'round_intro');
  }

  async enterFaceoff() {
    await this.clearTimers();
    this.room.phase = 'FACEOFF';
    this.room.faceoff.buzzedPlayerId = null;
    this.room.faceoff.firstResponderId = null;
    this.room.faceoff.firstAnswerRank = null;
    this.room.faceoff.secondChancePlayerId = null;
    this.room.activePlayerId = null;

    const [bId, gId] = this.room.faceoff.pair;
    if (!bId && !gId) {
      this.room.phase = 'LOBBY';
      this.broadcastState();
      return;
    }
    this.broadcastState();
  }

  handleFaceoffBuzz(player) {
    if (this.room.phase !== 'FACEOFF') return;
    if (this.room.faceoff.buzzedPlayerId || this.room.faceoff.secondChancePlayerId) return;
    if (!this.room.faceoff.pair.includes(player.id)) return;

    this.room.faceoff.buzzedPlayerId = player.id;
    this.room.activePlayerId = player.id;
    player.stats.buzzWins++;
    this.broadcastFX('buzz', { playerId: player.id, name: player.name, team: player.team });
    this.broadcastState();
  }

  queueGuessForHost(player, guessText) {
    const r = this.currentRound();
    const res = matchAnswer(guessText, r.answers, r.revealed);
    this.room.pendingGuess = {
      playerId: player.id,
      playerName: player.name,
      playerTeam: player.team,
      phase: this.room.phase,
      text: guessText,
      suggestedIndex: res.status === 'match' ? res.index : null,
      suggestedAnswer: res.status === 'match' ? res.answer : null,
      duplicateAnswer: res.status === 'duplicate' ? res.answer : null,
      timestamp: Date.now()
    };
    this.broadcastState();
  }

  async resolveFaceoffGuess(player, guessText, forcedResult = null) {
    if (this.room.phase !== 'FACEOFF' || this.room.activePlayerId !== player.id) return;
    if (!forcedResult && this.room.pendingGuess) return;
    const r = this.currentRound();
    if (r) r.questionRevealed = true;
    if (!forcedResult && this.hasConnectedHost()) {
      this.queueGuessForHost(player, guessText);
      return;
    }
    await this.clearTimers();
    this.room.pendingGuess = null;
    const res = forcedResult || matchAnswer(guessText, r.answers, r.revealed);

    if (res.status === 'match') {
      r.revealed.push(res.index);
      const pts = res.points * r.multiplier;
      player.stats.correct++;
      player.stats.points += pts;
      player.stats.streak = (player.stats.streak || 0) + 1;
      player.stats.bestStreak = Math.max(player.stats.bestStreak || 0, player.stats.streak);
      this.room.lastGuess = {
        playerId: player.id,
        playerName: player.name,
        text: guessText,
        outcome: 'match',
        points: pts,
        tileIndex: res.index,
        timestamp: Date.now()
      };
      this.broadcastFX('correct', { tileIndex: res.index });
      await this.winFaceoff(player.team, player.id);
      return;
    }

    this.room.lastGuess = {
      playerId: player.id,
      playerName: player.name,
      text: guessText || '(Time expired)',
      outcome: 'miss',
      points: 0,
      tileIndex: null,
      timestamp: Date.now()
    };
    if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
    this.broadcastFX('wrong', { strikes: 1 });

    const otherId = this.room.faceoff.pair.find(id => id && id !== player.id) || null;
    if (!this.room.faceoff.firstResponderId) {
      if (otherId) {
        this.room.faceoff.firstResponderId = player.id;
        this.room.faceoff.firstAnswerRank = null;
        this.room.faceoff.secondChancePlayerId = otherId;
        this.room.activePlayerId = otherId;
        this.broadcastState();
        return;
      }
      this.room.faceoff.buzzedPlayerId = null;
      this.room.activePlayerId = null;
      this.broadcastState();
      return;
    }

    if (this.room.faceoff.firstAnswerRank !== null) {
      const firstPlayer = this.findPlayer(this.room.faceoff.firstResponderId);
      await this.winFaceoff(firstPlayer.team, firstPlayer.id);
    } else {
      this.room.faceoff.pair = this.assignFaceoffPair();
      await this.enterFaceoff();
    }
  }

  async winFaceoff(team, playerId) {
    await this.clearTimers();
    const r = this.currentRound();
    if (r) r.questionRevealed = true;
    this.room.faceoff.winnerTeam = team;
    this.room.faceoff.winnerPlayerId = playerId;
    this.room.activePlayerId = playerId;
    const otherTeamPlayers = this.getTeamPlayers(team === 0 ? 1 : 0);
    if (otherTeamPlayers.length === 0) {
      await this.startMainRound(team);
      return;
    }
    this.room.phase = 'PLAY_OR_PASS';
    this.broadcastState();
  }

  async startMainRound(team) {
    await this.clearTimers();
    const r = this.currentRound();
    if (r) r.questionRevealed = true;
    this.room.controlTeam = team;
    this.room.phase = 'MAIN_ROUND';
    this.advanceMainTurn(true);
  }

  advanceMainTurn(resetToNextAfterFaceoff = false) {
    const teamPlayers = this.getTeamPlayers(this.room.controlTeam);
    if (!teamPlayers.length) {
      const other = this.room.controlTeam === 0 ? 1 : 0;
      if (this.getTeamPlayers(other).length) {
        this.room.controlTeam = other;
      } else {
        this.room.phase = 'LOBBY';
        this.broadcastState();
        return;
      }
    }
    const activeTeamPlayers = this.getTeamPlayers(this.room.controlTeam);
    if (resetToNextAfterFaceoff && this.room.faceoff.winnerPlayerId && this.room.controlTeam === this.room.faceoff.winnerTeam) {
      const idx = activeTeamPlayers.findIndex(p => p.id === this.room.faceoff.winnerPlayerId);
      if (idx >= 0) {
        this.room.turnCursor[this.room.controlTeam] = (idx + 1) % activeTeamPlayers.length;
      }
    }
    const cursor = this.room.turnCursor[this.room.controlTeam] % activeTeamPlayers.length;
    const nextPlayer = activeTeamPlayers[cursor];
    this.room.turnCursor[this.room.controlTeam] = (cursor + 1) % activeTeamPlayers.length;
    this.room.activePlayerId = nextPlayer.id;
    this.broadcastState();
  }

  async handleMainGuess(player, guessText, fromTimeout = false, forcedResult = null) {
    if (this.room.phase !== 'MAIN_ROUND' || this.room.activePlayerId !== player.id) return;
    if (!forcedResult && this.room.pendingGuess) return;
    if (!forcedResult && !fromTimeout && this.hasConnectedHost()) {
      this.queueGuessForHost(player, guessText);
      return;
    }
    const r = this.currentRound();
    const res = forcedResult || (fromTimeout ? { status: 'miss' } : matchAnswer(guessText, r.answers, r.revealed));

    if (!forcedResult && res.status === 'duplicate' && !fromTimeout) {
      this.sendToPlayer(player.id, {
        type: 'toast',
        kind: 'warn',
        message: `"${res.answer}" is already on the board! Try another answer.`
      });
      return;
    }

    await this.clearTimers();
    this.room.pendingGuess = null;

    if (res.status === 'match') {
      r.revealed.push(res.index);
      const pts = res.points * r.multiplier;
      player.stats.correct++;
      player.stats.points += pts;
      player.stats.streak = (player.stats.streak || 0) + 1;
      player.stats.bestStreak = Math.max(player.stats.bestStreak || 0, player.stats.streak);
      this.room.lastGuess = {
        playerId: player.id,
        playerName: player.name,
        text: guessText,
        outcome: 'match',
        points: pts,
        tileIndex: res.index,
        timestamp: Date.now()
      };
      this.broadcastFX('correct', { tileIndex: res.index });
      if (r.revealed.length >= r.answers.length) {
        await this.awardRound(this.room.controlTeam);
      } else {
        this.advanceMainTurn();
      }
      return;
    }

    this.room.strikes = Math.min(3, this.room.strikes + 1);
    this.room.lastGuess = {
      playerId: player.id,
      playerName: player.name,
      text: fromTimeout ? '(Time expired)' : guessText,
      outcome: 'miss',
      points: 0,
      tileIndex: null,
      timestamp: Date.now()
    };
    if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
    this.broadcastFX('wrong', { strikes: this.room.strikes });

    if (this.room.strikes >= 3) {
      await this.enterStealPhase();
    } else {
      this.advanceMainTurn();
    }
  }

  async enterStealPhase() {
    await this.clearTimers();
    const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
    const stealPlayers = this.getTeamPlayers(stealTeam);
    if (!stealPlayers.length) {
      await this.awardRound(this.room.controlTeam);
      return;
    }
    this.room.phase = 'STEAL';
    this.room.pendingGuess = null;
    this.room.stealSuggestions = [];
    const captain = stealPlayers.find(p => p.isVip) || stealPlayers[0];
    this.room.activePlayerId = captain.id;
    this.broadcastState();
  }

  async resolveSteal(player, guessText, fromTimeout = false, forcedResult = null) {
    if (this.room.phase !== 'STEAL') return;
    if (!forcedResult && this.room.pendingGuess) return;
    if (!forcedResult && !fromTimeout && this.hasConnectedHost() && player) {
      this.queueGuessForHost(player, guessText);
      return;
    }
    await this.clearTimers();
    this.room.pendingGuess = null;

    const r = this.currentRound();
    const res = forcedResult || (!guessText ? { status: 'miss' } : matchAnswer(guessText, r.answers, r.revealed));
    const stealTeam = this.room.controlTeam === 0 ? 1 : 0;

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
      this.room.lastGuess = {
        playerId: player ? player.id : null,
        playerName: player ? player.name : this.room.teamNames[stealTeam],
        text: guessText,
        outcome: 'steal_win',
        points: pts,
        tileIndex: res.index,
        timestamp: Date.now()
      };
      this.broadcastFX('correct', { tileIndex: res.index });
      await this.awardRound(stealTeam);
    } else {
      this.room.lastGuess = {
        playerId: player ? player.id : null,
        playerName: player ? player.name : this.room.teamNames[stealTeam],
        text: fromTimeout && !guessText ? '(Time expired)' : guessText,
        outcome: 'steal_fail',
        points: 0,
        tileIndex: null,
        timestamp: Date.now()
      };
      if (player?.stats) { player.stats.streak = 0; player.stats.misses = (player.stats.misses || 0) + 1; }
      this.broadcastFX('wrong', { strikes: 1 });
      await this.awardRound(this.room.controlTeam);
    }
  }

  async awardRound(winnerTeam) {
    await this.clearTimers();
    const r = this.currentRound();
    if (r) r.questionRevealed = true;
    const pts = this.roundBank();
    if (r.awardedTo !== null) {
      this.room.scores[r.awardedTo] = Math.max(0, this.room.scores[r.awardedTo] - r.awardedPoints);
    }
    this.room.scores[winnerTeam] += pts;
    r.awardedTo = winnerTeam;
    r.awardedPoints = pts;
    this.room.phase = 'ROUND_END';
    this.room.activePlayerId = null;
    this.broadcastFX('win');
    this.broadcastState();
  }

  async advanceAfterRound() {
    await this.clearTimers();
    if (this.room.roundIndex + 1 < this.room.rounds.length) {
      await this.startRound(this.room.roundIndex + 1);
      return;
    }
    if (this.room.settings.enableFastMoney) {
      const isTie = this.room.scores[0] === this.room.scores[1];
      if (isTie && this.getTeamPlayers(0).length >= 1 && this.getTeamPlayers(1).length >= 1) {
        this.startFastMoneyPick(null, 'tiebreaker');
        return;
      }
      const losingTeam = this.room.scores[0] < this.room.scores[1] ? 0 : 1;
      const winningTeam = losingTeam === 0 ? 1 : 0;
      const bonusPts = 150;
      // Only play Comeback Fast Money if winning the +150 pt bonus would actually beat the leading team
      if (this.room.scores[losingTeam] + bonusPts > this.room.scores[winningTeam] && this.getTeamPlayers(losingTeam).length >= 1) {
        this.startFastMoneyPick(losingTeam, 'comeback');
        return;
      }
    }
    this.room.phase = 'GAME_OVER';
    this.broadcastFX('win');
    this.broadcastState();
  }

  recordUsedQuestions(list) {
    if (!Array.isArray(this.room.usedQuestions)) this.room.usedQuestions = [];
    const seen = new Set(this.room.usedQuestions);
    for (const q of list) {
      const clean = String(q || '').trim().toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        this.room.usedQuestions.push(clean);
      }
    }
    if (this.room.usedQuestions.length >= this.room.deck.length - 12) {
      this.room.usedQuestions = this.room.usedQuestions.slice(-20);
    }
  }

  startFastMoneyPick(team, mode = 'comeback') {
    const set = pickFastMoneyPrompts(this.room.deck, this.room.rounds, 5, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
    this.recordUsedQuestions(set.map(p => p.prompt));
    this.room.fastMoneySetCursor++;
    let p1 = null;
    let p2 = null;
    let p1Schedule = [];
    let p2Schedule = [];
    if (mode === 'tiebreaker') {
      const t0 = shuffleArray(this.getTeamPlayers(0));
      const t1 = shuffleArray(this.getTeamPlayers(1));
      p1 = t0[0]?.id || null;
      p2 = t1[0]?.id || null;
      p1Schedule = set.map((_, i) => t0[i % t0.length]?.id || null);
      p2Schedule = set.map((_, i) => t1[i % t1.length]?.id || null);
    } else {
      const teamPlayers = shuffleArray(this.getTeamPlayers(team));
      p1 = teamPlayers[0]?.id || null;
      p2 = teamPlayers[1]?.id || teamPlayers[0]?.id || null;
      p1Schedule = set.map(() => p1);
      p2Schedule = set.map(() => p2);
    }
    this.room.fastMoney = {
      mode,
      bonusPoints: 150,
      goalPoints: 200,
      wonBonus: false,
      team: mode === 'tiebreaker' ? null : team,
      players: [p1, p2],
      p1Schedule,
      p2Schedule,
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
    this.room.phase = 'FAST_MONEY_PICK';
    this.broadcastState();
  }

  async beginFastMoneyPlayer() {
    await this.clearTimers();
    const fm = this.room.fastMoney;
    if (!fm) return;
    fm.currentIndex = 0;
    fm.duplicateWarning = null;
    fm.p1DuplicateWarning = null;
    fm.p2DuplicateWarning = null;
    this.room.phase = 'FAST_MONEY_PLAY';
    this.room.activePlayerId = null;
    this.broadcastState();
  }

  async submitFastMoneyAnswer(player, text) {
    const fm = this.room.fastMoney;
    if (!fm || this.room.phase !== 'FAST_MONEY_PLAY') return;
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

    const guess = String(text || '').trim().slice(0, 50);
    // Duplicate blocking applies in Comeback mode (same team combining for 200); Tie-Breaker teams answer independently!
    if (fm.mode !== 'tiebreaker') {
      const otherAns = slot === 1 ? fm.p2Answers[idx] : fm.p1Answers[idx];
      if (otherAns && guess && isFastMoneyDuplicate(otherAns.guess, guess, promptObj)) {
        const warn = 'Duplicate answer! Say something else!';
        if (slot === 1) fm.p1DuplicateWarning = warn;
        else fm.p2DuplicateWarning = warn;
        fm.duplicateWarning = warn;
        this.broadcastFX('fm_duplicate');
        this.broadcastState();
        return;
      }
    }

    if (slot === 1) fm.p1DuplicateWarning = null;
    else fm.p2DuplicateWarning = null;
    fm.duplicateWarning = null;

    const scored = scoreFastMoneyGuess(guess, promptObj);
    const entry = { guess: guess || '—', matched: scored.matched, points: scored.points };
    if (slot === 1) fm.p1Answers[idx] = entry;
    else fm.p2Answers[idx] = entry;
    if (player && scored.points > 0) {
      player.stats.fmPoints = (player.stats.fmPoints || 0) + scored.points;
    }

    if (fm.p1Answers[idx] && fm.p2Answers[idx]) {
      fm.p1DuplicateWarning = null;
      fm.p2DuplicateWarning = null;
      fm.duplicateWarning = null;
      fm.currentIndex = idx + 1;
      if (fm.currentIndex >= fm.prompts.length) {
        await this.finishFastMoneyPlay();
        return;
      }
    }
    this.broadcastState();
  }

  reassignFastMoneySlot(slot) {
    const fm = this.room.fastMoney;
    if (!fm || (this.room.phase !== 'FAST_MONEY_PLAY' && this.room.phase !== 'FAST_MONEY_PICK')) return false;
    const idx = fm.currentIndex || 0;
    const sched = slot === 1 ? fm.p1Schedule : fm.p2Schedule;
    const currentId = (Array.isArray(sched) ? sched[idx] : fm.players?.[slot - 1]) || null;
    const targetTeam = fm.mode === 'tiebreaker' ? (slot === 1 ? 0 : 1) : fm.team;
    const connectedTeam = this.room.players.filter(p => p.team === targetTeam && p.connected);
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
    this.sendToPlayer(replacement.id, { type: 'toast', kind: 'info', message: '⚡ You were subbed into Fast Money — answer now!' });
    this.broadcastState();
    return true;
  }

  async skipFastMoneySlot(slot) {
    const fm = this.room.fastMoney;
    if (!fm || this.room.phase !== 'FAST_MONEY_PLAY') return;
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
        await this.finishFastMoneyPlay();
        return;
      }
    }
    this.broadcastState();
  }

  async finishFastMoneyPlay() {
    await this.clearTimers();
    const fm = this.room.fastMoney;
    if (!fm) return;
    for (let i = 0; i < fm.prompts.length; i++) {
      if (!fm.p1Answers[i]) fm.p1Answers[i] = { guess: '—', matched: null, points: 0 };
      if (!fm.p2Answers[i]) fm.p2Answers[i] = { guess: '—', matched: null, points: 0 };
    }
    this.recalcFastMoneyTotal();
    fm.revealedCount = 0;
    fm.revealStep = 0;
    fm.scoredAwarded = false;
    fm.awardedDelta = [0, 0];
    this.room.phase = 'FAST_MONEY_REVEAL';
    this.room.activePlayerId = null;
    this.broadcastState();
  }

  recalcFastMoneyTotal() {
    const fm = this.room.fastMoney;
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

  applyFastMoneyFinalScore() {
    const fm = this.room.fastMoney;
    if (!fm) return;
    this.recalcFastMoneyTotal();
    const prev = Array.isArray(fm.awardedDelta) ? fm.awardedDelta : [0, 0];
    this.room.scores[0] = Math.max(0, this.room.scores[0] - prev[0]);
    this.room.scores[1] = Math.max(0, this.room.scores[1] - prev[1]);
    let nextDelta = [0, 0];
    if (fm.mode === 'tiebreaker') {
      nextDelta = [fm.p1Total, fm.p2Total];
    } else if (fm.wonBonus && (fm.team === 0 || fm.team === 1)) {
      nextDelta[fm.team] = fm.bonusPoints || 150;
    }
    this.room.scores[0] += nextDelta[0];
    this.room.scores[1] += nextDelta[1];
    fm.awardedDelta = nextDelta;
  }

  revealNextFastMoney() {
    const fm = this.room.fastMoney;
    if (!fm || this.room.phase !== 'FAST_MONEY_REVEAL') return;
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
        this.broadcastFX('fm_reveal', { slot: isP1 ? 1 : 2, index: rowIdx });
      } else if (subStep === 3) {
        const entry = isP1 ? fm.p1Answers[rowIdx] : fm.p2Answers[rowIdx];
        const pts = entry?.points || 0;
        const newTotal = prevTotal + pts;
        if (pts > 0) {
          if (fm.mode !== 'tiebreaker' && prevTotal < (fm.goalPoints || 200) && newTotal >= (fm.goalPoints || 200)) {
            this.broadcastFX('win');
          } else {
            this.broadcastFX('fm_ding');
          }
        } else {
          this.broadcastFX('fm_zero');
        }
      }

      if (nextStep === maxSteps && !fm.scoredAwarded) {
        fm.scoredAwarded = true;
        this.applyFastMoneyFinalScore();
        if (fm.mode === 'tiebreaker' && fm.p1Total !== fm.p2Total) {
          this.broadcastFX('win');
        }
      }
      this.broadcastState();
    } else {
      this.room.phase = 'GAME_OVER';
      this.broadcastFX('win');
      this.broadcastState();
    }
  }

  async hostOverrideAccept(tileIndex) {
    const r = this.currentRound();
    if (!r || !r.answers[tileIndex] || r.revealed.includes(tileIndex)) return;
    r.revealed.push(tileIndex);
    const pts = Number(r.answers[tileIndex][1] || 0) * r.multiplier;
    const prevGuess = this.room.lastGuess;
    const guessPlayer = prevGuess?.playerId ? this.findPlayer(prevGuess.playerId) : null;

    if (prevGuess && (prevGuess.outcome === 'miss' || prevGuess.outcome === 'steal_fail')) {
      if (guessPlayer) {
        guessPlayer.stats.correct++;
        guessPlayer.stats.points += pts;
        guessPlayer.stats.misses = Math.max(0, (guessPlayer.stats.misses || 0) - 1);
        guessPlayer.stats.streak = (guessPlayer.stats.streak || 0) + 1;
        guessPlayer.stats.bestStreak = Math.max(guessPlayer.stats.bestStreak || 0, guessPlayer.stats.streak);
      }
      this.room.lastGuess = {
        ...prevGuess,
        outcome: prevGuess.outcome === 'steal_fail' ? 'steal_win' : 'match',
        points: pts,
        tileIndex
      };
    }
    this.broadcastFX('correct', { tileIndex });

    if (this.room.phase === 'FACEOFF' && guessPlayer) {
      await this.winFaceoff(guessPlayer.team, guessPlayer.id);
      return;
    }

    if (this.room.phase === 'STEAL' && prevGuess?.outcome === 'miss' && guessPlayer && guessPlayer.team === this.room.controlTeam) {
      await this.clearTimers();
      this.room.phase = 'MAIN_ROUND';
      this.room.strikes = Math.max(0, this.room.strikes - 1);
      if (r.revealed.length >= r.answers.length) {
        await this.awardRound(this.room.controlTeam);
      } else {
        this.advanceMainTurn();
      }
      return;
    }

    if (this.room.phase === 'MAIN_ROUND') {
      if (prevGuess?.outcome === 'miss') this.room.strikes = Math.max(0, this.room.strikes - 1);
      if (r.revealed.length >= r.answers.length) {
        await this.awardRound(this.room.controlTeam);
        return;
      }
    }

    if (this.room.phase === 'ROUND_END' && prevGuess?.outcome === 'steal_fail') {
      const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
      await this.awardRound(stealTeam);
      return;
    }

    this.broadcastState();
  }

  async resetToLobby() {
    await this.clearTimers();
    this.broadcastFX('music_stop');
    this.room.phase = 'LOBBY';
    this.room.lastActivityAt = Date.now();
    this.room.scores = [0, 0];
    this.room.bank = 0;
    this.room.strikes = 0;
    this.room.roundIndex = 0;
    this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
    this.room.controlTeam = null;
    this.room.activePlayerId = null;
    this.room.faceoff = { pair: [], buzzedPlayerId: null, buzzedTeam: null, firstAnswer: null, secondChancePlayerId: null, secondAnswer: null, winnerTeam: null, winnerPlayerId: null };
    this.room.lastGuess = null;
    this.room.pendingGuess = null;
    this.room.lastUndoSnapshot = null;
    this.room.fastMoney = null;
    this.room.teamChats = { 0: [], 1: [] };
    this.ctx.storage.sql.exec('DELETE FROM player_photos');
    const tv0 = this.room.teamPhotoVer?.[0] || 0;
    const tv1 = this.room.teamPhotoVer?.[1] || 0;
    this.room.teamHasPhoto = [false, false];
    this.room.teamPhotoVer = [tv0 + 1, tv1 + 1];
    this.room.players.forEach(p => {
      p.stats = { points: 0, correct: 0, misses: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 };
      p.ready = false;
      p.lastWingGifAt = 0;
      p.hasPhoto = false;
      p.photoVer = (p.photoVer || 0) + 1;
      if (p.team !== 0 && p.team !== 1) {
        const bCount = this.room.players.filter(x => x.team === 0).length;
        const gCount = this.room.players.filter(x => x.team === 1).length;
        p.team = bCount <= gCount ? 0 : 1;
      }
    });
    this.ensureTeamVips();
    this.broadcastState();
    this.broadcastToTeam(0, { type: 'team_chat', team: 0, messages: [] });
    this.broadcastToTeam(1, { type: 'team_chat', team: 1, messages: [] });
    await this.scheduleLobbyInactivityAlarm();
  }

  captureUndoState() {
    const room = this.room;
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

  async restoreUndoState(snap) {
    await this.clearTimers();
    const room = this.room;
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

  async handleHostAction(msg) {
    const undoableLabels = {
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
    if (undoableLabels[msg.action]) {
      this.room.lastUndoSnapshot = {
        label: undoableLabels[msg.action],
        origLabel: undoableLabels[msg.action],
        isUndo: false,
        state: this.captureUndoState()
      };
    }
    switch (msg.action) {
      case 'undo_last_action': {
        const prev = this.room.lastUndoSnapshot;
        if (!prev || !prev.state) break;
        const currentSnap = this.captureUndoState();
        const nextIsUndo = !prev.isUndo;
        this.room.lastUndoSnapshot = {
          label: prev.origLabel,
          origLabel: prev.origLabel,
          isUndo: nextIsUndo,
          state: currentSnap
        };
        await this.restoreUndoState(prev.state);
        await this.saveRoom();
        this.broadcastState();
        break;
      }
      case 'start_game': {
        this.room.lastUndoSnapshot = null;
        const livePlayers = this.room.players.filter(p => p.connected);
        if (livePlayers.length === 0 || !livePlayers.every(p => p.ready)) return;
        this.room.scores = [0, 0];
        this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
        this.recordUsedQuestions(this.room.rounds.map(r => r.question));
        this.room.turnCursor = [0, 0];
        this.room.faceoffCursor = [0, 0];
        this.room.players.forEach(p => {
          p.stats = { points: 0, correct: 0, misses: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 };
        });
        if (msg.skipIntro) await this.startRound(0);
        else await this.startShowIntro();
        break;
      }
      case 'skip_intro': {
        if (this.room.phase === 'SHOW_INTRO') {
          await this.clearTimers();
          this.broadcastFX('music_stop');
          await this.startRound(0);
        }
        break;
      }
      case 'update_settings': {
        if (typeof msg.title === 'string' && msg.title.trim()) {
          this.room.title = msg.title.trim().slice(0, 44);
        }
        if (Array.isArray(msg.teamNames) && msg.teamNames.length === 2) {
          this.room.teamNames = [
            String(msg.teamNames[0] || 'TEAM BLUE').trim().slice(0, 24) || 'TEAM BLUE',
            String(msg.teamNames[1] || 'TEAM GOLD').trim().slice(0, 24) || 'TEAM GOLD'
          ];
        }
        if (typeof msg.logoData === 'string') {
          this.room.logoData = msg.logoData;
        }
        if (msg.settings && typeof msg.settings === 'object') {
          if (msg.settings.roundCount !== undefined) {
            this.room.settings.roundCount = Math.max(1, Math.min(this.room.deck.length, Number(msg.settings.roundCount) || 8));
            if (this.room.phase === 'LOBBY') {
              this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
            }
          }
          if (msg.settings.enableFastMoney !== undefined) {
            this.room.settings.enableFastMoney = !!msg.settings.enableFastMoney;
          }
          if (msg.settings.maxPerTeam !== undefined) {
            this.room.settings.maxPerTeam = Math.max(1, Math.min(10, Math.round(Number(msg.settings.maxPerTeam) || 5)));
          }
          if (msg.settings.nsfwMode !== undefined || msg.settings.enableNsfw !== undefined) {
            const nextMode = msg.settings.nsfwMode !== undefined
              ? normalizeNsfwMode(msg.settings.nsfwMode)
              : (msg.settings.enableNsfw ? 'mix' : 'off');
            const prevMode = normalizeNsfwMode(this.room.settings.nsfwMode ?? this.room.settings.enableNsfw);
            this.room.settings.nsfwMode = nextMode;
            this.room.settings.enableNsfw = nextMode !== 'off';
            if (nextMode === 'off' && msg.settings.sipOnStrike === undefined) {
              this.room.settings.sipOnStrike = false;
            } else if (nextMode === 'only' && prevMode === 'off' && msg.settings.sipOnStrike === undefined) {
              this.room.settings.sipOnStrike = true;
            }
            if (prevMode !== nextMode && this.room.phase === 'LOBBY') {
              this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, nextMode);
            }
          }
          if (msg.settings.sipOnStrike !== undefined) {
            this.room.settings.sipOnStrike = !!msg.settings.sipOnStrike;
          }
        }
        this.broadcastState();
        break;
      }
      case 'import_deck': {
        if (Array.isArray(msg.rounds) && msg.rounds.length) {
          this.room.deck = msg.rounds.map(cloneRound);
          this.room.settings.roundCount = Math.min(this.room.settings.roundCount, this.room.deck.length);
          if (this.room.phase === 'LOBBY') {
            this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
          }
          this.broadcastState();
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
          this.room.deck.unshift(customRound);
          if (this.room.phase === 'LOBBY') {
            this.room.rounds = pickBalancedRounds(this.room.deck, this.room.settings.roundCount, this.room.usedQuestions, this.room.settings.nsfwMode || this.room.settings.enableNsfw);
          }
          this.broadcastState();
        }
        break;
      }
      case 'swap_player_team': {
        const p = this.findPlayer(msg.playerId);
        if (p) {
          p.isVip = false;
          p.team = p.team === 0 ? 1 : 0;
          this.ensureTeamVips();
          this.broadcastState();
        }
        break;
      }
      case 'assign_player_team': {
        const p = this.findPlayer(msg.playerId);
        if (p) {
          const nextTeam = msg.team === 0 || msg.team === 1 ? msg.team : null;
          p.isVip = false;
          p.team = nextTeam;
          this.ensureTeamVips();
          this.sendToPlayer(p.id, {
            type: 'toast',
            kind: 'info',
            message: nextTeam === null ? '👁️ Host moved you to Spectator mode.' : `🎉 Host added you to ${this.room.teamNames[nextTeam]}!`
          });
          if (nextTeam === null) {
            if (this.room.pendingGuess?.playerId === p.id) this.room.pendingGuess = null;
            if (this.room.phase === 'FAST_MONEY_PLAY' && this.room.fastMoney) {
              const idx = this.room.fastMoney.currentIndex || 0;
              const p1Id = this.room.fastMoney.p1Schedule?.[idx] || this.room.fastMoney.players?.[0];
              const p2Id = this.room.fastMoney.p2Schedule?.[idx] || this.room.fastMoney.players?.[1];
              if (p1Id === p.id && !this.reassignFastMoneySlot(1)) await this.skipFastMoneySlot(1);
              if (p2Id === p.id && !this.reassignFastMoneySlot(2)) await this.skipFastMoneySlot(2);
              break;
            }
            if (this.room.phase === 'MAIN_ROUND' && this.room.activePlayerId === p.id) {
              this.advanceMainTurn();
              break;
            }
            if (this.room.phase === 'STEAL' && this.room.activePlayerId === p.id) {
              const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
              const nextCap = this.getTeamPlayers(stealTeam)[0] || null;
              this.room.activePlayerId = nextCap ? nextCap.id : null;
            }
          }
          this.broadcastState();
        }
        break;
      }
      case 'pass_host': {
        const target = msg.targetPlayerId ? this.findPlayer(msg.targetPlayerId) : null;
        const transferToken = secureHex(6);
        this.room.hostHandover = {
          token: transferToken,
          targetPlayerId: target ? target.id : null,
          targetName: target ? target.name : 'Next Host',
          createdAt: Date.now()
        };
        if (target && target.connected) {
          this.sendToPlayer(target.id, {
            type: 'host_invite',
            roomCode: this.room.code,
            pin: this.room.hostPin,
            transferToken,
            fromHost: this.room.hostOwner?.name || 'Game Host',
            name: target.name
          });
        }
        this.broadcastState();
        break;
      }
      case 'cancel_pass_host': {
        this.room.hostHandover = null;
        this.broadcastState();
        break;
      }
      case 'kick_player': {
        const idx = this.room.players.findIndex(p => p.id === msg.playerId);
        if (idx >= 0) {
          const [removed] = this.room.players.splice(idx, 1);
          if (!this.room.kickHistory || typeof this.room.kickHistory !== 'object') this.room.kickHistory = {};
          const prev = (removed.token && this.room.kickHistory[removed.token]) || { count: 0, until: 0 };
          const kickCount = (prev.count || 0) + 1;
          const timeoutSec = kickCount === 1 ? 15 : kickCount === 2 ? 30 : 60;
          const until = Date.now() + timeoutSec * 1000;
          if (removed.token) {
            this.room.kickHistory[removed.token] = { count: kickCount, until };
          }
          if (this.room.pendingGuess?.playerId === removed.id) {
            this.room.pendingGuess = null;
          }
          this.ctx.storage.sql.exec('DELETE FROM player_photos WHERE player_id = ?', removed.id);
          for (const s of this.ctx.getWebSockets()) {
            const a = s.deserializeAttachment() || {};
            if (a.role === 'player' && a.playerId === removed.id) {
              this.sendJson(s, {
                type: 'kicked',
                retryAfterSec: timeoutSec,
                kickCount,
                until,
                message: `You were kicked by the Host. You can rejoin in ${timeoutSec}s.`
              });
              try { s.close(4001, 'Kicked'); } catch {}
            }
          }
          this.ensureTeamVips();
          if (this.room.phase === 'FAST_MONEY_PLAY' && this.room.fastMoney) {
            const idx = this.room.fastMoney.currentIndex || 0;
            const p1Id = this.room.fastMoney.p1Schedule?.[idx] || this.room.fastMoney.players?.[0];
            const p2Id = this.room.fastMoney.p2Schedule?.[idx] || this.room.fastMoney.players?.[1];
            if (p1Id === removed.id && !this.reassignFastMoneySlot(1)) await this.skipFastMoneySlot(1);
            if (p2Id === removed.id && !this.reassignFastMoneySlot(2)) await this.skipFastMoneySlot(2);
          } else if (this.room.phase === 'MAIN_ROUND' && this.room.activePlayerId === removed.id) {
            this.advanceMainTurn();
          } else if (this.room.phase === 'STEAL' && this.room.activePlayerId === removed.id) {
            const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
            const nextCap = this.getTeamPlayers(stealTeam)[0] || null;
            this.room.activePlayerId = nextCap ? nextCap.id : null;
            this.broadcastState();
          } else {
            this.broadcastState();
          }
        }
        break;
      }
      case 'override_accept': {
        await this.hostOverrideAccept(Number(msg.tileIndex));
        break;
      }
      case 'judge_approve': {
        const pg = this.room.pendingGuess;
        const r = this.currentRound();
        const idx = Number(msg.tileIndex);
        if (!pg || !r || !r.answers[idx] || r.revealed.includes(idx)) break;
        const p = this.findPlayer(pg.playerId);
        const forced = { status: 'match', index: idx, answer: r.answers[idx][0], points: Number(r.answers[idx][1] || 0) };
        this.room.pendingGuess = null;
        if (this.room.phase === 'FACEOFF' && p) await this.resolveFaceoffGuess(p, pg.text, forced);
        else if (this.room.phase === 'MAIN_ROUND' && p) await this.handleMainGuess(p, pg.text, false, forced);
        else if (this.room.phase === 'STEAL') await this.resolveSteal(p, pg.text, false, forced);
        break;
      }
      case 'judge_wrong': {
        const pg = this.room.pendingGuess;
        if (!pg) break;
        const p = this.findPlayer(pg.playerId);
        const forced = { status: 'miss' };
        this.room.pendingGuess = null;
        if (this.room.phase === 'FACEOFF' && p) await this.resolveFaceoffGuess(p, pg.text, forced);
        else if (this.room.phase === 'MAIN_ROUND' && p) await this.handleMainGuess(p, pg.text, false, forced);
        else if (this.room.phase === 'STEAL') await this.resolveSteal(p, pg.text, false, forced);
        break;
      }
      case 'judge_retry': {
        const pg = this.room.pendingGuess;
        if (!pg) break;
        this.room.pendingGuess = null;
        this.sendToPlayer(pg.playerId, { type: 'toast', kind: 'warn', message: 'Host says: Try another answer!' });
        this.broadcastState();
        break;
      }
      case 'toggle_tile': {
        const r = this.currentRound();
        const idx = Number(msg.tileIndex);
        if (!r || !r.answers[idx]) break;
        r.questionRevealed = true;
        if (r.revealed.includes(idx)) {
          r.revealed = r.revealed.filter(i => i !== idx);
        } else {
          r.revealed.push(idx);
          this.broadcastFX('correct', { tileIndex: idx });
        }
        this.broadcastState();
        break;
      }
      case 'add_strike': {
        if (this.room.phase === 'MAIN_ROUND') {
          this.room.strikes = Math.min(3, this.room.strikes + 1);
          this.broadcastFX('wrong', { strikes: this.room.strikes });
          if (this.room.strikes >= 3) {
            await this.enterStealPhase();
          } else {
            this.broadcastState();
          }
        } else {
          this.broadcastFX('wrong', { strikes: 1 });
        }
        break;
      }
      case 'clear_strikes': {
        this.room.strikes = 0;
        this.broadcastState();
        break;
      }
      case 'award_round': {
        const team = Number(msg.team) === 1 ? 1 : 0;
        await this.awardRound(team);
        break;
      }
      case 'adjust_score': {
        const team = Number(msg.team) === 1 ? 1 : 0;
        const delta = Number(msg.delta) || 0;
        this.room.scores[team] = Math.max(0, this.room.scores[team] + delta);
        this.broadcastState();
        break;
      }
      case 'skip_turn': {
        this.room.pendingGuess = null;
        if (this.room.phase === 'MAIN_ROUND') {
          await this.clearTimers();
          this.advanceMainTurn();
        } else if (this.room.phase === 'FACEOFF') {
          this.room.faceoff.pair = this.assignFaceoffPair();
          await this.enterFaceoff();
        } else if (this.room.phase === 'STEAL') {
          await this.resolveSteal(null, '', true);
        }
        break;
      }
      case 'jump_round': {
        const idx = Number(msg.roundIndex);
        if (!Number.isNaN(idx) && idx >= 0 && idx < this.room.rounds.length) {
          await this.startRound(idx);
        }
        break;
      }
      case 'next_round': {
        if (this.room.phase === 'SHOW_INTRO') {
          await this.clearTimers();
          this.broadcastFX('music_stop');
          await this.startRound(0);
        } else if (this.room.phase === 'ROUND_END') {
          await this.advanceAfterRound();
        } else if (this.room.phase === 'FAST_MONEY_PICK') {
          await this.beginFastMoneyPlayer(1);
        } else if (this.room.phase === 'FAST_MONEY_REVEAL') {
          this.revealNextFastMoney();
        } else {
          await this.startRound(Math.min(this.room.rounds.length - 1, this.room.roundIndex + 1));
        }
        break;
      }
      case 'reveal_question': {
        const r = this.currentRound();
        if (r) {
          r.hostShownQuestion = true;
          if (!r.questionRevealed) {
            r.questionRevealed = true;
            this.broadcastState();
          }
        }
        break;
      }
      case 'reset_buzzer': {
        if (this.room.phase === 'FACEOFF' && (this.room.faceoff.buzzedPlayerId || this.room.activePlayerId)) {
          await this.clearTimers();
          const earlyId = this.room.faceoff.buzzedPlayerId || this.room.activePlayerId;
          const earlyPlayer = earlyId ? this.findPlayer(earlyId) : null;
          if (earlyPlayer && this.room.faceoff.buzzedPlayerId === earlyPlayer.id && !this.room.faceoff.secondChancePlayerId) {
            earlyPlayer.stats.buzzWins = Math.max(0, (earlyPlayer.stats.buzzWins || 0) - 1);
          }
          const hadPendingFaceoffGuess = !!(this.room.pendingGuess && this.room.pendingGuess.phase === 'FACEOFF');
          if (hadPendingFaceoffGuess) {
            this.room.pendingGuess = null;
            const r = this.currentRound();
            if (r && r.revealed.length === 0 && !r.hostShownQuestion) {
              r.questionRevealed = false;
            }
          }
          this.room.faceoff.buzzedPlayerId = null;
          this.room.faceoff.firstResponderId = null;
          this.room.faceoff.firstAnswerRank = null;
          this.room.faceoff.secondChancePlayerId = null;
          this.room.activePlayerId = null;
          if (earlyPlayer) {
            this.sendToPlayer(earlyPlayer.id, {
              type: 'toast',
              kind: 'warn',
              message: '↺ Host reset the buzzer — wait for the question, then buzz in!'
            });
          }
          this.broadcastState();
        }
        break;
      }
      case 'reveal_next_missed': {
        if (this.room.phase !== 'ROUND_END') break;
        const r = this.currentRound();
        if (r) {
          r.questionRevealed = true;
          const nextIdx = r.answers.findIndex((_, i) => !r.revealed.includes(i));
          if (nextIdx !== -1) {
            r.revealed.push(nextIdx);
            this.broadcastFX('correct', { tileIndex: nextIdx });
            this.broadcastState();
          }
        }
        break;
      }
      case 'reveal_all_missed': {
        const r = this.currentRound();
        if (r) {
          r.questionRevealed = true;
          r.revealed = r.answers.map((_, i) => i);
          this.broadcastFX('correct');
          this.broadcastState();
        }
        break;
      }
      case 'start_fast_money': {
        if (this.room.phase === 'FAST_MONEY_PICK') {
          await this.beginFastMoneyPlayer(1);
        }
        break;
      }
      case 'reassign_fast_money': {
        const slot = Number(msg.slot) === 2 ? 2 : 1;
        this.reassignFastMoneySlot(slot);
        break;
      }
      case 'skip_fast_money_slot': {
        const slot = Number(msg.slot) === 2 ? 2 : 1;
        await this.skipFastMoneySlot(slot);
        break;
      }
      case 'reveal_fast_money': {
        this.revealNextFastMoney();
        break;
      }
      case 'set_fm_points': {
        const fm = this.room.fastMoney;
        if (!fm) break;
        const slot = Number(msg.slot) === 2 ? 2 : 1;
        const idx = Number(msg.index);
        const pts = Math.max(0, Math.min(100, Math.round(Number(msg.points) || 0)));
        const list = slot === 1 ? fm.p1Answers : fm.p2Answers;
        if (!Number.isNaN(idx) && list[idx]) {
          list[idx].points = pts;
          if (fm.scoredAwarded) {
            this.applyFastMoneyFinalScore();
          } else {
            this.recalcFastMoneyTotal();
          }
          this.broadcastState();
        }
        break;
      }
      case 'toggle_pause_timer': {
        if (this.room.timer.running) {
          this.room.timer.paused = !this.room.timer.paused;
          this.broadcastState();
        }
        break;
      }
      case 'force_play_or_pass': {
        if (this.room.phase === 'PLAY_OR_PASS') {
          const team = msg.choice === 'pass' ? (this.room.faceoff.winnerTeam === 0 ? 1 : 0) : this.room.faceoff.winnerTeam;
          this.broadcastFX('music_intro_5s');
          await this.startMainRound(team);
        }
        break;
      }
      case 'play_sfx': {
        const allowed = ['buzz', 'correct', 'wrong', 'fm_ding', 'fm_duplicate', 'fm_reveal', 'fm_zero', 'music_intro', 'music_intro_5s', 'music_bed', 'music_win', 'music_stop', 'courage_crisis', 'courage_bald', 'courage_gibberish', 'sfx_stop'];
        if (allowed.includes(msg.sfx)) this.broadcastFX(msg.sfx);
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
          this.broadcastFX('tv_banner', { icon, label, text, tone, durationMs });
        }
        break;
      }
      case 'return_lobby': {
        await this.resetToLobby();
        break;
      }
    }
  }

  savePlayerPhoto(playerId, dataUri) {
    if (typeof dataUri !== 'string' || dataUri.length > 160000) {
      this.ctx.storage.sql.exec('DELETE FROM player_photos WHERE player_id = ?', playerId);
      return false;
    }
    const m = dataUri.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) {
      this.ctx.storage.sql.exec('DELETE FROM player_photos WHERE player_id = ?', playerId);
      return false;
    }
    const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
    const bytes = base64ToUint8Array(m[2]);
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO player_photos (player_id, mime, data) VALUES (?, ?, ?)',
      playerId,
      mime,
      bytes
    );
    return true;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const roomCode = (url.searchParams.get('code') || 'SHOW').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'SHOW';

    if (url.pathname === '/meta') {
      if (!this.room) {
        return Response.json({ error: 'Not found' }, { status: 404 });
      }
      return Response.json(
        { title: this.room.title, teamNames: this.room.teamNames, hasHost: this.hasConnectedHost() },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const photoMatch = url.pathname.match(/^\/photo\/([a-z0-9_-]+)$/i);
    if (photoMatch) {
      const pid = photoMatch[1];
      const rows = this.ctx.storage.sql
        .exec('SELECT mime, data FROM player_photos WHERE player_id = ?', pid)
        .toArray();
      if (!rows.length) return new Response(null, { status: 404 });
      return new Response(rows[0].data, {
        status: 200,
        headers: {
          'Content-Type': rows[0].mime || 'image/jpeg',
          'Cache-Control': 'no-store'
        }
      });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null, playerId: null, roomCode });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }

    const att = ws.deserializeAttachment() || {};
    const code = (msg.roomCode || att.roomCode || 'SHOW').toString().trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

    if (msg.type === 'ping') return;
    if (this.room) {
      this.room.lastActivityAt = Date.now();
    }

    if (msg.type === 'create_room') {
      this.initRoom(code || 'SHOW', msg.hostPin);
      this.room.lastActivityAt = Date.now();
      ws.serializeAttachment({ role: 'tv', playerId: null, roomCode: this.room.code });
      this.sendJson(ws, {
        type: 'room_created',
        roomCode: this.room.code,
        state: this.sanitizeState('tv')
      });
      if (this.room.phase === 'LOBBY') await this.scheduleLobbyInactivityAlarm();
      return;
    }

    if (msg.type === 'join_host') {
      if (!this.room) {
        this.sendJson(ws, { type: 'error', message: `Room "${code}" not found. Open the TV screen first.` });
        return;
      }
      const pin = String(msg.pin || '').trim();
      if (pin !== this.room.hostPin) {
        this.sendJson(ws, { type: 'error', message: 'Incorrect 4-digit Host PIN. Check the TV Host badge.' });
        return;
      }
      const reqHostToken = String(msg.hostToken || '').trim();
      const reqTransferToken = String(msg.transferToken || '').trim();
      const hasActiveHost = this.hasConnectedHost() && !!this.room.hostSessionToken;
      const isSameHost = !!(reqHostToken && this.room.hostSessionToken && reqHostToken === this.room.hostSessionToken);
      const isValidTransfer = !!(this.room.hostHandover && (!this.room.hostHandover.token || reqTransferToken === this.room.hostHandover.token || !this.room.hostHandover.targetPlayerId));

      if (hasActiveHost && !isSameHost && !isValidTransfer) {
        this.sendJson(ws, {
          type: 'error',
          code: 'host_locked',
          message: `Host control is locked by ${this.room.hostOwner?.name || 'the current Host'}. Ask them to pass Host to you.`
        });
        return;
      }

      const hostName = String(msg.name || '').trim().slice(0, 20) || 'Game Host';
      let activeToken = this.room.hostSessionToken;
      if (!activeToken || isValidTransfer || !hasActiveHost) {
        activeToken = isSameHost && activeToken ? activeToken : (reqHostToken && !hasActiveHost ? reqHostToken : secureHex(8));
        if (isValidTransfer) {
          activeToken = secureHex(8);
          this.room.hostHandover = null;
          for (const s of this.ctx.getWebSockets()) {
            const a = s.deserializeAttachment() || {};
            if (s !== ws && a.role === 'host') {
              this.sendJson(s, { type: 'host_transferred', message: `Host control was passed to ${hostName}.` });
              try { s.close(4002, 'Host Transferred'); } catch {}
            }
          }
        }
        this.room.hostSessionToken = activeToken;
      }

      ws.serializeAttachment({ role: 'host', playerId: null, roomCode: this.room.code });
      this.room.hostOwner = { name: hostName, connected: true };
      this.saveRoom();
      this.sendJson(ws, {
        type: 'host_joined',
        roomCode: this.room.code,
        hostToken: activeToken,
        state: this.sanitizeState('host')
      });
      this.broadcastState();
      return;
    }

    if (msg.type === 'join_room') {
      if (!this.room) {
        this.sendJson(ws, { type: 'error', message: `Room "${code}" not found. Check the 4-letter code on the TV.` });
        return;
      }
      const token = String(msg.token || '').trim() || secureHex(6);
      const kickRec = this.room.kickHistory && this.room.kickHistory[token];
      if (kickRec && kickRec.until > Date.now()) {
        const secsLeft = Math.max(1, Math.ceil((kickRec.until - Date.now()) / 1000));
        this.sendJson(ws, {
          type: 'error',
          code: 'kick_timeout',
          retryAfterSec: secsLeft,
          until: kickRec.until,
          message: `You were kicked by the Host. Try again in ${secsLeft}s.`
        });
        return;
      }
      let player = this.room.players.find(p => p.token === token);
      if (!player && msg.name) {
        const normName = String(msg.name || '').trim().toLowerCase();
        if (normName) {
          const offlineMatch = this.room.players.find(p => !p.connected && p.name.trim().toLowerCase() === normName);
          if (offlineMatch) {
            const oldKick = this.room.kickHistory && offlineMatch.token && this.room.kickHistory[offlineMatch.token];
            if (!oldKick || oldKick.until <= Date.now()) {
              player = offlineMatch;
              player.token = token;
            }
          }
        }
      }

      if (!player) {
        const name = String(msg.name || '').trim().slice(0, 18) || `Player ${this.room.players.length + 1}`;
        const usedAvatars = new Set(this.room.players.map(p => p.avatar));
        const availAvatars = AVATARS.filter(a => !usedAvatars.has(a));
        const randomPool = availAvatars.length ? availAvatars : AVATARS;
        const avatar = AVATARS.includes(msg.avatar) ? msg.avatar : randomPool[Math.floor(Math.random() * randomPool.length)];
        let team = null;
        if (this.room.phase === 'LOBBY') {
          const cap = Math.max(1, Math.min(10, Number(this.room.settings.maxPerTeam) || 5));
          const bCount = this.getTeamPlayers(0).length;
          const gCount = this.getTeamPlayers(1).length;
          const reqTeam = msg.team === 0 || msg.team === 1 ? msg.team : null;
          if (reqTeam !== null) {
            const reqCount = reqTeam === 0 ? bCount : gCount;
            const otherTeam = reqTeam === 0 ? 1 : 0;
            const otherCount = otherTeam === 0 ? bCount : gCount;
            if (reqCount >= cap) {
              if (otherCount < cap) {
                this.send(ws, { type: 'error', message: `${this.room.teamNames[reqTeam]} is full (max ${cap} per team). Choose ${this.room.teamNames[otherTeam]} or Auto.` });
                return;
              }
              team = null;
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
        const pid = secureHex(6);
        const hasPhoto = typeof msg.photo === 'string' && msg.photo ? this.savePlayerPhoto(pid, msg.photo) : false;
        player = {
          id: pid,
          token,
          name,
          avatar,
          hasPhoto,
          photoVer: hasPhoto ? 1 : 0,
          team,
          connected: true,
          isVip: team !== null && this.getTeamPlayers(team).length === 0,
          ready: false,
          stats: { points: 0, correct: 0, buzzWins: 0, stealWins: 0, fmPoints: 0, streak: 0, bestStreak: 0 }
        };
        this.room.players.push(player);
        this.ensureTeamVips();
      } else {
        if (typeof msg.name === 'string' && msg.name.trim()) {
          player.name = msg.name.trim().slice(0, 18);
        }
        if (AVATARS.includes(msg.avatar)) {
          player.avatar = msg.avatar;
        }
        if (typeof msg.photo === 'string' && msg.photo.trim()) {
          const saved = this.savePlayerPhoto(player.id, msg.photo);
          if (saved) {
            player.hasPhoto = true;
            player.photoVer = (player.photoVer || 0) + 1;
          }
        }
        if ((msg.team === 0 || msg.team === 1) && this.room.phase === 'LOBBY') {
          player.team = msg.team;
        }
        player.connected = true;
        if (this.room.faceoffGrace && this.room.faceoffGrace[player.id]) {
          delete this.room.faceoffGrace[player.id];
        }
      }

      ws.serializeAttachment({ role: 'player', playerId: player.id, roomCode: this.room.code });
      this.saveRoom();
      this.sendJson(ws, {
        type: 'joined',
        roomCode: this.room.code,
        playerId: player.id,
        token: player.token,
        state: this.sanitizeState('player')
      });
      const teamMsgs = (this.room.teamChats && Array.isArray(this.room.teamChats[player.team])) ? this.room.teamChats[player.team] : [];
      this.sendJson(ws, { type: 'team_chat', team: player.team, messages: teamMsgs });
      this.broadcastState();
      return;
    }

    if (!this.room) return;
    const role = att.role;
    const playerId = att.playerId;

    if (msg.type === 'host_action') {
      if (msg.action === 'start_game') {
        if (role === 'host') await this.handleHostAction(msg);
        return;
      }
      if (role === 'tv' || role === 'host') {
        await this.handleHostAction(msg);
      } else if (role === 'player' && msg.action === 'start_fast_money') {
        await this.handleHostAction(msg);
      }
      return;
    }

    if (role !== 'player') return;
    const player = this.findPlayer(playerId);
    if (!player) return;

    if (msg.type === 'leave_room' && this.room.phase === 'LOBBY') {
      const idx = this.room.players.findIndex(p => p.id === player.id);
      if (idx >= 0) {
        const [left] = this.room.players.splice(idx, 1);
        this.ctx.storage.sql.exec('DELETE FROM player_photos WHERE player_id = ?', left.id);
        this.ensureTeamVips();
        for (const s of this.ctx.getWebSockets()) {
          const a = s.deserializeAttachment() || {};
          if (a.role === 'player' && a.playerId === left.id) {
            this.sendJson(s, { type: 'left_room' });
            try { s.close(1000, 'Left room'); } catch {}
          }
        }
        this.broadcastState();
      }
      return;
    }

    if (msg.type === 'toggle_ready' && this.room.phase === 'LOBBY') {
      player.ready = typeof msg.ready === 'boolean' ? msg.ready : !player.ready;
      this.broadcastState();
      return;
    }

    if (msg.type === 'switch_team' && this.room.phase === 'LOBBY') {
      const targetTeam = player.team === 0 ? 1 : 0;
      const cap = Math.max(1, Math.min(10, Number(this.room.settings.maxPerTeam) || 5));
      if (this.getTeamPlayers(targetTeam).length >= cap) {
        this.send(ws, { type: 'error', message: `${this.room.teamNames[targetTeam]} is full (max ${cap} per team)!` });
        return;
      }
      player.isVip = false;
      player.team = targetTeam;
      this.ensureTeamVips();
      this.broadcastState();
      return;
    }

    if (msg.type === 'set_team_name' && this.room.phase === 'LOBBY') {
      if (!player.isVip) return;
      const clean = String(msg.name || '').trim().slice(0, 24);
      if (!clean) return;
      this.room.teamNames[player.team] = clean.toUpperCase();
      this.broadcastState();
      return;
    }

    if (msg.type === 'set_team_photo' && this.room.phase === 'LOBBY') {
      if (!player.isVip) return;
      const t = player.team === 1 ? 1 : 0;
      if (!Array.isArray(this.room.teamHasPhoto)) this.room.teamHasPhoto = [false, false];
      if (!Array.isArray(this.room.teamPhotoVer)) this.room.teamPhotoVer = [0, 0];
      this.room.teamHasPhoto[t] = this.savePlayerPhoto(`team_${t}`, msg.photo);
      this.room.teamPhotoVer[t] = (this.room.teamPhotoVer[t] || 0) + 1;
      this.broadcastState();
      return;
    }

    if (msg.type === 'pass_vip') {
      if (!player.isVip) return;
      const target = this.findPlayer(msg.targetPlayerId);
      if (!target || target.id === player.id || target.team !== player.team || !target.connected) return;
      player.isVip = false;
      target.isVip = true;
      this.ensureTeamVips();
      if (this.room.phase === 'STEAL' && this.room.activePlayerId === player.id && !this.room.pendingGuess) {
        this.room.activePlayerId = target.id;
      }
      this.sendToPlayer(target.id, { type: 'toast', kind: 'info', message: `👑 ${player.name} passed Team Captain to you!` });
      this.sendToPlayer(player.id, { type: 'toast', kind: 'info', message: `👑 Passed Team Captain to ${target.name}!` });
      this.broadcastState();
      return;
    }

    if (msg.type === 'pass_steal_captain' && this.room.phase === 'STEAL') {
      const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
      if (player.team !== stealTeam || this.room.activePlayerId !== player.id || this.room.pendingGuess) return;
      const target = this.findPlayer(msg.targetPlayerId);
      if (!target || target.id === player.id || target.team !== stealTeam || !target.connected) return;
      this.room.activePlayerId = target.id;
      this.sendToPlayer(target.id, { type: 'toast', kind: 'info', message: `🔥 ${player.name} passed Steal Decider to you — lock in the answer!` });
      this.sendToPlayer(player.id, { type: 'toast', kind: 'info', message: `★ Passed Steal Decider to ${target.name}!` });
      this.broadcastState();
      return;
    }

    if (msg.type === 'update_photo') {
      player.hasPhoto = this.savePlayerPhoto(player.id, msg.photo);
      player.photoVer = (player.photoVer || 0) + 1;
      this.broadcastState();
      return;
    }

    if (msg.type === 'update_avatar') {
      if (AVATARS.includes(msg.avatar)) {
        player.avatar = msg.avatar;
        this.ctx.storage.sql.exec('DELETE FROM player_photos WHERE player_id = ?', player.id);
        player.hasPhoto = false;
        player.photoVer = (player.photoVer || 0) + 1;
        this.broadcastState();
      }
      return;
    }

    if (msg.type === 'buzz') {
      this.handleFaceoffBuzz(player);
      return;
    }

    if (msg.type === 'play_or_pass' && this.room.phase === 'PLAY_OR_PASS') {
      const wid = this.room.faceoff.winnerPlayerId || this.room.activePlayerId;
      const wPlayer = wid ? this.findPlayer(wid) : null;
      const allowedId = (wPlayer && wPlayer.connected)
        ? wPlayer.id
        : (this.getTeamPlayers(this.room.faceoff.winnerTeam)[0]?.id || wid);
      if (player.id === allowedId) {
        const chosenTeam = msg.choice === 'pass' ? (this.room.faceoff.winnerTeam === 0 ? 1 : 0) : this.room.faceoff.winnerTeam;
        this.broadcastFX('music_intro_5s');
        await this.startMainRound(chosenTeam);
      }
      return;
    }

    if (msg.type === 'submit_answer') {
      const guess = String(msg.text || '').trim().slice(0, 70);
      if (this.room.phase === 'FACEOFF') {
        await this.resolveFaceoffGuess(player, guess);
      } else if (this.room.phase === 'MAIN_ROUND') {
        await this.handleMainGuess(player, guess, false);
      } else if (this.room.phase === 'STEAL') {
        const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
        if (player.team === stealTeam) {
          await this.resolveSteal(player, guess, false);
        }
      } else if (this.room.phase === 'FAST_MONEY_PLAY') {
        await this.submitFastMoneyAnswer(player, guess);
      }
      return;
    }

    if (msg.type === 'steal_suggest' && this.room.phase === 'STEAL') {
      const stealTeam = this.room.controlTeam === 0 ? 1 : 0;
      if (player.team === stealTeam) {
        const txt = String(msg.text || '').trim().slice(0, 60);
        if (txt) {
          this.room.stealSuggestions.push({ playerId: player.id, playerName: player.name, text: txt });
          if (this.room.stealSuggestions.length > 12) this.room.stealSuggestions.shift();
          this.broadcastState();
        }
      }
      return;
    }

    if (msg.type === 'team_chat' || msg.type === 'steal_chat') {
      if (this.canTeamUseChat(player)) {
        const txt = String(msg.text || '').trim().slice(0, 160);
        const gifUrl = sanitizeGifUrl(msg.gifUrl);
        if (txt || gifUrl) {
          if (!this.room.teamChats) this.room.teamChats = { 0: [], 1: [] };
          if (!Array.isArray(this.room.teamChats[player.team])) this.room.teamChats[player.team] = [];
          this.room.teamChats[player.team].push({
            id: secureHex(6),
            playerId: player.id,
            playerName: player.name,
            avatar: player.avatar || '😎',
            photo: player.hasPhoto ? `/api/photo/${this.room.code}/${player.id}?v=${player.photoVer || 1}` : '',
            team: player.team,
            text: txt,
            gifUrl,
            timestamp: Date.now()
          });
          if (this.room.teamChats[player.team].length > 80) this.room.teamChats[player.team].shift();
          this.saveRoom();
          this.broadcastToTeam(player.team, { type: 'team_chat', team: player.team, messages: this.room.teamChats[player.team] });
        }
      }
      return;
    }

    if (msg.type === 'set_fm_players' && this.room.phase === 'FAST_MONEY_PICK' && this.room.fastMoney) {
      if (player.team === this.room.fastMoney.team || player.isVip) {
        const p1 = this.findPlayer(msg.p1);
        const p2 = this.findPlayer(msg.p2);
        if (p1 && p1.team === this.room.fastMoney.team) this.room.fastMoney.players[0] = p1.id;
        if (p2 && p2.team === this.room.fastMoney.team) this.room.fastMoney.players[1] = p2.id;
        this.broadcastState();
      }
      return;
    }

    if (msg.type === 'reaction') {
      const allowed = ['👏', '🔥', '😂', '😱', '💀', '💯', '🍆'];
      const emoji = allowed.includes(msg.emoji) ? msg.emoji : '👏';
      const photo = player.hasPhoto ? `/api/photo/${this.room.code}/${player.id}?v=${player.photoVer || 1}` : '';
      this.broadcastFX('reaction', { emoji, name: player.name, avatar: player.avatar, photo, team: player.team });
      return;
    }

    if (msg.type === 'react_gif') {
      if (player.team !== 0 && player.team !== 1) return;
      const boardPhases = ['FACEOFF', 'ROUND_INTRO', 'PLAY_OR_PASS', 'MAIN_ROUND', 'STEAL', 'ROUND_END'];
      if (!boardPhases.includes(this.room.phase)) {
        try { ws.send(JSON.stringify({ type: 'toast', kind: 'warn', message: 'TV GIFs can be played during active rounds!' })); } catch { }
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
        try { ws.send(JSON.stringify({ type: 'toast', kind: 'warn', message: `⏳ GIF cooldown! You can play another TV GIF in ${leftSec}s.` })); } catch { }
        return;
      }
      player.lastWingGifAt = now;
      this.saveRoom();
      this.broadcastFX('wing_gif', { team: player.team, playerId: player.id, playerName: player.name, gifUrl: safeGif, durationMs: 5000 });
    }
  }

  async handleDisconnect(ws) {
    if (!this.room) return;
    const att = ws.deserializeAttachment() || {};
    const remaining = this.ctx.getWebSockets().filter(s => s !== ws);
    if (att.role === 'host') {
      const anyHost = remaining.some(s => (s.deserializeAttachment() || {}).role === 'host');
      if (!anyHost) {
        this.room.hostOwner.connected = false;
        this.broadcastState();
      }
    } else if (att.role === 'player' && att.playerId) {
      const anySamePlayer = remaining.some(s => {
        const a = s.deserializeAttachment() || {};
        return a.role === 'player' && a.playerId === att.playerId;
      });
      if (!anySamePlayer) {
        const p = this.findPlayer(att.playerId);
        if (p) {
          p.connected = false;
          if (this.room.phase === 'FACEOFF' && Array.isArray(this.room.faceoff?.pair) && this.room.faceoff.pair.includes(att.playerId)) {
            if (!this.room.faceoffGrace) this.room.faceoffGrace = {};
            this.room.faceoffGrace[att.playerId] = { team: p.team, expiresAt: Date.now() + 15000 };
            if (!this.room.alarmKind) {
              await this.scheduleAlarm(15000, 'faceoff_grace');
            }
          }
          this.broadcastState();
        }
      }
    }
    if (remaining.length === 0 && !this.room.alarmKind) {
      await this.scheduleAlarm(6 * 60 * 60 * 1000, 'idle_gc');
    }
  }

  async webSocketClose(ws) {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.handleDisconnect(ws);
  }
}
