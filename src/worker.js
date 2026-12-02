import QRCode from 'qrcode/lib/core/qrcode.js';
import defaultDeckJson from '../survey_showdown_party_questions.json';
import gifsLib from '../lib/gifs.js';
import { GameRoom } from './game-room.js';

const { fetchGiphyGifs } = gifsLib;

export { GameRoom };

function renderQrSvg(text) {
  const qr = QRCode.create(String(text || 'http://localhost:3000/play'), {
    errorCorrectionLevel: 'M'
  });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const margin = 1;
  const dim = size + margin * 2;
  let path = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) {
        path += `M${x + margin},${y + margin}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${path}" fill="#091944"/></svg>`;
}

const HTML_ROUTES = {
  '/': '/tv.html',
  '/tv': '/tv.html',
  '/play': '/play.html',
  '/join': '/play.html',
  '/host': '/host.html',
  '/test': '/test.html'
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/healthz') {
      return Response.json(
        { ok: true, runtime: 'cloudflare-workers' },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (pathname === '/api/network') {
      return Response.json({
        port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        lanUrls: [url.origin],
        requestOrigin: url.origin
      });
    }

    if (pathname === '/api/questions') {
      return Response.json(defaultDeckJson, {
        headers: { 'Cache-Control': 'public, max-age=300' }
      });
    }

    if (pathname === '/api/gifs') {
      const q = url.searchParams.get('q') || '';
      const data = await fetchGiphyGifs(q, env.GIPHY_API_KEY || '', 48);
      return Response.json(data, {
        headers: { 'Cache-Control': 'public, max-age=120' }
      });
    }

    if (pathname === '/api/qr') {
      const text = url.searchParams.get('text') || `${url.origin}/play`;
      try {
        const svg = renderQrSvg(text);
        return new Response(svg, {
          status: 200,
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      } catch (err) {
        console.error(JSON.stringify({ message: 'qr_error', error: String(err) }));
        return new Response('QR error', { status: 500 });
      }
    }

    const roomMetaMatch = pathname.match(/^\/api\/room\/([A-Z]{4})$/i);
    if (roomMetaMatch) {
      const code = roomMetaMatch[1].toUpperCase();
      const stub = env.GAME_ROOMS.getByName(code);
      return stub.fetch(new Request(`https://room.internal/meta?code=${code}`, { method: 'GET' }));
    }

    const photoMatch = pathname.match(/^\/api\/photo\/([A-Z]{4})\/([a-z0-9_-]+)$/i);
    if (photoMatch) {
      const code = photoMatch[1].toUpperCase();
      const playerId = photoMatch[2];
      const stub = env.GAME_ROOMS.getByName(code);
      return stub.fetch(new Request(`https://room.internal/photo/${playerId}?code=${code}`, { method: 'GET' }));
    }

    const wsMatch = pathname.match(/^\/ws\/([A-Z]{4})$/i);
    if (wsMatch || request.headers.get('Upgrade') === 'websocket') {
      const rawCode = wsMatch ? wsMatch[1] : url.searchParams.get('room') || 'SHOW';
      const code = rawCode.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'SHOW';
      const stub = env.GAME_ROOMS.getByName(code);
      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = '/ws';
      forwardUrl.searchParams.set('code', code);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Rewrite clean page routes to static HTML assets with no-store headers
    const mappedHtml = HTML_ROUTES[pathname];
    if (mappedHtml) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = mappedHtml;
      const resp = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method, headers: request.headers }));
      const out = new Response(resp.body, resp);
      out.headers.set('Cache-Control', 'no-store');
      return out;
    }

    // All other static assets (/audio.js, /sounds/*.mp3, etc.)
    return env.ASSETS.fetch(request);
  }
};
