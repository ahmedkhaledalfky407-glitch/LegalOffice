// LegalOffice application server (zero-dependency, Node >= 18).
//
// - Serves the production bundle from dist/ with dist/app.html as the SPA
//   entry (the committed dist/index.html is a redirect page and is not used).
// - Serves the standalone AI assistant page at /assistant.
// - AI assistant chat backend, configured purely through environment variables:
//     AI_PROVIDER  'local' (default) or 'openai'
//   Local mode (default): self-hosted open-source models served by Ollama
//   on this same machine — inference is fully local, no external API is
//   called and no API key is involved:
//     OLLAMA_URL   (default: http://127.0.0.1:11434) — must be loopback or a
//                  private-network address unless AI_ALLOW_REMOTE_OLLAMA=1.
//     AI_MODEL     default model (default: first entry of AI_MODELS)
//     AI_MODELS    comma-separated allowlist of selectable local models
//                  (default: qwen2.5:7b-instruct-q4_K_M,qwen3.5:9b,iKhalid/ALLaM:7b-q4_K_M)
//                  The default is Qwen2.5-7B: it is the strongest model that
//                  loads and answers reliably within this host's ~6 GB RAM
//                  cap (verified end-to-end — see AI_TEST_RESULTS.md round 3).
//                  Qwen3.5-9B is stronger on paper but its ~5.4 GB model
//                  buffer does not fit this host; on an 8 GB+ host, set
//                  AI_MODEL=qwen3.5:9b to make it the default instead.
//                  A chat request may pass {"model": "<name>"} to pick any
//                  allowlisted model that is actually installed in Ollama.
//   OpenAI-compatible mode (only when AI_PROVIDER=openai) — external calls
//   happen ONLY in this explicitly configured mode:
//     AI_API_KEY   (required to enable the assistant)
//     AI_BASE_URL  (default: https://api.openai.com/v1)
//     AI_MODEL     (default: gpt-4o-mini)
//
// - Protection of the AI surface (see DEPLOY.md, "الحماية والخصوصية"):
//     AI_API_TOKEN            when set, /api/ai/* requires the header
//                             "x-ai-token: <token>" (or Authorization: Bearer).
//                             The token is read from the environment only and
//                             is never logged or sent anywhere.
//     AI_RATE_LIMIT_PER_MIN   chat requests per IP per minute (default 20)
//     AI_STATUS_LIMIT_PER_MIN status requests per IP per minute (default 60)
//     AI_MAX_CONCURRENT       simultaneous generations (default 1; the host
//                             is CPU-only, this also protects RAM)
//     AI_MAX_BODY_BYTES       max chat request body (default 262144)
//     AI_ALLOWED_ORIGINS      comma-separated CORS allowlist for /api/ai/*;
//                             empty (default) = same-origin only, no CORS.
//   Privacy: user message content is NEVER written to any log. The server
//   logs only model name, response status and duration for AI requests.
//
// When the selected backend is unavailable the assistant reports a graceful
// Arabic "not configured" state. No key or token is ever hardcoded.
//
// Run:  npm start        (or: node server/app-server.mjs)
// Port: PORT env var, default 8080.

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = join(root, 'dist');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

// Minimal .env loader (only fills variables that are not already set).
try {
  const envPath = join(root, '.env');
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  }
} catch { /* .env is optional */ }

const AI_PROVIDER = (process.env.AI_PROVIDER || 'local').toLowerCase();
const AI_API_KEY = process.env.AI_API_KEY || '';
const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const AI_BASE_URL = AI_PROVIDER === 'local'
  ? `${OLLAMA_URL}/v1`
  : (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

// --- Multi-model configuration (local mode) ---------------------------------
// The default model is the strongest one verified for Egyptian-law Arabic on
// this host (see server/AI_TEST_RESULTS.md). The allowlist is what a chat
// request may select from; a model is usable only if Ollama reports it as
// installed. The previous model stays installed and selectable.
const DEFAULT_LOCAL_MODELS = 'qwen2.5:7b-instruct-q4_K_M,qwen3.5:9b,iKhalid/ALLaM:7b-q4_K_M';
const AI_MODELS = (process.env.AI_MODELS || DEFAULT_LOCAL_MODELS)
  .split(',').map((s) => s.trim()).filter(Boolean);
const AI_MODEL = process.env.AI_MODEL
  || (AI_PROVIDER === 'local' ? (AI_MODELS[0] || 'qwen2.5:7b-instruct-q4_K_M') : 'gpt-4o-mini');
// In local mode no key is needed: Ollama serves the models on this machine.
const AI_CONFIGURED = AI_PROVIDER === 'local' ? true : Boolean(AI_API_KEY);

// Local-mode guard: inference must stay on this machine (or its private
// network). A public Ollama endpoint would silently send user text off-box,
// so it is refused unless explicitly allowed by the operator.
function ollamaHostIsLocal() {
  let host = '';
  try { host = new URL(OLLAMA_URL).hostname.toLowerCase(); } catch { return false; }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const a = Number(m[1]); const b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
const OLLAMA_LOCAL_OK = AI_PROVIDER !== 'local'
  || ollamaHostIsLocal()
  || process.env.AI_ALLOW_REMOTE_OLLAMA === '1';
if (!OLLAMA_LOCAL_OK) {
  console.error('Refusing remote OLLAMA_URL in local mode (privacy guard). Set AI_ALLOW_REMOTE_OLLAMA=1 to override.');
}

// --- Protection configuration ------------------------------------------------
const AI_API_TOKEN = process.env.AI_API_TOKEN || '';
const RATE_CHAT = Math.max(1, Number(process.env.AI_RATE_LIMIT_PER_MIN || 20));
const RATE_STATUS = Math.max(1, Number(process.env.AI_STATUS_LIMIT_PER_MIN || 60));
const MAX_CONCURRENT = Math.max(1, Number(process.env.AI_MAX_CONCURRENT || 1));
const MAX_BODY_BYTES = Math.max(1024, Number(process.env.AI_MAX_BODY_BYTES || 262144));
const ALLOWED_ORIGINS = (process.env.AI_ALLOWED_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

function tokenOk(req) {
  if (!AI_API_TOKEN) return true;
  const presented = req.headers['x-ai-token']
    || (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7) : '');
  if (!presented || typeof presented !== 'string') return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(AI_API_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Sliding-window rate limiter (per client IP, in-memory).
const rateBuckets = new Map();
function rateOk(key, limit) {
  const now = Date.now();
  const arr = (rateBuckets.get(key) || []).filter((t) => now - t < 60000);
  if (arr.length >= limit) { rateBuckets.set(key, arr); return false; }
  arr.push(now);
  rateBuckets.set(key, arr);
  return true;
}
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

let aiInFlight = 0;

async function ollamaInstalledModels() {
  const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) return null;
  const data = await r.json().catch(() => null);
  return (data?.models || []).map((m) => m.name);
}

async function aiStatus() {
  if (AI_PROVIDER !== 'local') {
    return {
      configured: Boolean(AI_API_KEY),
      model: AI_API_KEY ? AI_MODEL : null,
      provider: AI_PROVIDER,
      authRequired: Boolean(AI_API_TOKEN),
    };
  }
  if (!OLLAMA_LOCAL_OK) return { configured: false, model: null, provider: 'local', authRequired: Boolean(AI_API_TOKEN) };
  try {
    const names = await ollamaInstalledModels();
    if (!names) return { configured: false, model: null, provider: 'local', authRequired: Boolean(AI_API_TOKEN) };
    const models = AI_MODELS.map((name) => ({
      name,
      installed: names.some((n) => n === name || n.startsWith(name.split(':')[0] + ':')),
      default: name === AI_MODEL,
    }));
    const def = models.find((m) => m.default && m.installed) || models.find((m) => m.installed);
    return {
      configured: Boolean(def),
      model: def ? def.name : null,
      provider: 'local',
      models,
      availableModels: names,
      authRequired: Boolean(AI_API_TOKEN),
    };
  } catch {
    return { configured: false, model: null, provider: 'local', authRequired: Boolean(AI_API_TOKEN) };
  }
}
const AI_SYSTEM_PROMPT = [
  'أنت مساعد ذكي داخل نظام إدارة مكتب محاماة مصري. تساعد المحامي في صياغة المذكرات وتلخيص القضايا وتنظيم المواعيد والإجابة عن الأسئلة القانونية العامة. أجب بالعربية الفصحى الواضحة، وكن دقيقاً ومختصراً، ونبّه دائماً إلى أن إجاباتك استرشادية ولا تغني عن المراجعة القانونية المتخصصة.',
  'قواعد صارمة للدقة: لا تخترع أبداً أرقام مواد أو مدداً أو مبالغ لا تتيقّن منها. إذا لم تكن متيقناً من رقم مادة أو نص قانوني، صرّح بذلك بوضوح واكتفِ بشرح القاعدة العامة دون نسبة ملفّقة. لا تخلط بين القوانين أو الدول.',
  'حقائق قانونية مصرية موثّقة (اعتمد عليها حرفياً عند صلتها بالسؤال):',
  '- التقادم العام للحقوق الشخصية في القانون المدني المصري (القانون رقم 131 لسنة 1948): خمس عشرة سنة طبقاً للمادة 374.',
  '- دعوى التعويض عن العمل غير المشروع تتقادم بثلاث سنوات من يوم علم المضرور بالضرر وبالشخص المسؤول عنه، وبكل حال بخمس عشرة سنة من وقوع العمل غير المشروع (المادة 172 مدني).',
  '- الإجازة السنوية في قانون العمل رقم 12 لسنة 2003: 21 يوماً، وتزيد إلى 30 يوماً لمن أمضى عشر سنوات كاملة في الخدمة أو تجاوز سنه الخمسين. وقد صدر قانون عمل جديد رقم 14 لسنة 2025، فينبغي التنبيه إلى مراجعة أحكامه عند التطبيق على وقائع حديثة.',
].join('\n');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

// Baseline security headers for everything this server sends. The strict
// Content-Security-Policy is applied only where it cannot break the app:
// JSON API responses and the self-contained /assistant page. The SPA bundle
// legitimately talks to Supabase and loads its own assets, so it receives
// the non-breaking headers only (documented in DEPLOY.md).
function securityHeaders(kind) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN',
  };
  if (kind === 'api') h['Content-Security-Policy'] = "default-src 'none'";
  if (kind === 'assistant') {
    h['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'";
  }
  return h;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-ai-token, Authorization',
    'Vary': 'Origin',
  };
}

function sendJson(res, status, obj, extraHeaders) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...securityHeaders('api'),
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > MAX_BODY_BYTES) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// Resolve which model a chat request will use. Returns { model } or
// { error, status } with an Arabic, non-technical message.
async function resolveModel(requested) {
  if (AI_PROVIDER !== 'local') return { model: AI_MODEL };
  if (requested === undefined || requested === null || requested === '') return { model: AI_MODEL };
  if (typeof requested !== 'string' || !AI_MODELS.includes(requested)) {
    return { status: 400, error: 'النموذج المطلوب غير متاح. راجع /api/ai/status لقائمة النماذج.' };
  }
  const names = await ollamaInstalledModels().catch(() => null);
  const installed = names && names.some((n) => n === requested || n.startsWith(requested.split(':')[0] + ':'));
  if (!installed) return { status: 503, error: 'النموذج المطلوب غير مُنزَّل على الخادم بعد.' };
  return { model: requested };
}

async function handleAiChat(req, res, cors) {
  const started = Date.now();
  let usedModel = AI_MODEL;
  const finish = (status, obj) => {
    // Privacy: log metadata only — never message content, never tokens.
    console.log(`[ai] model=${usedModel} status=${status} ms=${Date.now() - started}`);
    return sendJson(res, status, obj, cors);
  };
  if (!AI_CONFIGURED || !OLLAMA_LOCAL_OK) {
    return finish(503, {
      error: 'المساعد الذكي غير مُفعَّل بعد. أضف متغير البيئة AI_API_KEY في إعدادات الخادم لتفعيله.',
      configured: false,
    });
  }
  if (!rateOk(`chat:${clientIp(req)}`, RATE_CHAT)) {
    return finish(429, { error: 'طلبات كثيرة في وقت قصير. انتظر قليلاً ثم حاول مرة أخرى.' });
  }
  if (aiInFlight >= MAX_CONCURRENT) {
    return finish(429, { error: 'المساعد مشغول الآن بإجابة أخرى. حاول بعد لحظات.' });
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    if (e && e.message === 'body too large') return finish(413, { error: 'حجم الطلب أكبر من الحد المسموح.' });
    return finish(400, { error: 'طلب غير صالح.' });
  }
  const resolved = await resolveModel(payload.model);
  if (resolved.error) return finish(resolved.status, { error: resolved.error });
  usedModel = resolved.model;

  const incoming = Array.isArray(payload.messages) ? payload.messages : [];
  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!messages.length) return finish(400, { error: 'لا توجد رسائل.' });

  aiInFlight += 1;
  try {
    const fullMessages = [{ role: 'system', content: AI_SYSTEM_PROMPT }, ...messages];
    let reply = '';
    if (AI_PROVIDER === 'local') {
      // Native Ollama API: fully local, and lets us switch off the
      // reasoning trace of Qwen3-family models so the token cap is spent
      // on the answer itself.
      const body = {
        model: usedModel,
        stream: false,
        options: { temperature: 0.3, num_predict: 700 },
        messages: fullMessages,
      };
      if (/^qwen3/i.test(usedModel)) body.think = false;
      const upstream = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(300000),
      });
      const data = await upstream.json().catch(() => null);
      if (!upstream.ok || !data) return finish(502, { error: 'تعذّر الاتصال بخدمة الذكاء الاصطناعي. حاول مرة أخرى لاحقاً.' });
      reply = data.message?.content || '';
    } else {
      const headers = { 'Content-Type': 'application/json' };
      if (AI_API_KEY) headers.Authorization = `Bearer ${AI_API_KEY}`;
      const upstream = await fetch(`${AI_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: usedModel,
          temperature: 0.3,
          // Cap reply length so a runaway generation cannot exceed the
          // request timeout on CPU-only hosting.
          max_tokens: 700,
          messages: fullMessages,
        }),
        signal: AbortSignal.timeout(60000),
      });
      const data = await upstream.json().catch(() => null);
      if (!upstream.ok || !data) {
        return finish(502, { error: 'تعذّر الاتصال بخدمة الذكاء الاصطناعي. حاول مرة أخرى لاحقاً.' });
      }
      reply = data.choices?.[0]?.message?.content || '';
    }
    return finish(200, { reply, model: usedModel });
  } catch {
    return finish(502, { error: 'تعذّر الاتصال بخدمة الذكاء الاصطناعي. حاول مرة أخرى لاحقاً.' });
  } finally {
    aiInFlight -= 1;
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith('/api/ai/')) {
    const cors = corsHeaders(req);
    if (req.method === 'OPTIONS') {
      if (!cors) { res.writeHead(403, securityHeaders('api')); return res.end(); }
      res.writeHead(204, { ...securityHeaders('api'), ...cors });
      return res.end();
    }
    if (!tokenOk(req)) {
      return sendJson(res, 401, { error: 'يلزم رمز وصول صالح لاستخدام المساعد الذكي.' }, cors);
    }
    if (pathname === '/api/ai/status' && req.method === 'GET') {
      if (!rateOk(`status:${clientIp(req)}`, RATE_STATUS)) {
        return sendJson(res, 429, { error: 'طلبات كثيرة في وقت قصير.' }, cors);
      }
      return sendJson(res, 200, await aiStatus(), cors);
    }
    if (pathname === '/api/ai/chat' && req.method === 'POST') {
      return handleAiChat(req, res, cors);
    }
    return sendJson(res, 404, { error: 'مسار غير موجود.' }, cors);
  }
  if (pathname === '/assistant') {
    const page = join(root, 'server', 'assistant.html');
    res.writeHead(200, { 'Content-Type': MIME['.html'], ...securityHeaders('assistant') });
    return res.end(readFileSync(page));
  }

  // The bundle stylesheet references its fonts as "./assets/<font>"
  // relative to itself, which arrives here as "/assets/assets/<font>".
  // Map that duplicate segment back to the real font files.
  if (pathname.startsWith('/assets/assets/')) {
    pathname = '/assets/' + pathname.slice('/assets/assets/'.length);
  }

  // Static files from dist/, with dist/app.html as the SPA entry/fallback.
  let filePath = normalize(join(DIST_DIR, pathname === '/' ? 'app.html' : pathname));
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403, securityHeaders('static'));
    return res.end('Forbidden');
  }
  let stat = existsSync(filePath) ? statSync(filePath) : null;
  if (!stat || stat.isDirectory()) {
    if (extname(pathname)) {
      res.writeHead(404, securityHeaders('static'));
      return res.end('Not found');
    }
    filePath = join(DIST_DIR, 'app.html');
    stat = statSync(filePath);
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...securityHeaders('static'),
  });
  res.end(readFileSync(filePath));
});

server.listen(PORT, HOST, () => {
  console.log(`LegalOffice server running at http://${HOST}:${PORT}`);
  console.log(AI_PROVIDER === 'local'
    ? `AI assistant: local models via Ollama at ${OLLAMA_URL} (default: ${AI_MODEL}; selectable: ${AI_MODELS.join(', ')})`
    : `AI assistant: ${AI_API_KEY ? `enabled (model: ${AI_MODEL})` : 'not configured (set AI_API_KEY)'}`);
  console.log(`AI protection: token auth ${AI_API_TOKEN ? 'ON' : 'OFF'}, rate ${RATE_CHAT}/min chat, max concurrent ${MAX_CONCURRENT}, CORS ${ALLOWED_ORIGINS.length ? 'allowlist' : 'same-origin only'}`);
});
