'use strict';
(() => {
  const versions = /*__VERSIONS__*/{};
  const source = /*__PRELOAD__*/ null;
  const handlers = new Map();

  function pack(value) {
    if (value === undefined) return { __u: 1 };
    if (typeof value === 'bigint') return { __big: String(value) };
    if (typeof value === 'number' && !Number.isFinite(value)) return { __n: String(value) };
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return { __date: value.toISOString() };
    if (ArrayBuffer.isView(value)) value = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    if (value instanceof ArrayBuffer) {
      const bytes = new Uint8Array(value);
      let text = '';
      for (let offset = 0; offset < bytes.byteLength; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      return { __b64: btoa(text) };
    }
    if (Array.isArray(value)) return value.map(pack);
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pack(entry)]));
  }
  function unpack(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(unpack);
    if (Object.keys(value).length === 1) {
      if (value.__u === 1) return undefined;
      if (typeof value.__big === 'string') return BigInt(value.__big);
      if (typeof value.__date === 'string') return new Date(value.__date);
      if (typeof value.__n === 'string') return Number(value.__n);
      if (typeof value.__b64 === 'string') return Uint8Array.from(atob(value.__b64), (ch) => ch.charCodeAt(0)).buffer;
      if (value.__error) return Object.assign(new Error(value.__error.message), { name: value.__error.name });
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unpack(entry)]));
  }

  async function invoke(ch, ...args) {
    if (ch === 'app:log-to-main') return undefined;
    if (ch === 'file:select' || ch === 'app:select') {
      const options = args[0] || {};
      if (options.properties?.includes('openDirectory')) return null;
      const files = await new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.hidden = true;
        input.multiple = options.properties?.includes('multiSelections') || false;
        input.accept = (options.filters || []).flatMap(({ extensions }) => extensions || [])
          .filter((extension) => extension !== '*').map((extension) => `.${extension}`).join(',');
        const finish = (files) => { input.remove(); resolve(files); };
        input.onchange = () => finish(Array.from(input.files));
        input.oncancel = () => finish([]);
        document.body.append(input);
        input.click();
      });
      if (!files.length) return null;
      const paths = await Promise.all(files.map(async (file) => {
        const response = await fetch('/__cs/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
        const result = await response.json();
        if (!result.ok) throw new Error(result.e || 'Upload failed');
        return result.path;
      }));
      if (ch === 'file:select') return Promise.all(paths.map((file) => invoke('file:get', file)));
      return paths[0];
    }
    if (ch === 'file:save') {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([args[1]]));
      link.download = String(args[0]);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return link.download;
    }
    if (ch === 'ipc-api:request') {
      const [route, input] = args;
      if (route === 'system.shell.open_external_website' || route === 'system.shell.open_website') {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (['https:', 'http:', 'mailto:'].includes(url.protocol)) window.open(url.href, '_blank', 'noopener,noreferrer');
        return { ok: true };
      }
      if (route === 'window.main.reload') { window.location.reload(); return { ok: true }; }
      if (route === 'selection.write_to_clipboard') { await navigator.clipboard.writeText(String(input)); return { ok: true, data: true }; }
    }
    const response = await fetch('/__cs/invoke', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ch, args: pack(args) }) });
    if (response.status === 401) window.location.assign('/login');
    const result = await response.json();
    if (!result.ok) throw new Error(result.e || 'IPC failed');
    return unpack(result.v);
  }
  function register(channel, callback, once) {
    let callbacks = handlers.get(channel);
    if (!callbacks) handlers.set(channel, callbacks = new Map());
    callbacks.set(callback, once);
    return ipcRenderer;
  }
  const ipcRenderer = {
    invoke,
    send() {},
    sendSync() { throw new Error('Synchronous Electron IPC is unavailable in browser mode'); },
    sendTo() {}, sendToHost() {}, postMessage() {},
    on(ch, cb) { return register(ch, cb, false); },
    once(ch, cb) { return register(ch, cb, true); },
    off(ch, cb) { handlers.get(ch)?.delete(cb); return this; },
    removeListener(ch, cb) { return this.off(ch, cb); },
    removeAllListeners(ch) { if (ch) handlers.delete(ch); else handlers.clear(); return this; },
  };
  const events = new EventSource('/__cs/events');
  events.onmessage = (evt) => {
    const { ch, args } = JSON.parse(evt.data);
    for (const [callback, once] of [...(handlers.get(ch) || [])]) {
      if (once) handlers.get(ch)?.delete(callback);
      try { callback({ sender: null }, ...unpack(args)); } catch (error) { console.error('Cherry event listener failed', error); }
    }
  };
  const electron = {
    ipcRenderer,
    contextBridge: { exposeInMainWorld(key, value) { Object.defineProperty(window, key, { value, configurable: true }); } },
    webFrame: { insertCSS: () => '', setZoomFactor: (factor) => { document.documentElement.style.zoom = factor; }, setZoomLevel() {} },
    webUtils: { getPathForFile: () => '' },
  };
  const require = (id) => { if (id === 'electron') return electron; throw new Error(`Preload cannot load ${id}`); };
  const module = { exports: {} };
  const process = { platform: 'linux', arch: 'x64', versions, env: {}, type: 'renderer', cwd: () => '/', nextTick: queueMicrotask };
  new Function('require', 'module', 'exports', 'process', 'global', 'window', 'document', source)(
    require, module, module.exports, process, window, window, document,
  );
})();
