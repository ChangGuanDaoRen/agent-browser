import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, 'browser-mcp.mjs');

function startWrapper() {
  const child = spawn(process.execPath, [ENTRY], { cwd: HERE, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  lines.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && msg.id !== null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'rpc error'));
      else p.resolve(msg.result);
    }
  });
  child.on('error', (error) => { for (const p of pending.values()) p.reject(error); pending.clear(); });
  function request(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  return { child, request, lines };
}

test('browser-mcp merges Chrome DevTools and local supplement tools', async () => {
  const w = startWrapper();
  try {
    const init = await w.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.serverInfo.name, 'browser-mcp');
    const listed = await w.request('tools/list');
    const names = new Set(listed.tools.map((tool) => tool.name));
    for (const name of ['click', 'take_snapshot', 'doctor', 'launch', 'fetch', 'harvest', 'check']) assert.ok(names.has(name), `missing ${name}`);
    assert.equal(new Set(listed.tools.map((tool) => tool.name)).size, listed.tools.length, 'tool names must be unique');
  } finally {
    try { w.child.stdin.end(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const timer = setTimeout(() => { try { w.child.kill(); } catch { /* ignore */ } resolve(); }, 1000);
      w.child.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }
});
