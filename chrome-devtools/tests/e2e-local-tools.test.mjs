import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LAUNCHER = path.resolve(HERE, '..', 'launcher.mjs');
const LOCAL_SERVER = path.resolve(HERE, '..', '..', 'mcp_server.py');
const ENDPOINT = 'http://127.0.0.1:9235';

class McpClient {
  constructor(command, args, env) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
  }

  async start() {
    this.child = spawn(this.command, this.args, {
      cwd: path.resolve(HERE, '..'),
      env: {...process.env, ...this.env},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this.#onData(chunk));
    this.child.stderr.on('data', chunk => { this.stderr += chunk; });
    this.child.on('exit', (code, signal) => {
      for (const {reject} of this.pending.values()) reject(new Error(`MCP exited ${code ?? signal}: ${this.stderr.slice(-500)}`));
      this.pending.clear();
    });
    await this.request('initialize', {
      protocolVersion: '2026-07-28',
      capabilities: {},
      clientInfo: {name: this.env.BROWSER_OWNER, version: '1.0.0'},
    });
    this.notify('notifications/initialized', {});
  }

  #onData(chunk) {
    this.buffer += chunk;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id === undefined) continue;
      const waiter = this.pending.get(message.id);
      if (!waiter) continue;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    }
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n');
  }

  request(method, params = {}, timeoutMs = 45000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    });
  }

  async call(name, args = {}) {
    const result = await this.request('tools/call', {name, arguments: args});
    const text = result.content?.find(item => item.type === 'text')?.text ?? '';
    let data;
    try { data = JSON.parse(text); } catch { data = undefined; }
    return {result, text, data, isError: Boolean(result.isError)};
  }

  async stop() {
    if (!this.child) return;
    this.child.stdin.end();
    await new Promise(resolve => {
      const timer = setTimeout(() => { try { this.child.kill(); } catch {} resolve(); }, 5000);
      this.child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}

function pdfBytes() {
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3000, 0x20), Buffer.from('\n%%EOF\n')]);
}

test('browser-local only uses the owned page and validates downloads', async t => {
  let version;
  try {
    version = await fetch(`${ENDPOINT}/json/version`, {signal: AbortSignal.timeout(1500)});
  } catch {
    t.skip('Chrome 9235 is not running');
    return;
  }
  if (!version.ok) {
    t.skip(`Chrome 9235 returned HTTP ${version.status}`);
    return;
  }
  const pdf = pdfBytes();
  const server = http.createServer((req, res) => {
    if (req.url === '/dummy.pdf') {
      res.writeHead(200, {'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="dummy.pdf"'});
      res.end(pdf);
    } else if (req.url === '/landing.html') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end('<!doctype html><title>LocalOwner</title><h1>LocalOwner</h1>');
    } else {
      res.writeHead(404, {'Content-Type': 'text/plain'});
      res.end('not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-local-e2e-'));
  const outDir = path.join(stateDir, 'out');
  fs.mkdirSync(outDir, {recursive: true});
  const owner = 'e2e-local-owner';
  const noPageOwner = 'e2e-local-nopage';
  const official = new McpClient(process.execPath, [LAUNCHER], {
    BROWSER_OWNER: owner,
    BROWSER_STATE_DIR: stateDir,
  });
  const local = new McpClient('python', [LOCAL_SERVER], {
    BROWSER_MCP_LOCAL_ONLY: '1',
    BROWSER_OWNER: owner,
    BROWSER_STATE_DIR: stateDir,
    BROWSER_CDP: ENDPOINT,
  });
  const noPageLocal = new McpClient('python', [LOCAL_SERVER], {
    BROWSER_MCP_LOCAL_ONLY: '1',
    BROWSER_OWNER: noPageOwner,
    BROWSER_STATE_DIR: stateDir,
    BROWSER_CDP: ENDPOINT,
  });
  try {
    await local.start();
    const listed = await local.request('tools/list', {});
    assert.deepEqual(listed.tools.map(tool => tool.name), ['doctor', 'launch', 'fetch', 'harvest', 'check']);

    const doctor = await local.call('doctor');
    assert.equal(doctor.data?.cdp, 'up', doctor.text);

    await noPageLocal.start();
    const noPage = await noPageLocal.call('harvest', {
      url: `http://127.0.0.1:${port}/dummy.pdf`,
      out_dir: outDir,
      name: 'must-not-deliver.pdf',
    });
    assert.equal(noPage.isError, true, 'browser-local must not claim or create a page');
    assert.match(noPage.text, /没有打开的自有页面|new_page/i);
    assert.equal(fs.existsSync(path.join(outDir, 'must-not-deliver.pdf')), false);
    await noPageLocal.stop();

    await official.start();
    const created = await official.call('new_page', {url: `http://127.0.0.1:${port}/landing.html`});
    assert.equal(created.isError, false, created.text);
    const pages = await official.call('list_pages');
    const match = pages.text.match(/^(\d+):/m);
    assert.ok(match, `could not find page id in: ${pages.text}`);
    const pageId = Number(match[1]);

    const harvested = await local.call('harvest', {
      url: `http://127.0.0.1:${port}/dummy.pdf`,
      out_dir: outDir,
      name: 'dummy.pdf',
      max_bytes: 1000000,
    });
    assert.equal(harvested.isError, false, harvested.text);
    assert.equal(harvested.data?.ok, true, harvested.text);
    const deliveredPath = harvested.data?.file;
    assert.ok(deliveredPath && fs.existsSync(deliveredPath), harvested.text);
    assert.equal(fs.statSync(deliveredPath).size, pdf.length);

    const checked = await local.call('check', {files: [deliveredPath]});
    assert.equal(checked.isError, false, checked.text);
    assert.equal(checked.data?.bad, 0, checked.text);

    const fetched = await local.call('fetch', {
      url: `http://127.0.0.1:${port}/dummy.pdf`,
      out: path.join(outDir, 'fetched.pdf'),
    });
    assert.equal(fetched.isError, false, fetched.text);
    assert.equal(fetched.data?.ok, true, fetched.text);
    assert.equal(fs.readFileSync(path.join(outDir, 'fetched.pdf')).subarray(0, 4).toString(), '%PDF');

    const refusedNew = await local.call('harvest', {
      url: `http://127.0.0.1:${port}/dummy.pdf`,
      out_dir: outDir,
      new: true,
    });
    assert.equal(refusedNew.isError, true, 'browser-local must reject page creation');

    await official.call('close_page', {pageId});
    const after = await official.call('list_pages');
    assert.doesNotMatch(after.text, /LocalOwner/);
    const alive = await fetch(`${ENDPOINT}/json/version`, {signal: AbortSignal.timeout(1500)});
    assert.equal(alive.ok, true, 'Chrome must stay alive after closing agent page');
  } finally {
    await noPageLocal.stop().catch(() => {});
    await local.stop();
    await official.stop();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(stateDir, {recursive: true, force: true});
  }
});
