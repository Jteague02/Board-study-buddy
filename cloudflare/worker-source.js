// Board Study Buddy: one Cloudflare Worker that serves the study page and grades answers with Google Gemini.
//
// This is the source. Don't paste this file into Cloudflare: paste cloudflare/worker.js,
// which build.mjs makes by putting index.html into the PAGE line below.
//
// Addresses:
//   GET  /         the study page
//   POST /grade    grade an answer (body: {"prompt": "..."}); POST / also works
//   GET  /status   shows whether the Gemini key is set
//
// Settings (Worker > Settings > Variables and Secrets):
//   GEMINI_KEY       required, type Secret: your Gemini key
//   GEMINI_MODEL     optional: a model name to always use (leave unset to pick automatically)
//   ALLOWED_ORIGINS  optional: other sites allowed to use the grader, comma-separated
//                    (default: https://jteague02.github.io). This Worker's own page is always allowed.

const PAGE = "__PAGE_HTML__";

const DEFAULT_ORIGINS = ["https://jteague02.github.io"];
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash"];
const GEMINI = "https://generativelanguage.googleapis.com/v1beta";
const MAX_PROMPT = 8000;      // characters; the app's longest prompt is well under this
const MAX_OUTPUT = 1024;      // tokens per answer

let workingModel = null;      // remembered between requests while this Worker stays warm

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // The study page
    if ((request.method === "GET" || request.method === "HEAD") && (path === "/" || path === "/index.html")) {
      return new Response(request.method === "HEAD" ? null : PAGE, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
          "x-robots-tag": "noindex, nofollow",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer"
        }
      });
    }

    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS.join(","))
      .split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean);
    allowed.push(url.origin);
    const okOrigin = allowed.includes(origin);
    const cors = okOrigin ? {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    } : { "Vary": "Origin" };
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    if (request.method === "GET" && path === "/status") return reply({ ok: true, service: "Board Study Buddy grader", keySet: !!env.GEMINI_KEY });
    if (request.method !== "POST" || (path !== "/grade" && path !== "/")) return reply({ error: "Not found." }, 404);
    if (!okOrigin) return reply({ error: "This site isn't allowed to use this grader.", code: "forbidden" }, 403);
    if (!env.GEMINI_KEY) return reply({ error: "The grader has no Gemini key yet. Add a secret named GEMINI_KEY.", code: "no_key" }, 500);

    let prompt = "";
    try { prompt = String((await request.json()).prompt || ""); } catch (e) {}
    if (!prompt.trim()) return reply({ error: "Send JSON like {\"prompt\": \"...\"}.", code: "bad_request" }, 400);
    if (prompt.length > MAX_PROMPT) return reply({ error: "That request is too long.", code: "too_long" }, 413);

    const key = env.GEMINI_KEY.trim();
    const set = (env.GEMINI_MODEL || "").trim();
    let models;
    if (set) models = [set];
    else {
      models = await listModels(key).catch(() => []);
      if (!models.length) models = FALLBACK_MODELS;
      if (workingModel) models = [workingModel, ...models.filter(m => m !== workingModel)];
    }

    let last = { status: 502, error: "No Gemini model answered." };
    for (const model of models.slice(0, 5)) {
      const r = await ask(key, model, prompt);
      if (r.text) { workingModel = model; return reply({ text: r.text, model }); }
      last = r;
      if (r.keyProblem) break;   // bad key: no point trying other models
    }
    if (last.keyProblem) return reply({ error: "Google didn't accept the Gemini key.", code: "bad_key" }, 502);
    if (last.status === 429) return reply({ error: "The grader is at its free limit right now.", code: "rate_limited" }, 429);
    return reply({ error: last.error || "Gemini returned an error.", code: "upstream" }, 502);
  }
};

async function listModels(key) {
  const r = await fetch(GEMINI + "/models?pageSize=200", { headers: { "x-goog-api-key": key } });
  if (!r.ok) return [];
  const j = await r.json();
  const ids = (j.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map(m => String(m.name || "").replace(/^models\//, ""))
    .filter(id => /^gemini-[\d.]+-flash(-lite)?$/.test(id));
  const ver = id => parseFloat(id.split("-")[1]) || 0;
  const lite = ids.filter(id => id.endsWith("-lite")).sort((a, b) => ver(b) - ver(a));
  const flash = ids.filter(id => !id.endsWith("-lite")).sort((a, b) => ver(b) - ver(a));
  return [...lite, ...flash];
}

async function ask(key, model, prompt) {
  let r;
  try {
    r = await fetch(GEMINI + "/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: MAX_OUTPUT }
      })
    });
  } catch (e) {
    return { status: 502, error: "Couldn't reach Google." };
  }
  let body = null;
  try { body = await r.json(); } catch (e) {}
  if (!r.ok) {
    const msg = body && body.error && body.error.message || ("Gemini error " + r.status);
    return { status: r.status, error: msg, keyProblem: (r.status === 400 || r.status === 403) && /api key/i.test(msg) };
  }
  const parts = body && body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts || [];
  const text = parts.filter(p => p && !p.thought && typeof p.text === "string").map(p => p.text).join("");
  return text.trim() ? { text } : { status: 502, error: "Gemini sent an empty answer." };
}
