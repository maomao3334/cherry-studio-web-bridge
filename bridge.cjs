'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const { createServer } = require('node:http');
const { readFileSync, createWriteStream, promises: fs } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');

const port = Number(process.env.CS_BRIDGE_PORT);
const token = process.env.CS_BRIDGE_TOKEN;
if (!port || !token) throw new Error('Start Cherry Studio through the bridge gateway');
const asar = path.join(process.resourcesPath, 'app.asar', 'out');
const renderer = path.join(asar, 'renderer');
const mainPage = 'windows/main/index.html';
const handlers = new Map();
const clients = new Set();
const invoked = new Set(['cache:get-all-shared', 'data-api:request', 'file:get', 'ipc-api:request', 'preference:get',
  'preference:get-all', 'preference:get-multiple-raw', 'preference:set', 'preference:set-multiple', 'preference:subscribe']);
const routes = new Set(['app.get_info', 'app.updater.check_for_update', 'app.updater.release_notes.get',
  'app.updater.upgrade_notes.get', 'ai.provider.model.list', 'ai.provider.model.check', 'ai.stream.open', 'ai.stream.attach',
  'ai.stream.abort', 'ai.stream.detach', 'ai.text.abort', 'ai.text.generate', 'ai.temporary_topic.create',
  'ai.temporary_topic.delete', 'ai.temporary_topic.persist', 'backup.get_auto_sync_state', 'window.is_maximized', 'window.is_full_screen',
  'window.get_init_data', 'cherry_cloud.account.get', 'ai.voice.session.state', 'navigation.protocol_dispatch_ready', 'system.get_native_theme',
  'ai.projection.attach', 'ai.projection.detach', 'knowledge.create_base', 'knowledge.delete_base', 'knowledge.add_items',
  'knowledge.delete_items', 'knowledge.reindex_items', 'knowledge.enable_embedding_model', 'knowledge.search', 'knowledge.list_item_chunks']);
const eventChannels = new Set(['data-api:data-changed', 'ipc-api:event', 'preference:changed', 'cache:sync', 'cache:sync-batch']);
const aliases = new Set(['app.adjust_zoom', 'window.close', 'window.main.reload', 'window.minimize', 'window.maximize',
  'window.unmaximize', 'window.set_full_screen', 'window.main.set_minimum_size', 'cherry_cloud.analytics.track', 'selection.write_to_clipboard', 'system.shell.open_website',
  'system.shell.open_external_website', 'system.shell.open_path']);
const dataRoots = new Set(['assistants', 'topics', 'messages', 'message-parts', 'message-blocks', 'models', 'providers',
  'model-providers', 'model-provider', 'provider-models', 'user-models', 'presets', 'preferences', 'chat', 'ai',
  'default-models', 'settings', 'prompt-templates', 'tags', 'topic-folders', 'history', 'favorites', 'quick-phrases',
  'knowledge-bases', 'knowledge-items', 'knowledge-groups']);

const handle = ipcMain.handle.bind(ipcMain);
const handleOnce = ipcMain.handleOnce.bind(ipcMain);
const removeHandler = ipcMain.removeHandler.bind(ipcMain);
ipcMain.handle = (channel, handler) => { handle(channel, handler); handlers.set(channel, handler); };
ipcMain.handleOnce = (channel, handler) => {
  const once = (evt, ...args) => { handlers.delete(channel); return handler(evt, ...args); };
  handleOnce(channel, once);
  handlers.set(channel, once);
};
ipcMain.removeHandler = (channel) => { handlers.delete(channel); return removeHandler(channel); };

function contents() {
  return BrowserWindow.getAllWindows().map((window) => window.webContents)
    .find((wc) => !wc.isDestroyed() && wc.getURL().endsWith(`/${mainPage}`));
}
function broadcast(channel, args) {
  if (!eventChannels.has(channel) || !clients.size) return;
  try {
    const message = `data: ${JSON.stringify({ ch: channel, args: pack(args) })}\n\n`;
    for (const res of clients) if (!res.write(message)) res.destroy();
  } catch {}
}
app.on('web-contents-created', (_event, wc) => {
  const send = wc.send.bind(wc);
  wc.send = (channel, ...args) => {
    if (contents() === wc) broadcast(channel, args);
    return send(channel, ...args);
  };
});

function pack(value, ancestors = new Set()) {
  if (value === undefined) return { __u: 1 };
  if (typeof value === 'bigint') return { __big: String(value) };
  if (typeof value === 'number' && !Number.isFinite(value)) return { __n: String(value) };
  if (value === null || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { __b64: Buffer.from(value).toString('base64') };
  if (value instanceof ArrayBuffer) return { __b64: Buffer.from(value).toString('base64') };
  if (value instanceof Date) return { __date: value.toISOString() };
  if (value instanceof Error) return { __error: { name: value.name, message: value.message } };
  if (ancestors.has(value)) return null;
  const parents = new Set([...ancestors, value]);
  if (Array.isArray(value)) return value.map((entry) => pack(entry, parents));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pack(entry, parents)]));
}
function unpack(value, depth = 0) {
  if (depth > 80) throw new Error('JSON nesting exceeds limit');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => unpack(item, depth + 1));
  const keys = Object.keys(value);
  if (keys.length === 1) {
    if (value.__u === 1) return undefined;
    if (typeof value.__big === 'string') return BigInt(value.__big);
    if (typeof value.__date === 'string') return new Date(value.__date);
    if (typeof value.__n === 'string') return Number(value.__n);
    if (typeof value.__b64 === 'string') return Uint8Array.from(Buffer.from(value.__b64, 'base64')).buffer;
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unpack(entry, depth + 1)]));
}
function json(res, status, object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(object));
}
async function parse(req) {
  if (req.headers['content-type']?.split(';', 1)[0] !== 'application/json') throw new Error('Expected JSON');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 8 * 1024 * 1024) throw new Error('Request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function dataAllowed(request) {
  const candidate = typeof request === 'string' ? request : request?.path;
  if (typeof candidate !== 'string' || !/^\/[a-z][a-z-]*(?:\/|\?|$)/.test(candidate)) return false;
  if (/[\\%]/.test(candidate.split('?')[0]) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(candidate.split('?')[0])) return false;
  const root = candidate.split(/[/?]/)[1];
  return dataRoots.has(root) || (request?.method === 'GET' && ['agent-sessions', 'pins', 'mini-apps', 'notifications'].includes(root));
}
function uploadRoot() { return path.join(app.getPath('userData'), 'WebUploads'); }
async function isUpload(file) {
  if (typeof file !== 'string') return false;
  try {
    const found = await fs.realpath(file);
    return found.startsWith(uploadRoot() + path.sep) && (await fs.stat(found)).isFile();
  } catch { return false; }
}
async function routeAllowed(route, input) {
  if (!routes.has(route)) return false;
  if (route.startsWith('ai.projection.')) return input?.target?.kind === 'topic' && !input.target.topicId?.startsWith('agent-session:');
  if (route !== 'knowledge.add_items') return true;
  if (!Array.isArray(input?.items) || input.items.length > 50) return false;
  for (const item of input.items) {
    if (item?.type === 'note') continue;
    if (item?.type !== 'file' || item.data?.indexedPath || !await isUpload(item.data?.path)) return false;
  }
  return true;
}
async function saveUpload(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const name = url.searchParams.get('name');
  const size = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 0 || size > 32 * 1024 * 1024) return json(res, 413, { ok: false, e: '32 MiB upload limit' });
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || /[\u0000-\u001f]/.test(name) || Buffer.byteLength(name) > 220) {
    return json(res, 400, { ok: false, e: 'Invalid filename' });
  }
  const root = uploadRoot();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const folder = await fs.mkdtemp(path.join(root, 'file-'));
  const file = path.join(folder, name);
  try { await pipeline(req, createWriteStream(file, { flags: 'wx', mode: 0o600 })); }
  catch (error) { await fs.rm(folder, { recursive: true, force: true }); throw error; }
  return json(res, 201, { ok: true, path: file });
}
async function invoke(req, res) {
  const wc = contents();
  if (!wc) return json(res, 503, { ok: false, e: 'Cherry Studio is starting' });
  let ch, args;
  try {
    const body = await parse(req);
    ch = body.ch;
    args = unpack(body.args);
    if (typeof ch !== 'string' || !Array.isArray(args)) throw new Error('Invalid arguments');
  } catch (error) { return json(res, 400, { ok: false, e: error.message }); }
  const handler = handlers.get(ch);
  if (ch === 'ipc-api:request' && aliases.has(args[0])) return json(res, 200, { ok: true, v: { ok: true, data: null } });
  if (!handler || !invoked.has(ch) || (ch === 'ipc-api:request' && !await routeAllowed(args[0], args[1]))
    || (ch === 'data-api:request' && !dataAllowed(args[0])) || (ch === 'file:get' && !await isUpload(args[0]))) {
    return json(res, 403, { ok: false, e: 'Function unavailable in browser mode' });
  }
  const event = { sender: wc, senderFrame: wc.mainFrame, frameId: wc.mainFrame.routingId,
    processId: wc.mainFrame.processId, ports: [], reply: broadcast };
  try { return json(res, 200, { ok: true, v: pack(await handler(event, ...args)) }); }
  catch { return json(res, 200, { ok: false, e: 'Cherry Studio request failed' }); }
}

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
function staticFile(req, res, pathname) {
  const decoded = decodeURIComponent(pathname);
  const file = path.resolve(renderer, '.' + (decoded === '/' ? `/${mainPage}` : decoded));
  if (!file.startsWith(renderer + path.sep)) return json(res, 404, { ok: false });
  let bytes;
  try { bytes = readFileSync(file); } catch { return json(res, 404, { ok: false }); }
  const ext = path.extname(file);
  if (ext === '.html') bytes = Buffer.from(bytes.toString('utf8').replace(/<head>/i, '<head><script src="/__cs/preload.js"></script>'));
  if (pathname === '/assets/index-BZ--PTh-.js') {
    const source = bytes.toString('utf8');
    const anchor = 'url: getSidebarDefaultLandingUrl(sidebarShortcuts, defaultPaintingProvider) || "/app/launchpad"';
    if (!source.includes(anchor)) throw new Error('Unsupported Cherry Studio renderer');
    bytes = Buffer.from(source.replace(anchor, 'url: "/app/chat"'));
  }
  res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Content-Length': bytes.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'private, max-age=3600' });
  res.end(req.method === 'HEAD' ? undefined : bytes);
}
let preload;
function serverSentEvents(res) {
  if (clients.size >= 15) return json(res, 429, { ok: false });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.write(': ready\n\n');
  clients.add(res);
  const ping = setInterval(() => { if (!res.write(': ping\n\n')) res.destroy(); }, 15000);
  res.once('close', () => { clearInterval(ping); clients.delete(res); });
}
const server = createServer(async (req, res) => {
  try {
    if (req.headers['x-cs-token'] !== token) return json(res, 403, { ok: false });
    const pathname = req.url.split('?', 1)[0];
    if (req.method === 'GET' && pathname === '/__cs/health') {
      const ready = Boolean(contents());
      return json(res, ready ? 200 : 503, { ready });
    }
    if (req.method === 'POST' && pathname === '/__cs/invoke') return await invoke(req, res);
    if (req.method === 'POST' && pathname === '/__cs/upload') return await saveUpload(req, res);
    if (req.method === 'GET' && pathname === '/__cs/events') return serverSentEvents(res);
    if (req.method === 'GET' && pathname === '/__cs/preload.js') {
      preload ??= readFileSync(path.join(__dirname, 'browser-shim.js'), 'utf8')
        .replace('/*__VERSIONS__*/{}', JSON.stringify(process.versions))
        .replace('/*__PRELOAD__*/ null', () => JSON.stringify(readFileSync(path.join(asar, 'preload', 'preload.js'), 'utf8')));
      res.writeHead(200, { 'Content-Type': mime['.js'], 'Cache-Control': 'no-store' });
      return res.end(preload);
    }
    if (pathname.startsWith('/__cs/') || !['GET', 'HEAD'].includes(req.method)) return json(res, 404, { ok: false });
    return staticFile(req, res, pathname);
  } catch { if (!res.headersSent) json(res, 400, { ok: false }); else res.destroy(); }
});
server.listen(port, '127.0.0.1');
app.on('will-quit', () => server.close());
