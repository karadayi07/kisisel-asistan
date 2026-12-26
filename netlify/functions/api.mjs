import { getStore } from "@netlify/blobs";

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const okName = (x) => typeof x === "string" && /^[A-Za-z0-9_\-]{1,80}$/.test(x);

export default async (req) => {
  const pw = process.env.APP_PASSWORD;
  if (!pw) return J({ error: "APP_PASSWORD tanımlı değil" }, 500);
  if (req.headers.get("x-app-key") !== pw) return J({ error: "auth" }, 401);

  const url = new URL(req.url);
  const act = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const store = getStore({ name: "asistan", consistency: "strong" });

  try {
    if (act === "ping") return J({ ok: true });

    if (act === "ver") {
      const c = url.searchParams.get("c");
      if (!okName(c)) return J({ error: "bad" }, 400);
      const v = await store.get("ver__" + c);
      return J({ v: v || "0" });
    }

    if (act === "list") {
      const c = url.searchParams.get("c");
      if (!okName(c)) return J({ error: "bad" }, 400);
      const { blobs } = await store.list({ prefix: "doc__" + c + "__" });
      const docs = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" }).catch(() => null)))).filter(Boolean);
      const v = (await store.get("ver__" + c)) || "0";
      return J({ docs, v });
    }

    if (act === "set" && req.method === "POST") {
      const { c, id, doc } = await req.json();
      if (!okName(c) || !okName(id) || typeof doc !== "object" || !doc) return J({ error: "bad" }, 400);
      await store.setJSON("doc__" + c + "__" + id, doc);
      await store.set("ver__" + c, String(Date.now()) + Math.random().toString(36).slice(2, 6));
      return J({ ok: true });
    }

    if (act === "del" && req.method === "POST") {
      const { c, id } = await req.json();
      if (!okName(c) || !okName(id)) return J({ error: "bad" }, 400);
      await store.delete("doc__" + c + "__" + id);
      await store.set("ver__" + c, String(Date.now()) + Math.random().toString(36).slice(2, 6));
      return J({ ok: true });
    }

    if (act === "ai" && req.method === "POST") {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) return J({ error: "ANTHROPIC_API_KEY tanımlı değil" }, 500);
      const body = await req.json();
      const payload = {
        model: process.env.AI_MODEL || "claude-sonnet-5-5",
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
    return J({ error: "sunucu", detail: String(e && e.message || e).slice(0, 200) }, 500);
  }
};

export const config = { path: "/api/*" };
