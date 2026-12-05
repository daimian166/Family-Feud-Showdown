'use strict';

const ABBREVIATIONS = {
  omw: 'on my way',
  im: 'i am',
  "i'm": 'i am',
  ive: 'i have',
  "i've": 'i have',
  didnt: 'did not',
  "didn't": 'did not',
  dont: 'do not',
  "don't": 'do not',
  cant: 'cannot',
  "can't": 'cannot',
  couldnt: 'could not',
  "couldn't": 'could not',
  isnt: 'is not',
  "isn't": 'is not',
  wont: 'will not',
  "won't": 'will not',
  pic: 'photo',
  pics: 'photo',
  picture: 'photo',
  pictures: 'photo',
  selfie: 'photo',
  txt: 'text',
  msg: 'message',
  msgs: 'message',
  tp: 'toilet paper',
  dj: 'dj',
  bday: 'birthday',
  vacay: 'vacation',
  uber: 'rideshare',
  lyft: 'rideshare',
  taxi: 'rideshare',
  cab: 'rideshare',
  netflix: 'episode',
  youtube: 'video',
  videos: 'video',
  tiktok: 'tiktok',
  'tik tok': 'tiktok',
  '5': 'five',
  '30': 'thirty',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  "'em": 'them',
  em: 'them',
  pe: 'gym',
  'physical education': 'gym',
  'sneaky link': 'sneakylink',
  'booty call': 'bootycall',
  'bed frame': 'bedframe',
  'hot tub': 'hottub',
  'hair tie': 'hairtie',
  'ex name': 'exname',
  'touch starved': 'touchstarved',
  'razor burn': 'razorburn',
  'belly button': 'bellybutton',
  bj: 'oral',
  blowjob: 'oral',
  doggystyle: 'doggy',
  'doggy style': 'doggy',
  '69': 'sixtynine',
  '69ing': 'sixtynine',
  'hair pulling': 'hairpulling',
  'cross eyed': 'crosseyed',
  'home video': 'homevideo',
  'butt plug': 'plug'
};

const STOPWORDS = new Set([
  'a', 'an', 'the', 'my', 'your', 'their', 'his', 'her', 'our', 'its',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about',
  'and', 'or', 'but', 'if', 'that', 'this', 'it', 'is', 'am', 'are',
  'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may',
  'i', 'you', 'we', 'they', 'he', 'she', 'me', 'them', 'us',
  'someone', 'something', 'people', 'person', 'thing', 'stuff',
  'just', 'really', 'very', 'always', 'never', 'all', 'every',
  'another', 'other', 'else', 'new', 'old', 'good', 'bad',
  'suddenly', 'immediately', 'secretly', 'actually', 'accidentally',
  'get', 'got', 'getting', 'go', 'going', 'make', 'making', 'take', 'taking',
  'put', 'putting', 'use', 'using', 'say', 'saying', 'tell', 'telling',
  'find', 'finding', 'check', 'checking', 'want', 'need', 'give', 'keep'
]);

const SYNONYM_GROUPS = [
  ['photo', 'picture', 'pic', 'image', 'snapshot', 'selfie'],
  ['text', 'message', 'dm', 'sms'],
  ['phone', 'cell', 'cellphone', 'mobile', 'iphone'],
  ['sleep', 'asleep', 'nap', 'snooze'],
  ['bill', 'check', 'tab', 'receipt'],
  ['snack', 'snacks', 'munchies'],
  ['drink', 'drinks', 'alcohol', 'booze', 'beverage'],
  ['hair', 'hairdo', 'hairstyle'],
  ['clothes', 'clothing', 'outfit', 'attire'],
  ['late', 'tardy', 'delayed'],
  ['watch', 'watching', 'binge', 'stream'],
  ['panic', 'freak', 'freaking', 'terrified'],
  ['ex', 'exes', 'former'],
  ['car', 'vehicle', 'auto', 'automobile'],
  ['dishes', 'dish'],
  ['laundry', 'clotheswash'],
  ['boss', 'manager', 'supervisor'],
  ['scream', 'yell', 'shout', 'yelling'],
  ['quiet', 'silent', 'silence'],
  ['music', 'song', 'tunes'],
  ['cancel', 'canceled', 'cancelled'],
  ['dog', 'puppy', 'pup'],
  ['charger', 'cord', 'cable'],
  ['couch', 'sofa', 'loveseat'],
  ['bathroom', 'restroom', 'toilet', 'lavatory'],
  ['poo', 'poop', 'feces'],
  ['pee', 'urine'],
  ['kid', 'kids', 'child', 'children'],
  ['mom', 'mother', 'mama', 'mommy'],
  ['dad', 'father', 'papa', 'daddy'],
  ['cop', 'cops', 'police'],
  ['tv', 'television'],
  ['money', 'cash', 'bucks'],
  ['butt', 'booty', 'rear', 'ass', 'cheeks'],
  ['dick', 'penis', 'cock', 'dong', 'wiener', 'package', 'schlong'],
  ['balls', 'testicle', 'testicles', 'nuts'],
  ['orgasm', 'climax', 'cum', 'cumming', 'nut', 'nutting', 'jizz', 'semen'],
  ['jerking', 'fapping', 'stroking', 'wanking', 'jacking', 'gooning'],
  ['vibrator', 'dildo', 'toy', 'toys', 'wand'],
  ['condom', 'condoms', 'rubber', 'protection'],
  ['lube', 'lubricant'],
  ['spit', 'saliva'],
  ['boob', 'boobs', 'breast', 'breasts', 'tit', 'tits', 'titties', 'cleavage'],
  ['nipple', 'nipples'],
  ['pube', 'pubes', 'pubic'],
  ['tissue', 'tissues', 'kleenex', 'napkin'],
  ['nude', 'nudes', 'naked'],
  ['vegas', 'lasvegas']
];

const SYNONYM_MAP = new Map();
for (let g = 0; g < SYNONYM_GROUPS.length; g++) {
  const canonical = SYNONYM_GROUPS[g][0];
  for (const word of SYNONYM_GROUPS[g]) {
    SYNONYM_MAP.set(word, canonical);
  }
}

function normalizeRaw(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”"]/g, ' ')
    .replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1')
    .replace(/\b([a-z])\.([a-z])\b/g, '$1$2')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemToken(w) {
  let s = w;
  if (s.length > 4 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 3 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.length > 3 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return SYNONYM_MAP.get(s) || SYNONYM_MAP.get(w) || s;
}

function extractTokens(str) {
  let norm = normalizeRaw(str);
  // Apply multi-word replacements first
  for (const [abbr, full] of Object.entries(ABBREVIATIONS)) {
    if (abbr.includes(' ')) {
      norm = norm.replace(new RegExp(`\\b${abbr}\\b`, 'g'), full);
    }
  }
  const rawWords = norm.split(' ').filter(Boolean);
  const expanded = [];
  for (const w of rawWords) {
    const rep = ABBREVIATIONS[w] || ABBREVIATIONS[w.replace(/'/g, '')];
    if (rep) expanded.push(...rep.split(' '));
    else expanded.push(w.replace(/'/g, ''));
  }
  const content = [];
  const all = [];
  for (const w of expanded) {
    if (!w) continue;
    const stemmed = stemToken(w);
    all.push(stemmed);
    if (!STOPWORDS.has(w) && !STOPWORDS.has(stemmed)) {
      content.push(stemmed);
    }
  }
  return {
    norm: expanded.join(' '),
    content: content.length ? content : all,
    all
  };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function tokenSimilar(a, b) {
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4) {
    if (a.startsWith(b) || b.startsWith(a)) return 0.9;
    const maxLen = Math.max(a.length, b.length);
    const dist = levenshtein(a, b);
    if (dist <= 1 && maxLen >= 4) return 0.88;
    if (dist <= 2 && maxLen >= 7) return 0.82;
  }
  return 0;
}

function scoreSinglePair(guessStr, targetStr) {
  const g = extractTokens(guessStr);
  const t = extractTokens(targetStr);
  if (!g.norm || !t.norm) return 0;

  if (g.norm === t.norm) return 1.0;

  // Compact no-space check (e.g., "tiktok" vs "tik tok", "mapquest" vs "map quest")
  const gCompact = g.norm.replace(/\s+/g, '');
  const tCompact = t.norm.replace(/\s+/g, '');
  if (gCompact === tCompact) return 0.99;
  if (gCompact.length >= 4 && tCompact.length >= 4) {
    const dist = levenshtein(gCompact, tCompact);
    const ratio = 1 - dist / Math.max(gCompact.length, tCompact.length);
    if (ratio >= 0.8) return ratio;
  }

  // Content token overlap
  const gTokens = g.content;
  const tTokens = t.content;
  if (!gTokens.length || !tTokens.length) return 0;

  let tMatched = 0;
  for (const tt of tTokens) {
    let best = 0;
    for (const gt of gTokens) {
      best = Math.max(best, tokenSimilar(gt, tt));
    }
    tMatched += best;
  }

  let gMatched = 0;
  for (const gt of gTokens) {
    let best = 0;
    for (const tt of tTokens) {
      best = Math.max(best, tokenSimilar(gt, tt));
    }
    gMatched += best;
  }

  const recallTarget = tMatched / tTokens.length;
  const precisionGuess = gMatched / gTokens.length;

  // If guess matches a strong core keyword of a 1-2 word answer, allow high score
  if (tTokens.length === 1 && recallTarget >= 0.85 && gTokens.length <= 3) {
    return 0.86;
  }
  if (recallTarget === 1 && precisionGuess >= 0.5) {
    return 0.92;
  }

  // F1-like harmonic mean weighted slightly toward target recall
  if (recallTarget + precisionGuess === 0) return 0;
  const f1 = (2 * recallTarget * precisionGuess) / (recallTarget + precisionGuess);

  // Bonus if guess is a direct significant token of target (e.g. "lakers" -> "L.A. LAKERS", "snack" -> "get a snack")
  if (g.content.length === 1 && g.content[0].length >= 2 && tTokens.includes(g.content[0])) {
    return Math.max(f1, 0.78);
  }

  return f1;
}

function expandTargetVariants(targetStr) {
  const raw = String(targetStr || '').trim();
  const out = new Set([raw]);
  const noParen = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (noParen) out.add(noParen);
  if (raw.includes('/')) {
    const parts = raw.split('/').map(p => p.trim()).filter(Boolean);
    for (const p of parts) out.add(p);
    // Also handle "HOT OUTFIT/LINGERIE" or "RED/BLUE SHIRT"
    if (parts.length === 2) {
      const w0 = parts[0].split(/\s+/);
      const w1 = parts[1].split(/\s+/);
      if (w0.length === 1 && w1.length > 1) out.add(`${w0[0]} ${w1.slice(1).join(' ')}`);
      if (w0.length > 1 && w1.length === 1) out.add(`${w0.slice(0, -1).join(' ')} ${w1[0]}`);
    }
  }
  return [...out];
}

function scorePair(guessStr, targetStr) {
  let best = 0;
  for (const variant of expandTargetVariants(targetStr)) {
    const sc = scoreSinglePair(guessStr, variant);
    if (sc > best) best = sc;
    if (best >= 0.99) break;
  }
  return best;
}

/**
 * Matches a player's guess against a round's answers.
 * @param {string} guess
 * @param {Array<[string, number]>} answers
 * @param {number[]} revealedIndices
 * @returns {{ status: 'match'|'duplicate'|'miss', index?: number, answer?: string, points?: number, score?: number }}
 */
function matchAnswer(guess, answers, revealedIndices = []) {
  const trimmed = String(guess || '').trim();
  if (!trimmed || trimmed.length < 2) {
    return { status: 'miss' };
  }

  const THRESHOLD = 0.68;
  let bestUnrevealed = null;
  let bestRevealed = null;

  for (let i = 0; i < answers.length; i++) {
    const [ansText, pts] = answers[i];
    const score = scorePair(trimmed, ansText);
    if (score >= THRESHOLD) {
      const isRev = revealedIndices.includes(i);
      if (isRev) {
        if (!bestRevealed || score > bestRevealed.score) {
          bestRevealed = { index: i, answer: ansText, points: Number(pts) || 0, score };
        }
      } else {
        if (!bestUnrevealed || score > bestUnrevealed.score) {
          bestUnrevealed = { index: i, answer: ansText, points: Number(pts) || 0, score };
        }
      }
    }
  }

  // Prefer exact/near-exact duplicate detection if the guess clearly matches an already-revealed tile
  if (bestRevealed && (!bestUnrevealed || bestRevealed.score >= bestUnrevealed.score + 0.08)) {
    return { status: 'duplicate', ...bestRevealed };
  }
  if (bestUnrevealed) {
    return { status: 'match', ...bestUnrevealed };
  }
  if (bestRevealed) {
    return { status: 'duplicate', ...bestRevealed };
  }
  return { status: 'miss' };
}

module.exports = {
  matchAnswer,
  scorePair,
  normalizeRaw
};
