// LegalOffice application server (zero-dependency, Node >= 18).
//
// - Serves the production bundle from dist/ with dist/app.html as the SPA
//   entry (the committed dist/index.html is a redirect page and is not used).
// - Serves the standalone AI assistant page at /assistant.
// - AI assistant chat backend, configured purely through environment variables:
//     AI_PROVIDER  'local' (default) or 'openai'
//   Local mode (default): a self-hosted open-source model served by Ollama
//   on this same machine — no external API and no API key involved:
//     OLLAMA_URL   (default: http://127.0.0.1:11434)
//     AI_MODEL     (default: qwen2.5:7b-instruct-q4_K_M)
//   OpenAI-compatible mode (only when AI_PROVIDER=openai):
//     AI_API_KEY   (required to enable the assistant)
//     AI_BASE_URL  (default: https://api.openai.com/v1)
//     AI_MODEL     (default: gpt-4o-mini)
//   When the selected backend is unavailable the assistant reports a
//   graceful Arabic "not configured" state. No key is ever hardcoded.
//
// Run:  npm start        (or: node server/app-server.mjs)
// Port: PORT env var, default 8080.

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const AI_MODEL = process.env.AI_MODEL || (AI_PROVIDER === 'local' ? 'qwen2.5:7b-instruct-q4_K_M' : 'gpt-4o-mini');
// In local mode no key is needed: Ollama serves the model on this machine.
const AI_CONFIGURED = AI_PROVIDER === 'local' ? true : Boolean(AI_API_KEY);

async function aiStatus() {
  if (AI_PROVIDER !== 'local') {
    return { configured: Boolean(AI_API_KEY), model: AI_API_KEY ? AI_MODEL : null, provider: AI_PROVIDER };
  }
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { configured: false, model: null, provider: 'local' };
    const data = await r.json().catch(() => null);
    const names = (data?.models || []).map((m) => m.name);
    const found = names.some((n) => n === AI_MODEL || n.startsWith(AI_MODEL.split(':')[0] + ':'));
    return { configured: found, model: found ? AI_MODEL : null, provider: 'local', availableModels: names };
  } catch {
    return { configured: false, model: null, provider: 'local' };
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

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function handleAiChat(req, res) {
  if (!AI_CONFIGURED) {
    return sendJson(res, 503, {
      error: 'المساعد الذكي غير مُفعَّل بعد. أضف متغير البيئة AI_API_KEY في إعدادات الخادم لتفعيله.',
      configured: false,
    });
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: 'طلب غير صالح.' });
  }
  const incoming = Array.isArray(payload.messages) ? payload.messages : [];
  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!messages.length) return sendJson(res, 400, { error: 'لا توجد رسائل.' });

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (AI_PROVIDER !== 'local' && AI_API_KEY) headers.Authorization = `Bearer ${AI_API_KEY}`;
    const upstream = await fetch(`${AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: AI_MODEL,
        temperature: 0.3,
        // Cap reply length so a runaway generation cannot exceed the
        // request timeout on CPU-only hosting.
        max_tokens: 700,
        messages: [{ role: 'system', content: AI_SYSTEM_PROMPT }, ...messages],
      }),
      // Local CPU inference can be slow; allow up to 5 minutes there.
      signal: AbortSignal.timeout(AI_PROVIDER === 'local' ? 300000 : 60000),
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok || !data) {
      return sendJson(res, 502, { error: 'تعذّر الاتصال بخدمة الذكاء الاصطناعي. حاول مرة أخرى لاحقاً.' });
    }
    const reply = data.choices?.[0]?.message?.content || '';
    return sendJson(res, 200, { reply, model: AI_MODEL });
  } catch {
    return sendJson(res, 502, { error: 'تعذّر الاتصال بخدمة الذكاء الاصطناعي. حاول مرة أخرى لاحقاً.' });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/ai/status') {
    return sendJson(res, 200, await aiStatus());
  }
  if (pathname === '/api/ai/chat' && req.method === 'POST') {
    return handleAiChat(req, res);
  }
  if (pathname === '/assistant') {
    const page = join(root, 'server', 'assistant.html');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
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
    res.writeHead(403);
    return res.end('Forbidden');
  }
  let stat = existsSync(filePath) ? statSync(filePath) : null;
  if (!stat || stat.isDirectory()) {
    if (extname(pathname)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    filePath = join(DIST_DIR, 'app.html');
    stat = statSync(filePath);
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(readFileSync(filePath));
});

server.listen(PORT, HOST, () => {
  console.log(`LegalOffice server running at http://${HOST}:${PORT}`);
  console.log(AI_PROVIDER === 'local'
    ? `AI assistant: local model via Ollama at ${OLLAMA_URL} (model: ${AI_MODEL})`
    : `AI assistant: ${AI_API_KEY ? `enabled (model: ${AI_MODEL})` : 'not configured (set AI_API_KEY)'}`);
});
