/**
 * @file BMWeb beta report collector and remote-session signaling mailbox: a
 * Cloudflare Worker over KV. Reading reports needs the bearer token.
 *
 *   wrangler kv namespace create BETA   # id goes into wrangler.toml
 *   wrangler secret put TOKEN           # any long random string, for reading
 *   wrangler deploy
 *
 * Then in the app: Settings.set('betaEndpoint', 'https://<worker-url>/report')
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
};
const MAX_BYTES = 1_000_000; // a report with a full wire ring is ~50-200 KB

export default {
  /**
   * Route one request.
   * @param {Request} req
   * @param {{BETA: KVNamespace, TOKEN: string}} env - KV namespace and reader token
   * @returns {Promise<Response>}
   */
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    // remote-diagnostics signaling: pairs two browsers by code for WebRTC
    if (req.method === 'POST' && url.pathname.startsWith('/rtc/')) {
      const action = url.pathname.slice(5);
      let m;
      try {
        m = await req.json();
      } catch {
        return json({ error: 'not json' }, 400);
      }
      const code = String(m.code || '').toUpperCase();
      if (!/^[A-Z0-9]{6,12}$/.test(code))
        return json({ error: 'bad code' }, 400);
      const K = (k) => `rtc/${code}/${k}`;
      const TTL = { expirationTtl: 600 }; // 10 min; a session re-offers to refresh

      if (action === 'offer') {
        // a new offer starts a new round: clear the old answer and ICE
        await Promise.all(
          [K('answer'), K('ownerIce'), K('helperIce')].map((k) =>
            env.BETA.delete(k)
          )
        );
        await env.BETA.put(K('offer'), JSON.stringify(m.offer), TTL);
        return json({ ok: true });
      }
      if (action === 'answer') {
        if (!(await env.BETA.get(K('offer'))))
          return json({ error: 'no session' }, 404);
        // first answer wins
        if (await env.BETA.get(K('answer')))
          return json({ error: 'taken' }, 409);
        await env.BETA.put(K('answer'), JSON.stringify(m.answer), TTL);
        return json({ ok: true });
      }
      if (action === 'ice') {
        const side = m.from === 'owner' ? 'ownerIce' : 'helperIce';
        const cur = JSON.parse((await env.BETA.get(K(side))) || '[]');
        cur.push(m.candidate);
        await env.BETA.put(K(side), JSON.stringify(cur.slice(-40)), TTL);
        return json({ ok: true });
      }
      if (action === 'poll') {
        const want = m.want;
        if (want === 'offer') {
          const o = await env.BETA.get(K('offer'));
          return json({ offer: o ? JSON.parse(o) : null });
        }
        if (want === 'answer') {
          const a = await env.BETA.get(K('answer'));
          return json({ answer: a ? JSON.parse(a) : null });
        }
        if (want === 'ownerIce' || want === 'helperIce') {
          const c = await env.BETA.get(K(want));
          // read once
          if (c) await env.BETA.delete(K(want));
          return json({ ice: c ? JSON.parse(c) : [] });
        }
        return json({ error: 'bad want' }, 400);
      }
      return json({ error: 'unknown rtc action' }, 404);
    }

    if (req.method === 'POST' && url.pathname === '/report') {
      const len = Number(req.headers.get('content-length') || 0);
      if (len > MAX_BYTES) return json({ error: 'too large' }, 413);
      const text = await req.text();
      if (text.length > MAX_BYTES) return json({ error: 'too large' }, 413);
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return json({ error: 'not json' }, 400);
      }
      // a report must be a JSON object
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return json({ error: 'not a report' }, 400);
      const day = new Date().toISOString().slice(0, 10);
      const shelf = body.kind === 'feedback' ? 'f' : 'r';
      // letters, digits and dashes only, so no slash reaches the key
      const tester =
        String(body.tester || 'anon')
          .replace(/[^A-Za-z0-9-]/g, '')
          .slice(0, 16) || 'anon';
      const key =
        `${shelf}/${day}/${Date.now()}-` +
        `${tester}-` +
        `${crypto.randomUUID().slice(0, 8)}.json`;
      body._received = new Date().toISOString();
      body._country = req.headers.get('cf-ipcountry') || null;
      await env.BETA.put(key, JSON.stringify(body));
      return json({ ok: true, key });
    }

    // reading needs the token
    const auth = req.headers.get('authorization') || '';
    if (auth !== `Bearer ${env.TOKEN}`) {
      if (url.pathname === '/reports' || url.pathname === '/report') {
        return json({ error: 'unauthorized' }, 401);
      }
      return json({ error: 'not found' }, 404);
    }

    if (req.method === 'GET' && url.pathname === '/reports') {
      const list = await env.BETA.list({
        prefix: url.searchParams.get('prefix') || 'r/',
        cursor: url.searchParams.get('cursor') || undefined,
        limit: 200,
      });
      return json({
        keys: list.keys.map((k) => ({ key: k.name })),
        cursor: list.list_complete ? null : list.cursor,
      });
    }

    if (req.method === 'GET' && url.pathname === '/report') {
      const body = await env.BETA.get(url.searchParams.get('key') || '');
      if (body == null) return json({ error: 'not found' }, 404);
      return new Response(body, {
        headers: { 'content-type': 'application/json', ...CORS },
      });
    }

    return json({ error: 'not found' }, 404);
  },
};

/**
 * A JSON response with CORS headers.
 * @param {*} o
 * @param {number} [status=200]
 * @returns {Response}
 */
function json(o, status = 200) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { 'content-type': 'application/json', ...CORS },
  });
}
