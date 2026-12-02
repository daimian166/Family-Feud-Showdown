'use strict';

// Curated Giphy reaction GIFs (fallback when GIPHY_API_KEY is not configured)
const CURATED_GIFS = [
  { id: '3o7TKF1fSIs1R19B8k', title: 'Steve Harvey Shocked', tags: ['steve', 'harvey', 'shocked', 'feud', 'what', 'omg', 'reaction'] },
  { id: 'd3mlE7uhX8KFgEmY', title: 'Roll Safe Smart Thinking', tags: ['think', 'thinking', 'smart', 'brain', 'idea', 'plan', 'steal'] },
  { id: 'a5viI92PAF89q', title: 'Batman Thinking', tags: ['think', 'thinking', 'hmm', 'plan', 'idea', 'wait'] },
  { id: '3o7btPCcdNniyf0ArS', title: 'Math Calculating', tags: ['math', 'thinking', 'confused', 'plan', 'calculate', 'idea'] },
  { id: 'xT0xeJpnrWC4XWblEk', title: 'Mind Blown', tags: ['mind', 'blown', 'wow', 'omg', 'smart', 'genius'] },
  { id: '3ohzdIuqJoo8QdKlnW', title: 'YES Lets Go', tags: ['yes', 'lets go', 'hype', 'win', 'celebrate', 'excited'] },
  { id: 'l0MYt5jPR6QX5pnqM', title: 'Party Dance Celebration', tags: ['dance', 'party', 'win', 'celebrate', 'hype', 'yes'] },
  { id: '3o7abKhOpu0NwenH3O', title: 'SpongeBob Thumbs Up', tags: ['yes', 'good', 'thumbs up', 'ok', 'agree', 'nice'] },
  { id: '3o6Zt4HU9uwXmXSAuI', title: 'Laughing Hysterically', tags: ['laugh', 'lol', 'funny', 'haha', 'lmao'] },
  { id: '10JhviFuU2gWD6', title: 'Chris Evans Laughing', tags: ['laugh', 'lol', 'funny', 'haha', 'lmao'] },
  { id: '3o7TKwmnDgQb5jemjK', title: 'No Way Shake Head', tags: ['no', 'nope', 'nah', 'stop', 'bad', 'wrong'] },
  { id: 'ToMjGpOjkiKHSYJa1uo', title: 'Michael Scott No', tags: ['no', 'nope', 'panic', 'omg', 'fail', 'wrong'] },
  { id: '3xz2BLBOt13X9AgjEA', title: 'Batman Facepalm', tags: ['facepalm', 'fail', 'bruh', 'wrong', 'strike', 'sigh'] },
  { id: 'l3q2K5jinAlChoCLS', title: 'Blinking Guy Confused', tags: ['what', 'confused', 'huh', 'blink', 'bruh', 'reaction'] },
  { id: '5GoVLqeAOo6PK', title: 'Excited Jonah Hill', tags: ['excited', 'hype', 'omg', 'yes', 'steal', 'ready'] },
  { id: 'tXL4FHPSnVJ0A', title: 'Waiting Impatiently', tags: ['wait', 'waiting', 'hurry', 'clock', 'bored', 'slow'] },
  { id: 'pUeXcg80cO8I8', title: 'MJ Eating Popcorn', tags: ['popcorn', 'watch', 'drama', 'waiting', 'steal', 'ready'] },
  { id: 'l0HlBO7eyXzSZkJri', title: 'Sneaky Plotting', tags: ['steal', 'sneaky', 'plan', 'evil', 'plot', 'rub hands'] },
  { id: '3oEjI6SIIHBdRxXI40', title: 'Loading Brain', tags: ['loading', 'wait', 'thinking', 'stuck', 'slow'] },
  { id: '26u4cqiYI30juCOGY', title: 'Trophy Winner', tags: ['win', 'winner', 'champion', 'gold', 'celebrate'] },
  { id: 'Lopx9eUi34rbq', title: 'Elmo Fire Chaos', tags: ['fire', 'chaos', 'hot', 'lit', 'unhinged', 'spicy'] },
  { id: '15BuyagtKucHm', title: 'Mic Drop', tags: ['mic', 'drop', 'boom', 'win', 'done', 'savage'] },
  { id: 'l4FATJpd4LWgeruTK', title: 'Sweating Nervous', tags: ['nervous', 'sweat', 'stress', 'panic', 'steal', 'pressure'] },
  { id: '3o72FcJmLzIdYJdmDe', title: 'Applause Clapping', tags: ['clap', 'applause', 'nice', 'good', 'bravo', 'win'] }
].map(g => ({
  id: g.id,
  title: g.title,
  tags: g.tags,
  previewUrl: `https://media.giphy.com/media/${g.id}/200w.gif`,
  url: `https://media.giphy.com/media/${g.id}/giphy.gif`
}));

function sanitizeGifUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 600) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'https:') return '';
  // Only allow GIPHY's own media CDN hosts
  if (!/^(media[0-9]*|i)\.giphy\.com$/i.test(u.hostname)) return '';
  if (!/^\/media\/[A-Za-z0-9._\/-]+\.(gif|webp)$/i.test(u.pathname)) return '';
  // Drop tracking query params; return a clean canonical URL
  return `https://${u.hostname}${u.pathname}`;
}

function searchCuratedGifs(query, limit = 48) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return CURATED_GIFS.slice(0, limit);
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = CURATED_GIFS.map(g => {
    const hay = `${g.title.toLowerCase()} ${g.tags.join(' ')}`;
    let score = 0;
    for (const t of terms) {
      if (g.tags.includes(t)) score += 3;
      else if (hay.includes(t)) score += 1;
    }
    return { g, score };
  }).sort((a, b) => b.score - a.score);
  // Best matches first, then the rest of the pack so the grid is never sparse
  return scored.map(x => x.g).slice(0, limit);
}

async function fetchGiphyGifs(query, apiKey, limit = 48) {
  const q = String(query || '').trim();
  const key = String(apiKey || '').trim();
  if (key && typeof fetch === 'function') {
    try {
      const endpoint = q
        ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&limit=${limit}&rating=pg-13&lang=en`
        : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(key)}&limit=${limit}&rating=pg-13`;
      const resp = await fetch(endpoint, { headers: { Accept: 'application/json' } });
      if (resp.ok) {
        const json = await resp.json();
        const list = Array.isArray(json.data) ? json.data : [];
        const mapped = list
          .map(item => {
            const previewUrl = sanitizeGifUrl(item?.images?.fixed_width_small?.url || item?.images?.fixed_width?.url);
            const url = sanitizeGifUrl(item?.images?.fixed_width?.url || item?.images?.downsized?.url || item?.images?.original?.url);
            if (!url) return null;
            return {
              id: String(item.id || ''),
              title: String(item.title || 'GIF').slice(0, 60),
              previewUrl: previewUrl || url,
              url
            };
          })
          .filter(Boolean);
        if (mapped.length) {
          return { source: 'giphy', gifs: mapped };
        }
      }
    } catch {
      // Fall back to curated pack
    }
  }
  return {
    source: 'curated',
    gifs: searchCuratedGifs(q, limit).map(({ id, title, previewUrl, url }) => ({ id, title, previewUrl, url }))
  };
}

module.exports = {
  CURATED_GIFS,
  sanitizeGifUrl,
  searchCuratedGifs,
  fetchGiphyGifs
};
