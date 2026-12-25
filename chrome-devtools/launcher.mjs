import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEFAULT_ENDPOINT, normalizeOwner, ownerFileFor} from './owner-state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
export const ENDPOINT = DEFAULT_ENDPOINT;
export const CONFIG_PATH = path.join(HERE, 'config', 'mcp.json');
export const PACKAGE_ROOT = path.join(HERE, 'node_modules', 'chrome-devtools-mcp');
export const UPSTREAM_BIN = path.join(PACKAGE_ROOT, 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js');
export const PATCH_MANIFEST = path.join(HERE, 'patches', 'patch-manifest.json');
export const PROFILE_DIR = path.join(REPO_ROOT, 'profiles', 'chrome');
const EXPECTED_VERSION = '1.17.0';
const PATCH_MARKER = 'AGENT_BROWSER_OWNER_PATCH_V1';

function fail(message, code = 2) {
  process.stderr.write(`[chrome-devtools-launcher] ${message}\n`);
  process.exit(code);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function verifyConfig() {
  if (!fs.existsSync(CONFIG_PATH)) fail(`config missing: ${CONFIG_PATH}`);
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (error) {
    fail(`config is not valid JSON: ${error.message}`);
  }
  if (config.browserUrl !== ENDPOINT) fail(`config.browserUrl must be ${ENDPOINT}`);
  for (const key of ['channel', 'executablePath', 'userDataDir', 'isolated', 'headless', 'autoConnect', 'wsEndpoint']) {
    if (config[key] !== undefined && config[key] !== null && config[key] !== false) {
      fail(`config must not set browser-launch option: ${key}`);
    }
  }
  for (const key of ['fileNavigations', 'usageStatistics', 'performanceCrux', 'allowUnrestrictedPaths', 'experimentalDevtools', 'experimentalVision', 'experimentalIncludeAllPages', 'memoryDebugging', 'categoryMemory', 'categoryNetworkMocks', 'categoryExtensions', 'categoryExperimentalThirdParty', 'categoryExperimentalWebmcp', 'categoryPwa', 'categoryWebauthn', 'devtoolsComments']) {
    if (config[key] !== false) fail(`config.${key} must be false`);
  }
  return config;
}

export function verifyUpstream() {
  if (!fs.existsSync(UPSTREAM_BIN)) fail(`upstream entry missing: ${UPSTREAM_BIN}; run npm ci in ${HERE}`);
  const packageJson = path.join(PACKAGE_ROOT, 'package.json');
  if (!fs.existsSync(packageJson)) fail(`upstream package.json missing: ${packageJson}`);
  const pkg = JSON.parse(fs.readFileSync(packageJson, 'utf8'));
  if (pkg.version !== EXPECTED_VERSION) fail(`expected chrome-devtools-mcp@${EXPECTED_VERSION}, got ${pkg.version}`);
  if (!fs.existsSync(PATCH_MANIFEST)) fail(`patch manifest missing: ${PATCH_MANIFEST}; run patches/apply-owner-patch.mjs`);
  const manifest = JSON.parse(fs.readFileSync(PATCH_MANIFEST, 'utf8'));
  if (manifest.version !== EXPECTED_VERSION) fail(`patch manifest version mismatch: ${manifest.version}`);
  for (const [rel, info] of Object.entries(manifest.files || {})) {
    const file = path.join(PACKAGE_ROOT, rel);
    if (!fs.existsSync(file)) fail(`patched file missing: ${file}`);
    const hash = sha256(file);
    if (hash !== info.patchedSha256) fail(`patched file hash mismatch: ${rel}; reinstall and reapply patch`);
    if (!fs.readFileSync(file, 'utf8').includes(PATCH_MARKER)) fail(`patch marker missing: ${rel}`);
  }
}

function probeChromeProcess() {
  const script = `$conn = Get-NetTCPConnection -LocalPort 9235 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $conn) { Write-Output '{"listener":false}'; exit 0 }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)"; [pscustomobject]@{listener=$true; pid=$p.ProcessId; name=$p.Name; commandLine=$p.CommandLine} | ConvertTo-Json -Compress`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
    return JSON.parse(line);
  } catch (error) {
    fail(`failed to verify Chrome listener on 9235: ${error.message}`);
  }
}

export async function verifyChromeEndpoint({fetchImpl = fetch, probeImpl = probeChromeProcess} = {}) {
  let response;
  try {
    response = await fetchImpl(`${ENDPOINT}/json/version`, {signal: AbortSignal.timeout(1500)});
  } catch {
    return {status: 'not-running'};
  }
  if (!response.ok) fail(`CDP endpoint ${ENDPOINT} returned HTTP ${response.status}`);
  let version;
  try {
    version = await response.json();
  } catch (error) {
    fail(`CDP endpoint returned invalid JSON: ${error.message}`);
  }
  const browser = String(version.Browser || '');
  if (!browser.startsWith('Chrome/')) fail(`endpoint is not Google Chrome: ${browser || '(unknown)'}`);
  const ws = String(version.webSocketDebuggerUrl || '');
  let wsUrl;
  try {
    wsUrl = new URL(ws);
  } catch {
    fail(`invalid webSocketDebuggerUrl from 9235: ${ws || '(empty)'}`);
  }
  if (!['127.0.0.1', 'localhost'].includes(wsUrl.hostname) || wsUrl.port !== '9235') {
    fail(`unexpected CDP WebSocket endpoint: ${ws}`);
  }
  const proc = probeImpl();
  if (!proc?.listener) fail(`port 9235 is not owned by a detectable Chrome listener`);
  if (String(proc.name || '').toLowerCase() !== 'chrome.exe') fail(`9235 listener is not chrome.exe: ${proc.name}`);
  const normalizedCmd = String(proc.commandLine || '').toLowerCase().replace(/"/g, '').replace(/\//g, '\\');
  const profileLower = PROFILE_DIR.toLowerCase();
  if (!normalizedCmd.includes('--remote-debugging-port=9235') || !normalizedCmd.includes(`--user-data-dir=${profileLower}`)) {
    fail(`9235 listener does not use the fixed Chrome profile ${PROFILE_DIR}; refusing to attach`);
  }
  return {status: 'verified', browser, pid: proc.pid};
}

async function main() {
  if (process.argv.length > 2) fail(`unexpected arguments: ${process.argv.slice(2).join(' ')}`, 2);
  verifyConfig();
  verifyUpstream();
  await verifyChromeEndpoint();

  const env = {...process.env};
  env.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS = '1';
  env.CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY = '1';
  env.BROWSER_OWNER_ENDPOINT = ENDPOINT;
  const rawOwner = (env.BROWSER_OWNER || '').trim();
  if (rawOwner) {
    env.BROWSER_OWNER = normalizeOwner(rawOwner);
    env.BROWSER_OWNER_FILE = ownerFileFor(ENDPOINT, env.BROWSER_OWNER);
  } else {
    delete env.BROWSER_OWNER_FILE;
  }

  const child = spawn(process.execPath, [UPSTREAM_BIN, '--config', CONFIG_PATH, '--browserUrl', ENDPOINT], {
    cwd: HERE,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  child.on('error', error => fail(`failed to start upstream: ${error.message}`, 3));
  const forward = signal => {
    try { child.kill(signal); } catch {}
  };
  process.once('SIGINT', () => forward('SIGINT'));
  process.once('SIGTERM', () => forward('SIGTERM'));
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => fail(`fatal: ${error.stack || error.message}`, 3));
}
