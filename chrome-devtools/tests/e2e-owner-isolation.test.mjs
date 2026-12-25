import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LAUNCHER = path.resolve(HERE, '..', 'launcher.mjs');
const ENDPOINT = 'http://127.0.0.1:9235';

class McpClient {
  constructor(owner, stateDir) {
    this.owner = owner;
    this.stateDir = stateDir;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.child = null;
  }

  async start() {
    this.child = spawn(process.execPath, [LAUNCHER], {
      cwd: path.resolve(HERE, '..'),
      env: {...process.env, BROWSER_OWNER: this.owner, BROWSER_STATE_DIR: this.stateDir},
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
      clientInfo: {name: this.owner, version: '1.0.0'},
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

  request(method, params = {}, timeoutMs = 30000) {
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

function pageIds(clientResult) {
  const ids = [];
  if (Array.isArray(clientResult.result?.structuredContent?.pages)) {
    for (const page of clientResult.result.structuredContent.pages) {
      if (Number.isInteger(page.id)) ids.push(page.id);
    }
  }
  for (const match of clientResult.text.matchAll(/^(\d+):/gm)) ids.push(Number(match[1]));
  return [...new Set(ids)];
}

test('two owners are isolated and one-page enforcement holds', async t => {
  let response;
  try {
    response = await fetch(`${ENDPOINT}/json/version`, {signal: AbortSignal.timeout(1500)});
  } catch {
    t.skip('Chrome 9235 is not running');
    return;
  }
  if (!response.ok) {
    t.skip(`Chrome 9235 returned HTTP ${response.status}`);
    return;
  }

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-e2e-state-'));
  const a = new McpClient('e2e-owner-a', stateDir);
  const b = new McpClient('e2e-owner-b', stateDir);
  const pageA = 'data:text/html,<title>Owner-A</title><h1>A</h1>';
  const pageB = 'data:text/html,<title>Owner-B</title><h1>B</h1>';
  try {
    await a.start();
    await b.start();

    let listed = await a.call('list_pages');
    assert.equal(listed.isError, false, listed.text);
    assert.deepEqual(pageIds(listed), []);

    const createdA = await a.call('new_page', {url: pageA});
    assert.equal(createdA.isError, false, createdA.text);
    listed = await a.call('list_pages');
    assert.equal(listed.isError, false, listed.text);
    assert.equal(pageIds(listed).length, 1);
    assert.match(listed.text, /Owner-A|data:text\/html/);
    const aId = pageIds(listed)[0];

    listed = await b.call('list_pages');
    assert.equal(listed.isError, false, listed.text);
    assert.deepEqual(pageIds(listed), [], 'owner B must not see owner A page');

    const createdB = await b.call('new_page', {url: pageB});
    assert.equal(createdB.isError, false, createdB.text);
    listed = await b.call('list_pages');
    assert.equal(listed.isError, false, listed.text);
    assert.equal(pageIds(listed).length, 1);
    assert.match(listed.text, /Owner-B|data:text\/html/);
    const bId = pageIds(listed)[0];

    listed = await a.call('list_pages');
    assert.equal(pageIds(listed).length, 1, 'owner A must still see only its own page');
    assert.doesNotMatch(listed.text, /Owner-B/);

    const secondA = await a.call('new_page', {url: pageA});
    assert.equal(secondA.isError, true);
    assert.match(secondA.text, /already has an open page/i);
    const secondB = await b.call('new_page', {url: pageB});
    assert.equal(secondB.isError, true);
    assert.match(secondB.text, /already has an open page/i);

    const snapshotA = await a.call('take_snapshot', {pageId: aId});
    assert.equal(snapshotA.isError, false, snapshotA.text);
    assert.match(snapshotA.text, /Owner-A/);
    const snapshotB = await b.call('take_snapshot', {pageId: bId});
    assert.equal(snapshotB.isError, false, snapshotB.text);
    assert.match(snapshotB.text, /Owner-B/);

    const crossA = await a.call('take_snapshot', {pageId: bId});
    if (!crossA.isError) {
      assert.doesNotMatch(crossA.text, /Owner-B/, 'owner A must never read owner B page content');
    }

    const closeA = await a.call('close_page', {pageId: aId});
    assert.equal(closeA.isError, false, closeA.text);
    const afterA = await a.call('list_pages');
    assert.deepEqual(pageIds(afterA), []);
    const afterB = await b.call('list_pages');
    assert.equal(pageIds(afterB).length, 1);
    assert.match(afterB.text, /Owner-B/);

    const recreatedA = await a.call('new_page', {url: pageA});
    assert.equal(recreatedA.isError, false, recreatedA.text);
    const reA = await a.call('list_pages');
    assert.equal(pageIds(reA).length, 1);
    await a.call('close_page', {pageId: pageIds(reA)[0]});
    await b.call('close_page', {pageId: bId});
    const finalA = await a.call('list_pages');
    const finalB = await b.call('list_pages');
    assert.deepEqual(pageIds(finalA), []);
    assert.deepEqual(pageIds(finalB), []);
    const version = await fetch(`${ENDPOINT}/json/version`, {signal: AbortSignal.timeout(1500)});
    assert.equal(version.ok, true, 'closing agent pages must not kill Chrome');
  } finally {
    await a.stop();
    await b.stop();
    try {
      const pages = await (await fetch(`${ENDPOINT}/json/list`)).json();
      for (const page of pages) {
        if (page.type === 'page' && page.url?.startsWith('data:text/html,') && /Owner-[AB]/.test(page.title || '')) {
          await fetch(`${ENDPOINT}/json/close/${page.id}`).catch(() => {});
        }
      }
    } catch {}
    fs.rmSync(stateDir, {recursive: true, force: true});
  }
});
