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

module.exports = {
  FAST_MONEY_SETS,
  scoreFastMoneyGuess,
  isFastMoneyDuplicate
};

