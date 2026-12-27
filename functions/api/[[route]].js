const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const okName = (x) => typeof x === "string" && /^[A-Za-z0-9_\-]{1,80}$/.test(x);
const stamp = () => String(Date.now()) + Math.random().toString(36).slice(2, 6);
let ready = false;

export async function onRequest({ request, env }) {
  const pw = env.APP_PASSWORD;
  if (!pw) return J({ error: "APP_PASSWORD tanımlı değil" }, 500);
  if (request.headers.get("x-app-key") !== pw) return J({ error: "auth" }, 401);
  if (!env.DB) return J({ error: "DB bağlı değil" }, 500);

  const url = new URL(request.url);
  const act = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");

  try {
    if (!ready) {
      await env.DB.batch([
        env.DB.prepare("CREATE TABLE IF NOT EXISTS docs (c TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (c, id))"),
        env.DB.prepare("CREATE TABLE IF NOT EXISTS vers (c TEXT PRIMARY KEY, v TEXT NOT NULL)"),
      ]);
      ready = true;
    }
    const bump = (c) => env.DB.prepare("INSERT INTO vers (c, v) VALUES (?, ?) ON CONFLICT(c) DO UPDATE SET v = excluded.v").bind(c, stamp());

    if (act === "ping") return J({ ok: true });

    if (act === "ver") {
      const c = url.searchParams.get("c");
      if (!okName(c)) return J({ error: "bad" }, 400);
      const r = await env.DB.prepare("SELECT v FROM vers WHERE c = ?").bind(c).first();
      return J({ v: r ? r.v : "0" });
    }

    if (act === "list") {
      const c = url.searchParams.get("c");
      if (!okName(c)) return J({ error: "bad" }, 400);
      const rows = await env.DB.prepare("SELECT doc FROM docs WHERE c = ?").bind(c).all();
      const v = await env.DB.prepare("SELECT v FROM vers WHERE c = ?").bind(c).first();
      const docs = (rows.results || []).map((r) => { try { return JSON.parse(r.doc); } catch (e) { return null; } }).filter(Boolean);
      return J({ docs, v: v ? v.v : "0" });
    }

    if (act === "set" && request.method === "POST") {
      const { c, id, doc } = await request.json();
      if (!okName(c) || !okName(id) || typeof doc !== "object" || !doc) return J({ error: "bad" }, 400);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO docs (c, id, doc) VALUES (?, ?, ?) ON CONFLICT(c, id) DO UPDATE SET doc = excluded.doc").bind(c, id, JSON.stringify(doc)),
        bump(c),
      ]);
      return J({ ok: true });
    }

    if (act === "del" && request.method === "POST") {
      const { c, id } = await request.json();
      if (!okName(c) || !okName(id)) return J({ error: "bad" }, 400);
      await env.DB.batch([env.DB.prepare("DELETE FROM docs WHERE c = ? AND id = ?").bind(c, id), bump(c)]);
      return J({ ok: true });
    }

    if (act === "ai" && request.method === "POST") {
      const key = env.ANTHROPIC_API_KEY;
      if (!key) return J({ error: "ANTHROPIC_API_KEY tanımlı değil" }, 500);
      const body = await request.json();
      const payload = {
        model: env.AI_MODEL || "claude-sonnet-5-5",
        max_tokens: Math.min(Number(body.max_tokens) || 2000, 4000),
        messages: body.messages,
        stream: true,
      };
      if (body.tools && body.tools.length) payload.tools = body.tools;
      const up = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(payload),
      });
      if (!up.ok) {
        const t = await up.text();
        return J({ error: "ai", status: up.status, detail: t.slice(0, 300) }, up.status === 429 ? 429 : 502);
      }
      return new Response(up.body, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
    }

    return J({ error: "yok" }, 404);
  } catch (e) {
    return J({ error: "sunucu", detail: String((e && e.message) || e).slice(0, 200) }, 500);
  }
}
