'use strict';
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomBytes, scryptSync, createHmac, timingSafeEqual } = require('node:crypto');
const env = { ...process.env };
const origin = new URL(env.CHERRY_ORIGIN || 'http://127.0.0.1:8080');
const password = env.CHERRY_PASSWORD || '';
const serverPort = 8080;
const bridgePort = 18081;
if (password.length < 16 || password.length > 1024) throw new Error('CHERRY_PASSWORD must have 16 to 1024 characters');
if (origin.href !== `${origin.origin}/` || !['http:', 'https:'].includes(origin.protocol)) throw new Error('CHERRY_ORIGIN must be a bare HTTP(S) origin');
if (origin.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) throw new Error('Remote origins require HTTPS');
const salt = randomBytes(16);
const passwordHash = scryptSync(password, salt, 32);
const cookieKey = randomBytes(32);
const bridgeToken = randomBytes(32).toString('hex');
const cookie = `cherry_session`;
const flags = `Path=/; HttpOnly; SameSite=Strict${origin.protocol === 'https:' ? '; Secure' : ''}`;
delete env.CHERRY_PASSWORD;
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24 -nolisten tcp',
  '/opt/cherry-studio/CherryStudio', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--disable-background-networking', '--user-data-dir=/data/.config/CherryStudio'], {
  env: { ...env, CS_BRIDGE_PORT: String(bridgePort), CS_BRIDGE_TOKEN: bridgeToken }, stdio: 'inherit', detached: true,
});
child.once('error', (error) => { console.error(error.message); process.exit(1); });
child.once('exit', (code) => process.exit(code || 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  try { process.kill(-child.pid, signal); } catch {}
});

function reply(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}
function sign(expires) {
  return createHmac('sha256', cookieKey).update(expires).digest('hex');
}
function authenticated(req) {
  const value = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookie}=`));
  const match = value?.match(/^cherry_session=(\d{13})\.([a-f0-9]{64})$/);
  return Boolean(match && Number(match[1]) > Date.now() && timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(match[1]))));
}
function proxy(req, res, health = false) {
  const upstream = http.request({
    host: '127.0.0.1', port: bridgePort, method: req.method,
    path: health ? '/__cs/health' : req.url,
    headers: { 'x-cs-token': bridgeToken, 'content-type': req.headers['content-type'] || 'application/octet-stream',
      ...(req.headers['content-length'] ? { 'content-length': req.headers['content-length'] } : {}) },
  }, (answer) => {
    if (health && answer.statusCode !== 200) return reply(res, 503, 'Starting');
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  upstream.on('error', () => { if (!res.headersSent) reply(res, 503, 'Starting'); else res.destroy(); });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

const loginPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in | Cherry Studio Web Bridge</title>
<style>body{margin:0;font:16px system-ui;background:#f5f7fa;color:#172334;min-height:100vh;display:grid;place-items:center}main{box-sizing:border-box;width:min(390px,calc(100% - 32px));background:white;border:1px solid #dce3eb;border-radius:8px;padding:26px}h1{font-size:22px;margin:0 0 20px}label{display:block}input,button{display:block;box-sizing:border-box;width:100%;margin-top:8px;font:inherit;padding:10px;border-radius:6px}input{border:1px solid #7b8a9f}button{margin-top:16px;border:0;background:#1b4976;color:white;cursor:pointer}p{color:#8d2633}</style>
<main><h1>Cherry Studio Web Bridge</h1>{{error}}<form action="/login" method="post"><label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="1024"></label><button>Sign in</button></form></main></html>`;
const loginHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" };
let nextLogin = 0;
async function login(req, res) {
  if (Date.now() < nextLogin) return reply(res, 429, 'Try again shortly', { 'Retry-After': '1' });
  nextLogin = Date.now() + 750;
  if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return reply(res, 415, 'Unsupported form');
  let data = '';
  for await (const chunk of req) {
    data += chunk.toString('utf8');
    if (data.length > 12288) return reply(res, 413, 'Form too large');
  }
  const value = new URLSearchParams(data).get('password') || '';
  if (value.length > 1024 || !timingSafeEqual(scryptSync(value, salt, 32), passwordHash)) {
    return reply(res, 401, loginPage.replace('{{error}}', '<p>Incorrect password.</p>'), loginHeaders);
  }
  const expires = String(Date.now() + 12 * 3600 * 1000);
  reply(res, 303, '', { Location: '/', 'Set-Cookie': `${cookie}=${expires}.${sign(expires)}; Max-Age=43200; ${flags}` });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return reply(res, 400, 'Invalid path');
    if (req.headers.host !== origin.host && !(req.method === 'GET' && req.url === '/healthz' && req.headers.host === `127.0.0.1:${serverPort}`)) return reply(res, 421, 'Unexpected host');
    if (req.method === 'GET' && req.url === '/healthz') return proxy(req, res, true);
    if (req.method === 'POST' && req.headers.origin !== origin.origin) return reply(res, 403, 'Unexpected origin');
    if (req.method === 'GET' && req.url === '/login') return reply(res, 200, loginPage.replace('{{error}}', ''), loginHeaders);
    if (req.method === 'POST' && req.url === '/login') return await login(req, res);
    if (!authenticated(req)) {
      if (req.method === 'GET' && ['/', '/windows/main/index.html'].includes(req.url)) return reply(res, 303, '', { Location: '/login' });
      return reply(res, 401, 'Authentication required');
    }
    if (req.method === 'POST' && req.url === '/logout') return reply(res, 303, '', { Location: '/login', 'Set-Cookie': `${cookie}=; Max-Age=0; ${flags}` });
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return reply(res, 405, 'Method not allowed');
    proxy(req, res);
  } catch {
    if (!res.headersSent) reply(res, 400, 'Invalid request');
    else res.destroy();
  }
});
server.listen(serverPort, '0.0.0.0');
