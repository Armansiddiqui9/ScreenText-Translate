// Dev-only: tiny Chrome DevTools Protocol client (Node 22+ has WebSocket and fetch built in).
const { spawn } = require('child_process');
const fs = require('fs');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function launch(port = 9333, extra = []) {
  const dir = 'D:/tmp/stt-chrome-' + port;
  fs.mkdirSync(dir, { recursive: true });
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + dir, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', '--disable-extensions', '--force-color-profile=srgb', ...extra, 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) break; } catch (e) { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { proc, port, close() { try { proc.kill(); } catch (e) { /* gone */ } } };
}

async function newPage(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  const t = await r.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pend = new Map(), handlers = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const { res, rej } = pend.get(d.id); pend.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); }
    else if (d.method && handlers.has(d.method)) handlers.get(d.method).forEach((h) => h(d.params));
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const page = {
    send,
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
      return r.result.value;
    },
    async shot(file, clip) {
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
      if (file) fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      return 'data:image/png;base64,' + r.data;
    },
    async close() { try { await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`); } catch (e) { /* ignore */ } ws.close(); }
  };
  await send('Page.enable'); await send('Runtime.enable');
  return page;
}

module.exports = { launch, newPage };
