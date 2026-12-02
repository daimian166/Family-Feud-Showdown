'use strict';

const { scorePair } = require('./matcher');

const FAST_MONEY_SETS = [
  [
    {
      prompt: 'Name something people always forget to pack for a trip.',
      answers: [
        ['Toothbrush', 34],
        ['Phone charger', 24],
        ['Underwear', 14],
        ['Deodorant', 9],
        ['Pajamas', 6],
        ['Socks', 4]
      ]
    },
    {
      prompt: 'Name a food that is messy to eat on a first date.',
      answers: [
        ['Spaghetti', 28],
        ['Ribs', 22],
        ['Tacos', 16],
        ['Chicken wings', 12],
        ['Burger', 6],
        ['Soup', 4]
      ]
    },
    {
      prompt: 'Name something you see in almost every living room.',
      answers: [
        ['Couch', 52],
        ['TV', 24],
        ['Coffee table', 10],
        ['Lamp', 6],
        ['Rug', 4],
        ['Remote control', 3]
      ]
    },
    {
      prompt: 'Name a reason someone might wake up in the middle of the night.',
      answers: [
        ['Use the bathroom', 44],
        ['Bad dream', 19],
        ['Thirsty', 14],
        ['Noise', 10],
        ['Too hot', 6],
        ['Check phone', 4]
      ]
    },
    {
      prompt: 'Name something people spend too much money on.',
      answers: [
        ['Coffee', 42],
        ['Eating out', 23],
        ['Clothes', 14],
        ['Delivery apps', 9],
        ['Concert tickets', 5],
        ['Subscriptions', 4]
      ]
    }
  ],
  [
    {
      prompt: 'Name something you check right after waking up.',
      answers: [
        ['Phone', 54],
        ['Time', 21],
        ['Text messages', 11],
        ['Social media', 7],
        ['Weather', 4],
        ['Email', 3]
      ]
    },
    {
      prompt: 'Name a place where you have to whisper.',
      answers: [
        ['Library', 46],
        ['Movie theater', 22],
        ['Church', 14],
        ['Museum', 7],
        ['Hospital', 5],
        ['Classroom', 3]
      ]
    },
    {
      prompt: 'Name something people lose inside their own house.',
      answers: [
        ['Keys', 33],
        ['TV remote', 24],
        ['Phone', 16],
        ['Glasses', 10],
        ['Wallet', 6],
        ['One sock', 3]
      ]
    },
    {
      prompt: 'Name a topping people put on pizza.',
      answers: [
        ['Pepperoni', 41],
        ['Cheese', 20],
        ['Mushrooms', 13],
        ['Sausage', 10],
        ['Pineapple', 6],
        ['Onions', 4]
      ]
    },
    {
      prompt: 'Name something you do when you are stuck in traffic.',
      answers: [
        ['Listen to music', 26],
        ['Yell', 20],
        ['Check maps', 16],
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

function balanceFastMoneyPrompts(prompts, targetTopSum = 200) {
  if (!Array.isArray(prompts) || !prompts.length) return [];
  const n = prompts.length;
  const goal = n === 5 ? targetTopSum : Math.round((targetTopSum / 5) * n);

  // Sort each prompt's answers descending and capture raw #1 points
  const items = prompts.map(p => {
    const sorted = (Array.isArray(p.answers) ? p.answers : [])
      .map(a => [String(a[0]), Math.max(1, Number(a[1]) || 1)])
      .sort((a, b) => b[1] - a[1]);
    return {
      prompt: String(p.prompt || ''),
      rawAnswers: sorted,
      rawTop: sorted[0]?.[1] || 35
    };
  });

  // Start from realistic clamped #1 values (22..56) so we get both low-scoring and strong surveys
  const order = items.map((_, i) => i).sort((a, b) => items[a].rawTop - items[b].rawTop);
  const tops = items.map(it => Math.min(54, Math.max(24, Math.round(it.rawTop))));

  // Ensure at least 2 lower-scoring surveys when n >= 5 so not every board hands out huge points
  if (n >= 5) {
    if (tops[order[0]] > 30) tops[order[0]] = 26 + csprngIndex(5); // 26..30
    if (tops[order[1]] > 36) tops[order[1]] = 31 + csprngIndex(5); // 31..35
  }

  // Adjust tops gently so sum(tops) === goal (200 for 5 questions)
  let sum = tops.reduce((acc, v) => acc + v, 0);
  let guard = 0;
  while (sum !== goal && guard < 400) {
    guard++;
    const diff = goal - sum;
    const step = diff > 0 ? 1 : -1;
    // Spread adjustments across questions (preferring highest when reducing, lowest/mid when raising)
    const idxList = step < 0 ? [...order].reverse() : [...order];
    let moved = false;
    for (const idx of idxList) {
      const next = tops[idx] + step;
      if (next >= 20 && next <= 58) {
        tops[idx] = next;
        sum += step;
        moved = true;
        if (sum === goal) break;
      }
    }
    if (!moved) break;
  }

  return items.map((it, i) => {
    const targetTop = tops[i];
    const ratio = targetTop / Math.max(1, it.rawTop);
    const scaled = [];
    let runningSum = 0;
    for (let j = 0; j < it.rawAnswers.length; j++) {
      const [label, rawPts] = it.rawAnswers[j];
      let pts = j === 0 ? targetTop : Math.max(2, Math.round(rawPts * ratio));
      if (j > 0 && pts > scaled[j - 1][1]) pts = scaled[j - 1][1];
      // Keep total surveyed people per board realistic (<= 100)
      if (runningSum + pts > 100) {
        pts = 100 - runningSum;
      }
      if (pts <= 0) break;
      scaled.push([label, pts]);
      runningSum += pts;
    }
    return {
      prompt: it.prompt,
      answers: scaled
    };
  });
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
    return topTwo >= 30;
  });

  const curSet = new Set((Array.isArray(usedRounds) ? usedRounds : []).map(r => String(r?.question || '').trim().toLowerCase()));
  let candidates = eligible.filter(r => !usedQuestions.has(String(r.question).trim().toLowerCase()));
  if (candidates.length < count) {
    candidates = eligible.filter(r => !curSet.has(String(r.question).trim().toLowerCase()));
  }

  let picked = null;
  if (mode === 'only' && candidates.length >= count) {
    const pureUnhinged = shufflePool(candidates.filter(r => r.nsfwTier === 'unhinged'));
    const extraUnhinged = shufflePool(candidates.filter(r => r.nsfwTier !== 'unhinged'));
    const chosen = [...pureUnhinged, ...extraUnhinged].slice(0, count);
    picked = shufflePool(chosen).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  } else if (mode === 'mix' && candidates.length >= count) {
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
    picked = shufflePool(chosen).slice(0, count).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  } else if (candidates.length >= count) {
    picked = shufflePool(candidates).slice(0, count).map(r => ({
      prompt: String(r.question),
      answers: r.answers.map(a => [String(a[0]), Number(a[1]) || 0])
    }));
  } else {
    const fallback = FAST_MONEY_SETS[csprngIndex(FAST_MONEY_SETS.length)];
    picked = shufflePool(fallback).slice(0, count).map(p => ({
      prompt: p.prompt,
      answers: p.answers.map(a => [a[0], a[1]])
    }));
  }

  return balanceFastMoneyPrompts(picked, 200);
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

