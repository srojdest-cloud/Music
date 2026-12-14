// Drift proxy for Cloudflare Workers (free plan is enough).
// Needed only if the browser is not allowed to call SoundCloud directly (CORS).
// It forwards requests to SoundCloud only — it is not an open proxy and stores nothing.
//
//   /token          → https://secure.soundcloud.com/oauth/token
//   /api/...        → https://api.soundcloud.com/...
//   /resolve?url=…  → follows a SoundCloud stream URL and returns {"url": "<signed CDN URL>"}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function forwardHeaders(req) {
  const h = new Headers();
  for (const k of ['Authorization', 'Content-Type', 'Accept']) {
    const v = req.headers.get(k);
    if (v) h.set(k, v);
  }
  return h;
}

export default {
  async fetch(req) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);

    if (url.pathname === '/resolve') {
      const target = url.searchParams.get('url') || '';
      if (!target.startsWith('https://api.soundcloud.com/')) return json({ error: 'bad url' }, 400);
      const r = await fetch(target, { headers: forwardHeaders(req), redirect: 'manual' });
      const loc = r.headers.get('Location');
      if (loc) return json({ url: new URL(loc, target).href });
      if ((r.headers.get('Content-Type') || '').includes('json')) {
        const j = await r.json();
        return json({ url: j.url || j.location || target });
      }
      return json({ url: target, status: r.status });
    }

    let target;
    if (url.pathname === '/token') target = 'https://secure.soundcloud.com/oauth/token';
    else if (url.pathname.startsWith('/api/')) target = 'https://api.soundcloud.com' + url.pathname.slice(4) + url.search;
    else return new Response('Drift proxy is running', { headers: CORS });

    const r = await fetch(target, {
      method: req.method,
      headers: forwardHeaders(req),
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
    });
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
    return new Response(r.body, { status: r.status, headers });
  },
};
