import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LAUNCHER = path.resolve(HERE, '..', 'launcher.mjs');

test('patched MCP starts with fixed config and only allowed tool categories', async () => {
  const child = spawn(process.execPath, [LAUNCHER], {
    cwd: path.resolve(HERE, '..'),
    env: {...process.env, BROWSER_OWNER: 'test-owner'},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP smoke timeout')); }, 15000);
    child.on('error', reject);
    child.on('exit', () => { clearTimeout(timer); resolve(); });
  });
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {protocolVersion: '2026-07-28', capabilities: {}, clientInfo: {name: 'test-owner', version: '1.0.0'}},
  }) + '\n');
  child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}) + '\n');
  child.stdin.end();
  await done;
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.serverInfo.name, 'chrome_devtools');
  assert.equal(lines[1].id, 2);
  const names = new Set(lines[1].result.tools.map(tool => tool.name));
  for (const required of ['list_pages', 'new_page', 'navigate_page', 'take_snapshot', 'click', 'fill', 'take_screenshot', 'evaluate_script', 'list_console_messages', 'list_network_requests']) {
    assert.ok(names.has(required), `missing required tool: ${required}`);
  }
  for (const forbidden of ['install_extension', 'list_extensions', 'install_pwa', 'configure_webauthn', 'take_heapsnapshot', 'mock_network', 'get_heapsnapshot_summary', 'execute_webmcp_tool', 'list_3p_developer_tools', 'get_devtools_comments']) {
    assert.ok(!names.has(forbidden), `forbidden tool should be disabled: ${forbidden}`);
  }
  assert.doesNotMatch(stderr, /Performance tools may send trace URLs/);
  assert.doesNotMatch(stdout, /exposes content of the browser instance/);
});
