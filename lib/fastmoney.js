'use strict';

const { scorePair } = require('./matcher');

const FAST_MONEY_SETS = [
  [
    {
      prompt: 'Name something people always forget to pack for a trip.',
      answers: [
        ['Toothbrush', 36],
        ['Phone charger', 29],
        ['Underwear', 14],
        ['Deodorant', 9],
        ['Pajamas', 6],
        ['Socks', 6]
      ]
    },
    {
      prompt: 'Name a food that is messy to eat on a first date.',
      answers: [
        ['Spaghetti', 34],
        ['Ribs', 24],
        ['Tacos', 18],
        ['Chicken wings', 14],
        ['Burger', 6],
        ['Soup', 4]
      ]
    },
    {
      prompt: 'Name something you see in almost every living room.',
      answers: [
        ['Couch', 42],
        ['TV', 31],
        ['Coffee table', 12],
        ['Lamp', 8],
        ['Rug', 4],
        ['Remote control', 3]
      ]
    },
    {
      prompt: 'Name a reason someone might wake up in the middle of the night.',
      answers: [
        ['Use the bathroom', 38],
        ['Bad dream', 22],
        ['Thirsty', 16],
        ['Noise', 12],
        ['Too hot', 7],
        ['Check phone', 5]
      ]
    },
    {
      prompt: 'Name something people spend too much money on.',
      answers: [
        ['Coffee', 31],
        ['Eating out', 27],
        ['Clothes', 18],
        ['Delivery apps', 12],
        ['Concert tickets', 7],
        ['Subscriptions', 5]
      ]
    }
  ],
  [
    {
      prompt: 'Name something you check right after waking up.',
      answers: [
        ['Phone', 44],
        ['Time', 24],
        ['Text messages', 14],
        ['Social media', 9],
        ['Weather', 5],
        ['Email', 4]
      ]
    },
    {
      prompt: 'Name a place where you have to whisper.',
      answers: [
        ['Library', 41],
        ['Movie theater', 26],
        ['Church', 16],
        ['Museum', 8],
        ['Hospital', 5],
        ['Classroom', 4]
      ]
    },
    {
      prompt: 'Name something people lose inside their own house.',
      answers: [
        ['Keys', 35],
        ['TV remote', 28],
        ['Phone', 19],
        ['Glasses', 10],
        ['Wallet', 5],
        ['One sock', 3]
      ]
    },
    {
      prompt: 'Name a topping people put on pizza.',
      answers: [
        ['Pepperoni', 45],
        ['Cheese', 21],
        ['Mushrooms', 14],
        ['Sausage', 11],
        ['Pineapple', 5],
        ['Onions', 4]
      ]
    },
    {
      prompt: 'Name something you do when you are stuck in traffic.',
      answers: [
        ['Listen to music', 36],
        ['Yell', 22],
        ['Check maps', 17],
        ['Sing', 12],
        ['Call someone', 8],
        ['Podcast', 5]
      ]
    }
  ]
];

function scoreFastMoneyGuess(guess, promptObj) {
  const trimmed = String(guess || '').trim();
  if (!trimmed) return { matched: null, points: 0 };
  let best = null;
  for (const [ans, pts] of promptObj.answers) {
    const sc = scorePair(trimmed, ans);
    if (sc >= 0.65 && (!best || sc > best.score)) {
      best = { answer: ans, points: pts, score: sc };
    }
  }
  if (!best) return { matched: null, points: 0 };
  return { matched: best.answer, points: best.points };
}

function isFastMoneyDuplicate(guess1, guess2, promptObj) {
  if (!guess1 || !guess2) return false;
  const s1 = scoreFastMoneyGuess(guess1, promptObj);
  const s2 = scoreFastMoneyGuess(guess2, promptObj);
  if (s1.matched && s2.matched && s1.matched === s2.matched) return true;
  return scorePair(guess1, guess2) >= 0.78;
}

function csprngIndex(max) {
  if (max <= 1) return 0;
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] % max;
}

function shufflePool(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = csprngIndex(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const UNHINGED_RE = /\b(dick|cock|penis|balls|ass|butthole|queef|fart|farting|porn|pornhub|hentai|onlyfans|stepbro|hemorrhoids|spit|nipples|nipple|genitals|orgasm|oral|biting|showerhead|pubes|condom|condoms|vibrator|dildo|plug|toys|lube|sex|nudes|fetish|domination|dominatrix|pegging|caging|latex|furries|bootycall|sneakylink|doggy|missionary|cowgirl|sixtynine|69ing|diarrhea|gynecologist|urologist|razorburn|package|inches|pregnant|cum|squirt|nutting|jerking|fapping|gooning|gagging|swallowing|choking|fuck|climax|wood|horny|threesome|milf|lesbian|erotic|viagra)\b/i;

const SPICY_RE = /\b(sexier|sexy|naked|nude|stripper|strippers|hooked up|hookup|lingerie|boob|boobs|breasts|panties|thong|kinky|foreplay|hickey|making out|make out)\b/i;

function getRoundHeatTier(r) {
  if (!r) return 'clean';
  if (r.nsfwTier === 'unhinged') return 'unhinged';
  const blob = `${r.question || ''} ${(Array.isArray(r.answers) ? r.answers.map(a => a?.[0] || '').join(' ') : '')}`;
  if (UNHINGED_RE.test(blob)) return 'unhinged';
  if (r.nsfwTier === 'spicy' || r.nsfw || SPICY_RE.test(blob)) return 'spicy';
  return 'clean';
}

function isRoundAdult(r) {
  return getRoundHeatTier(r) !== 'clean';
}

function normalizeNsfwMode(modeOrBool) {
  if (modeOrBool === 'only' || modeOrBool === 'mix' || modeOrBool === 'off') return modeOrBool;
  return modeOrBool ? 'mix' : 'off';
}

function pickFastMoneyPrompts(deck, usedRounds = [], count = 5, usedHistory = [], nsfwModeOrBool = 'off') {
  const mode = normalizeNsfwMode(nsfwModeOrBool);
  const usedQuestions = new Set([
    ...(Array.isArray(usedRounds) ? usedRounds : []).map(r => String(r?.question || '').trim().toLowerCase()),
    ...(Array.isArray(usedHistory) ? usedHistory : []).map(q => String(q || '').trim().toLowerCase())
  ].filter(Boolean));

  const eligible = (Array.isArray(deck) ? deck : []).filter(r => {
    if (!r || !r.question || !Array.isArray(r.answers) || r.answers.length < 4) return false;
    const tier = getRoundHeatTier(r);
    if (mode === 'off' && tier !== 'clean') return false;
    if (mode === 'mix' && tier === 'unhinged') return false;
    if (mode === 'only' && tier !== 'unhinged') return false;
    const topTwo = Number(r.answers[0]?.[1] || 0) + Number(r.answers[1]?.[1] || 0);
    return topTwo >= 45;
  });

  const curSet = new Set((Array.isArray(usedRounds) ? usedRounds : []).map(r => String(r?.question || '').trim().toLowerCase()));
  let candidates = eligible.filter(r => !usedQuestions.has(String(r.question).trim().toLowerCase()));
  if (candidates.length < count) {
    candidates = eligible.filter(r => !curSet.has(String(r.question).trim().toLowerCase()));
  }

  if (mode === 'only' && candidates.length >= count) {
    const pureUnhinged = shufflePool(candidates.filter(r => r.nsfwTier === 'unhinged'));
    const extraUnhinged = shufflePool(candidates.filter(r => r.nsfwTier !== 'unhinged'));
    const chosen = [...pureUnhinged, ...extraUnhinged].slice(0, count);
    return shufflePool(chosen).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  }

  if (mode === 'mix' && candidates.length >= count) {
    const spicyPack = shufflePool(candidates.filter(r => r.nsfwTier === 'spicy'));
    const cleanOrFlirtyRest = shufflePool(candidates.filter(r => r.nsfwTier !== 'spicy'));
    const takeSpicy = Math.min(spicyPack.length, Math.ceil(count * 0.6));
    const chosen = [
      ...spicyPack.slice(0, takeSpicy),
      ...cleanOrFlirtyRest.slice(0, count - takeSpicy)
    ];
    if (chosen.length < count) {
      chosen.push(...spicyPack.slice(takeSpicy, takeSpicy + (count - chosen.length)));
    }
    return shufflePool(chosen).slice(0, count).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  }

  if (candidates.length >= count) {
    return shufflePool(candidates).slice(0, count).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  }

  const fallback = FAST_MONEY_SETS[csprngIndex(FAST_MONEY_SETS.length)];
  return shufflePool(fallback).map(p => ({
    prompt: p.prompt,
    answers: p.answers.map(a => [a[0], a[1]])
  }));
}

module.exports = {
  FAST_MONEY_SETS,
  getRoundHeatTier,
  isRoundAdult,
  normalizeNsfwMode,
  pickFastMoneyPrompts,
  scoreFastMoneyGuess,
  isFastMoneyDuplicate
};

