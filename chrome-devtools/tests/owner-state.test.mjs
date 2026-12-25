import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import test from 'node:test';
import {DEFAULT_ENDPOINT, endpointSlug, normalizeOwner, ownerFileFor, readWorktab, writeWorktab} from '../owner-state.mjs';
import {verifyChromeEndpoint, verifyConfig, verifyUpstream} from '../launcher.mjs';

test('owner slug and state file match browser_owner.py', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-owner-test-'));
  const oldState = process.env.BROWSER_STATE_DIR;
  process.env.BROWSER_STATE_DIR = temp;
  try {
    assert.equal(endpointSlug(DEFAULT_ENDPOINT), '127.0.0.1_9235');
    assert.equal(endpointSlug('http://127.0.0.1:9235/'), '127.0.0.1_9235');
    for (const name of ['codex', 'pi', 'my-agent', 'a/b', '名字 空格', '..x..']) {
      assert.equal(normalizeOwner(name), normalizeOwner(name));
    }
    assert.equal(normalizeOwner('committee'), 'committee');
    assert.equal(path.basename(ownerFileFor(DEFAULT_ENDPOINT, 'committee')), 'committee.json');
    assert.equal(path.basename(ownerFileFor(DEFAULT_ENDPOINT, 'a/b')), `${normalizeOwner('a/b')}.json`);

    const owner = 'test-owner';
    assert.equal(readWorktab(DEFAULT_ENDPOINT, owner), undefined);
    writeWorktab(DEFAULT_ENDPOINT, owner, 'TARGET-ID-1');
    assert.equal(readWorktab(DEFAULT_ENDPOINT, owner), 'TARGET-ID-1');
    const record = JSON.parse(fs.readFileSync(ownerFileFor(DEFAULT_ENDPOINT, owner), 'utf8'));
    assert.equal(record.owner, owner);
    assert.equal(record.endpoint, DEFAULT_ENDPOINT);
    assert.equal(record.targetId, 'TARGET-ID-1');
    writeWorktab(DEFAULT_ENDPOINT, owner, undefined);
    assert.equal(readWorktab(DEFAULT_ENDPOINT, owner), undefined);

    const names = ['codex', 'a/b', '名字 空格'];
    const script = [
      'import json, sys',
      'sys.path.insert(0, r"C:\\tools\\agent-browser")',
      'import browser_owner as O',
      'print(json.dumps([O.normalize_owner(x) for x in json.loads(sys.argv[1])], ensure_ascii=False))',
    ].join('; ');
    const out = execFileSync('python', ['-c', script, JSON.stringify(names)], {encoding: 'utf8'}).trim();
    assert.deepEqual(JSON.parse(out), names.map(normalizeOwner));
  } finally {
    if (oldState === undefined) delete process.env.BROWSER_STATE_DIR;
    else process.env.BROWSER_STATE_DIR = oldState;
    fs.rmSync(temp, {recursive: true, force: true});
  }
});

test('deployment guards accept fixed config and verified upstream patch', () => {
  const config = verifyConfig();
  assert.equal(config.browserUrl, DEFAULT_ENDPOINT);
  assert.equal(config.backgroundNewPages, true);
  assert.equal(config.performanceCrux, false);
  verifyUpstream();
});

test('missing CDP endpoint is reported as not-running', async () => {
  const result = await verifyChromeEndpoint({fetchImpl: async () => { throw new Error('ECONNREFUSED'); }});
  assert.deepEqual(result, {status: 'not-running'});
});

test('profile guard verifies listener command line and fails closed on wrong profile', async () => {
  const fakeFetch = async () => ({ok: true, json: async () => ({Browser: 'Chrome/159.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9235/devtools/browser/test'})});
  const ok = await verifyChromeEndpoint({
    fetchImpl: fakeFetch,
    probeImpl: () => ({listener: true, pid: 456, name: 'chrome.exe', commandLine: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir=C:\\tools\\agent-browser\\profiles\\chrome --remote-debugging-port=9235'}),
  });
  assert.equal(ok.status, 'verified');
  assert.equal(ok.pid, 456);
  const script = `import {verifyChromeEndpoint} from './launcher.mjs'; await verifyChromeEndpoint({fetchImpl: async () => ({ok: true, json: async () => ({Browser: 'Chrome/159.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:9235/devtools/browser/test'})}), probeImpl: () => ({listener: true, pid: 1, name: 'chrome.exe', commandLine: 'chrome.exe --user-data-dir=C:\\\\Other\\\\Profile --remote-debugging-port=9235'})});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: path.resolve('.'), encoding: 'utf8'});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not use the fixed Chrome profile/);
});
