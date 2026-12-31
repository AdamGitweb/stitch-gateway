const MCP = 'https://stitch.googleapis.com/mcp';

async function mcp(env, method, params) {
  const res = await fetch(MCP, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'X-Goog-Api-Key': env.STITCH_API_KEY
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: String(Date.now()), method, params })
  });
  const text = await res.text();
  const ct = res.headers.get('content-type') || '';
  let payload = null;
  if (ct.includes('text/event-stream')) {
    const lines = text.split('\n').filter(l => l.startsWith('data:'));
    const last = lines.length ? lines[lines.length - 1].slice(5).trim() : '';
    try { payload = JSON.parse(last); } catch (e) { payload = { raw: text }; }
  } else {
    try { payload = JSON.parse(text); } catch (e) { payload = { raw: text }; }
  }
  if (payload && payload.error) throw new Error(JSON.stringify(payload.error));
  const out = payload && payload.result;
  if (out && out.isError) {
    const msg = (out.content || []).map(c => c.text).filter(Boolean).join('\n');
    throw new Error(msg || 'stitch tool error');
  }
  let data = null;
  if (out && Array.isArray(out.content)) {
    const t = out.content.map(c => c.text).filter(Boolean).join('\n');
    try { data = JSON.parse(t); } catch (e) { data = { text: t }; }
  } else {
    data = out;
  }
  return { status: res.status, data };
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });

const ROUTES = ['POST /generate', 'GET /screens?projectId=', 'GET /file?name=', 'POST /mcp {name, arguments}'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = request.headers.get('X-Gateway-Token') || '';
    if (!env.GATEWAY_TOKEN || token !== env.GATEWAY_TOKEN) return json({ error: 'unauthorized' }, 401);

    try {
      if (request.method === 'POST' && url.pathname === '/generate') {
        const body = await request.json().catch(() => ({}));
        if (!body.prompt || typeof body.prompt !== 'string') return json({ error: 'prompt required' }, 400);

        let projectId = body.projectId ? String(body.projectId) : null;
        let created = null;
        if (!projectId) {
          const p = await mcp(env, 'tools/call', {
            name: 'create_project',
            arguments: { title: body.title || 'Lane generation ' + new Date().toISOString() }
          });
          created = p.data;
          const raw = p.data && (p.data.project || p.data);
          projectId =
            (raw && (raw.projectId || raw.id)) ||
            (raw && raw.name ? String(raw.name).split('/').pop() : null);
          if (!projectId) return json({ error: 'could not read a project id from create_project', created }, 502);
        }

        const args = {
          projectId,
          prompt: body.prompt,
          deviceType: body.deviceType || 'MOBILE'
        };
        if (body.modelId) args.modelId = body.modelId;
        if (body.designSystem) args.designSystem = body.designSystem;

        const g = await mcp(env, 'tools/call', { name: 'generate_screen_from_text', arguments: args });
        return json({ projectId, created, generation: g.data });
      }

      if (request.method === 'GET' && url.pathname === '/screens') {
        const projectId = url.searchParams.get('projectId');
        if (!projectId) return json({ error: 'projectId required' }, 400);
        const s = await mcp(env, 'tools/call', { name: 'list_screens', arguments: { projectId } });
        return json({ projectId, screens: s.data });
      }

      if (request.method === 'GET' && url.pathname === '/file') {
        const name = url.searchParams.get('name');
        if (!name) return json({ error: 'name required' }, 400);
        const f = await mcp(env, 'tools/call', { name: 'download_file', arguments: { name } });
        return json({ name, file: f.data });
      }

      if (request.method === 'POST' && url.pathname === '/mcp') {
        const body = await request.json().catch(() => null);
        if (!body || !body.name) return json({ error: 'body must be {"name": "...", "arguments": {...}}' }, 400);
        const r = await mcp(env, 'tools/call', { name: body.name, arguments: body.arguments || {} });
        return json({ tool: body.name, data: r.data });
      }

      return json({ error: 'not found', routes: ROUTES }, 404);
    } catch (e) {
      return json({ error: String((e && e.message) || e) }, 502);
    }
  }
};
