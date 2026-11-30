/**
 * 阅读填空 · 云端题库（同源，代理 Supabase，避免把 anon key 暴露到页面里）
 *   GET  /api/cloze   读取整份题库文档
 *   POST /api/cloze   覆盖保存整份题库文档（{ data, updatedAt }）
 *
 * 数据表：public.cloze_library（id 固定为 'main'，data 为 jsonb）
 * 在 Vercel 上作为 Serverless Function 运行；本地开发由 vite.config.ts 的同名中间件代理。
 * 注意：本文件保持自包含（不 import 其它 api 文件），否则 Vercel 会 FUNCTION_INVOCATION_FAILED。
 */
import type { IncomingMessage, ServerResponse } from "node:http";

function supabaseUrl(): string {
  const raw = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
  return raw.trim().replace(/\/+$/, "").replace(/\/rest\/v1$/i, "").replace(/\/+$/, "");
}
function supabaseKey(): string {
  return (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "").trim();
}

function headers(extra?: Record<string, string>): Record<string, string> {
  const key = supabaseKey();
  return {
    apikey: key,
    Authorization: "Bearer " + key,
    ...extra,
  };
}

function readBody(req: IncomingMessage & { body?: unknown }): Promise<string> {
  const parsed = (req as { body?: unknown }).body;
  if (parsed && typeof parsed === "object") return Promise.resolve(JSON.stringify(parsed));
  if (typeof parsed === "string") return Promise.resolve(parsed);
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", () => resolve(""));
  });
}

function send(res: ServerResponse, code: number, payload: unknown) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  let stage = "init";
  const base = supabaseUrl();
  const key = supabaseKey();
  res.setHeader("Cache-Control", "no-store");
  if (!base || !key) {
    send(res, 200, { ok: false, enabled: false, data: null });
    return;
  }
  const table = base + "/rest/v1/cloze_library";
  const method = (req.method || "GET").toUpperCase();

  try {
    if (method === "GET") {
      const r = await fetch(
        table + "?id=eq.main&select=data,updated_at&limit=1",
        { headers: headers() },
      );
      if (!r.ok) throw new Error("upstream " + r.status);
      const rows = (await r.json()) as Array<{ data: unknown; updated_at: number | null }>;
      const row = rows[0];
      send(res, 200, {
        ok: true,
        enabled: true,
        data: row ? row.data : null,
        updatedAt: row ? row.updated_at || 0 : 0,
      });
      return;
    }

    if (method === "POST") {
      stage = "read-body";
      let payload: { data?: unknown; updatedAt?: unknown } = {};
      try {
        const raw = await readBody(req);
        /* 题库文档可能较大，限制 4MB，避免异常请求 */
        if (raw.length > 4 * 1024 * 1024) throw new Error("payload too large");
        payload = JSON.parse(raw) || {};
      } catch {
        throw new Error("bad json");
      }
      stage = "validate";
      const data = payload.data;
      if (!data || typeof data !== "object") {
        send(res, 400, { ok: false, error: "data required" });
        return;
      }
      const row = {
        id: "main",
        data,
        updated_at: Number(payload.updatedAt) || Date.now(),
      };
      stage = "upsert";
      const r = await fetch(table, {
        method: "POST",
        headers: headers({
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        }),
        body: JSON.stringify(row),
      });
      if (!r.ok) {
        stage = "upsert-" + r.status + "-" + (await r.text()).slice(0, 200);
        throw new Error("upstream " + r.status);
      }
      send(res, 200, { ok: true });
      return;
    }

    send(res, 405, { ok: false, error: "method not allowed" });
  } catch (e) {
    send(res, 502, { ok: false, error: "cloud unavailable", stage, detail: (e as Error).message });
  }
}
