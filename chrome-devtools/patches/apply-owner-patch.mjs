import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, '..', 'node_modules', 'chrome-devtools-mcp');
const PACKAGE_JSON = path.join(PACKAGE_ROOT, 'package.json');
const MANIFEST = path.join(HERE, 'patch-manifest.json');
const VERSION = '1.17.0';
const MARKER = 'AGENT_BROWSER_OWNER_PATCH_V1';

const MCP_CONTEXT_OLD_IMPORTS = `import fs from 'node:fs/promises';
import os from 'node:os';`;
const MCP_CONTEXT_NEW_IMPORTS = `import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';`;

const MCP_CONTEXT_OLD_HELPERS = `let nextPageId = 1;`;
const MCP_CONTEXT_NEW_HELPERS = `let nextPageId = 1;
// ${MARKER}
const OWNER_ENDPOINT_DEFAULT = 'http://127.0.0.1:9235';
function ownerLocalIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return \`\${d.getFullYear()}-\${p(d.getMonth() + 1)}-\${p(d.getDate())}T\${p(d.getHours())}:\${p(d.getMinutes())}:\${p(d.getSeconds())}\`;
}
function ownerNormalize(name) {
    let s = String(name || '').trim();
    if (!s)
        return 'default';
    const original = s;
    let out = '';
    for (const ch of s) {
        if (/[\\p{L}\\p{N}]/u.test(ch) || ch === '.' || ch === '_' || ch === '-')
            out += ch;
        else
            out += '_';
    }
    s = out.replace(/^\\.+|\\.+$/g, '');
    if (!s)
        return 'owner-' + crypto.createHash('sha1').update(original, 'utf8').digest('hex').slice(0, 8);
    const chars = Array.from(s);
    if (s === original && chars.length <= 48)
        return s;
    const digest = crypto.createHash('sha256').update(original, 'utf8').digest('hex').slice(0, 10);
    return \`\${chars.slice(0, 36).join('')}-\${digest}\`;
}
function ownerEndpointSlug(endpoint) {
    let s = String(endpoint || '').trim();
    s = s.replace(/^[a-zA-Z]+:\\/\\//, '').replace(/\\/+$/, '');
    s = s.replace(/[^0-9A-Za-z._-]+/g, '_').replace(/^\\.+|\\.+$/g, '');
    return s || 'endpoint';
}
function ownerStateRoot() {
    const env = (process.env.BROWSER_STATE_DIR || '').trim();
    if (env)
        return path.resolve(env);
    return path.join(os.homedir(), 'browser-state');
}
function ownerEndpoint() {
    return (process.env.BROWSER_OWNER_ENDPOINT || OWNER_ENDPOINT_DEFAULT).trim() || OWNER_ENDPOINT_DEFAULT;
}
function ownerFile() {
    const explicit = (process.env.BROWSER_OWNER_FILE || '').trim();
    if (explicit)
        return path.resolve(explicit);
    const owner = ownerNormalize(process.env.BROWSER_OWNER || 'default');
    const endpoint = ownerEndpoint();
    return path.join(ownerStateRoot(), 'owners', ownerEndpointSlug(endpoint), owner + '.json');
}
function ownerReadTarget(file) {
    try {
        const rec = JSON.parse(fsSync.readFileSync(file, 'utf8'));
        return typeof rec?.targetId === 'string' && rec.targetId ? rec.targetId : undefined;
    }
    catch {
        return undefined;
    }
}
function ownerWriteTarget(file, owner, endpoint, targetId) {
    try {
        if (!targetId) {
            try { fsSync.unlinkSync(file); } catch {}
            return;
        }
        fsSync.mkdirSync(path.dirname(file), {recursive: true});
        const rec = {owner, endpoint, targetId, updatedAt: ownerLocalIso()};
        const tmp = \`\${file}.tmp-\${process.pid}-\${Date.now()}\`;
        fsSync.writeFileSync(tmp, JSON.stringify(rec, null, 2), 'utf8');
        fsSync.renameSync(tmp, file);
    }
    catch {}
}
function ownerTargetIdOf(target) {
    try {
        const info = target?._getTargetInfo?.();
        if (info && typeof info.targetId === 'string')
            return info.targetId;
    }
    catch {}
    return typeof target?._targetId === 'string' ? target._targetId : undefined;
}`;

const MCP_CONTEXT_OLD_FIELDS = `    #heapSnapshotManager;
    #roots = undefined;
    constructor(logger, options, locatorClass) {`;
const MCP_CONTEXT_NEW_FIELDS = `    #heapSnapshotManager;
    #roots = undefined;
    // ${MARKER}
    #ownerFile = undefined;
    #ownerName = 'default';
    #ownerEndpoint = OWNER_ENDPOINT_DEFAULT;
    #ownerTargetId = undefined;
    constructor(logger, options, locatorClass) {`;

const MCP_CONTEXT_OLD_CTOR = `        this.#heapSnapshotManager = options.heapSnapshotManager;
    }
    /**
     * The browser of the current connection. Throws if no browser connection was`;
const MCP_CONTEXT_NEW_CTOR = `        this.#heapSnapshotManager = options.heapSnapshotManager;
        this.#refreshOwnerTarget();
    }
    #refreshOwnerTarget() {
        this.#ownerFile = ownerFile();
        this.#ownerName = ownerNormalize(process.env.BROWSER_OWNER || 'default');
        this.#ownerEndpoint = ownerEndpoint();
        this.#ownerTargetId = ownerReadTarget(this.#ownerFile);
        return this.#ownerTargetId;
    }
    #setOwnerTarget(targetId) {
        if (!targetId)
            throw new Error('Could not determine owned page targetId');
        this.#ownerTargetId = targetId;
        this.#ownerFile = ownerFile();
        ownerWriteTarget(this.#ownerFile, this.#ownerName, this.#ownerEndpoint, targetId);
    }
    #clearOwnerTarget() {
        this.#ownerTargetId = undefined;
        this.#ownerFile = ownerFile();
        ownerWriteTarget(this.#ownerFile, this.#ownerName, this.#ownerEndpoint, undefined);
    }
    #ownerHasLivePage() {
        if (!this.#ownerTargetId)
            return false;
        try {
            return this.browser.targets().some((target) => {
                const type = target.type();
                return (type === 'page' || type === 'tab') && ownerTargetIdOf(target) === this.#ownerTargetId;
            });
        }
        catch {
            return false;
        }
    }
    /**
     * The browser of the current connection. Throws if no browser connection was`;

const MCP_CONTEXT_OLD_NEW_PAGE = `    async newPage(background, isolatedContextName) {
        let page;
        if (isolatedContextName !== undefined) {
            let ctx = this.#isolatedContexts.get(isolatedContextName);
            if (!ctx) {
                ctx = await this.browser.createBrowserContext();
                this.#isolatedContexts.set(isolatedContextName, ctx);
            }
            page = await ctx.newPage({ background });
        }
        else {
            page = await this.browser.newPage({ background });
        }
        const mcpPage = this.#createMcpPage(page.target());
        await mcpPage.init({ emulateFocus: true });
        this.selectPage(mcpPage);
        await this.createPagesSnapshot();
        return mcpPage;
    }
    async closePage(pageId) {
        const page = this.getPageById(pageId);
        if (this.#mcpPages.size === 1) {
            throw new Error(CLOSE_PAGE_ERROR);
        }
        this.#mcpPages.delete(page.target);
        await page.close();
    }`;
const MCP_CONTEXT_NEW_NEW_PAGE = `    async newPage(background, isolatedContextName) {
        this.#refreshOwnerTarget();
        if (this.#ownerTargetId && this.#ownerHasLivePage()) {
            throw new Error(\`owner \${this.#ownerName} already has an open page; reuse it with navigate_page or close_page first\`);
        }
        let page;
        if (isolatedContextName !== undefined) {
            let ctx = this.#isolatedContexts.get(isolatedContextName);
            if (!ctx) {
                ctx = await this.browser.createBrowserContext();
                this.#isolatedContexts.set(isolatedContextName, ctx);
            }
            page = await ctx.newPage({ background });
        }
        else {
            page = await this.browser.newPage({ background });
        }
        const mcpPage = this.#createMcpPage(page.target());
        await mcpPage.init({ emulateFocus: true });
        this.selectPage(mcpPage);
        const newTargetId = ownerTargetIdOf(page.target()) || mcpPage.targetId;
        this.#setOwnerTarget(newTargetId);
        await this.createPagesSnapshot();
        return mcpPage;
    }
    async closePage(pageId) {
        this.#refreshOwnerTarget();
        const page = this.getPageById(pageId);
        const pageTargetId = ownerTargetIdOf(page.target);
        if (pageTargetId && this.#ownerTargetId && pageTargetId !== this.#ownerTargetId) {
            throw new Error('Cannot close a page not owned by this agent');
        }
        const regularPages = this.browser.targets().filter((target) => {
            const type = target.type();
            if (type !== 'page' && type !== 'tab')
                return false;
            const url = target.url() || '';
            return !url.startsWith('chrome-extension://') && !url.startsWith('devtools://');
        });
        if (regularPages.length <= 1) {
            throw new Error(CLOSE_PAGE_ERROR);
        }
        this.#mcpPages.delete(page.target);
        try {
            await page.close();
        }
        catch (error) {
            this.#mcpPages.set(page.target, page);
            throw error;
        }
        this.#clearOwnerTarget();
    }`;

const MCP_CONTEXT_OLD_SNAPSHOT = `            if (!this.#browser) {
                return [];
            }
            const guard = __addDisposableResource(env_1, await this.#pagesSnapshotMutex.acquire(), false);`;
const MCP_CONTEXT_NEW_SNAPSHOT = `            if (!this.#browser) {
                return [];
            }
            this.#refreshOwnerTarget();
            const guard = __addDisposableResource(env_1, await this.#pagesSnapshotMutex.acquire(), false);`;

const MCP_CONTEXT_OLD_IS_PAGE = `    #isPageTarget(target) {
        if (target.subtype()) {
            return false;
        }
        const existingMcpPage = this.#mcpPages.get(target) ??`;
const MCP_CONTEXT_NEW_IS_PAGE = `    #isPageTarget(target) {
        if (target.subtype()) {
            return false;
        }
        const ownedTargetId = this.#ownerTargetId || this.#refreshOwnerTarget();
        if (!ownedTargetId) {
            return false;
        }
        const targetId = ownerTargetIdOf(target);
        if (!targetId || targetId !== ownedTargetId) {
            return false;
        }
        const existingMcpPage = this.#mcpPages.get(target) ??`;

const INDEX_OLD_ONINIT = `        this.server.server.oninitialized = () => {
            const clientName = this.server.server.getClientVersion()?.name;
            if (clientName) {
                ClearcutLogger.get()?.setClientName(clientName);
            }`;
const INDEX_NEW_ONINIT = `        this.server.server.oninitialized = () => {
            // ${MARKER}
            const clientName = this.server.server.getClientVersion()?.name;
            if (!process.env.BROWSER_OWNER && clientName) {
                process.env.BROWSER_OWNER = clientName;
            }
            if (!process.env.BROWSER_OWNER_ENDPOINT) {
                process.env.BROWSER_OWNER_ENDPOINT = 'http://127.0.0.1:9235';
            }
            if (clientName) {
                ClearcutLogger.get()?.setClientName(clientName);
            }`;

const TARGETS = [
  {
    rel: 'out/Default/gen/src/McpContext.js',
    originalSha256: '45b4c381604bbea2a5492ffdd491e6cb2a3f34da537cd646239c8217f989cdba',
    replacements: [
      [MCP_CONTEXT_OLD_IMPORTS, MCP_CONTEXT_NEW_IMPORTS],
      [MCP_CONTEXT_OLD_HELPERS, MCP_CONTEXT_NEW_HELPERS],
      [MCP_CONTEXT_OLD_FIELDS, MCP_CONTEXT_NEW_FIELDS],
      [MCP_CONTEXT_OLD_CTOR, MCP_CONTEXT_NEW_CTOR],
      [MCP_CONTEXT_OLD_NEW_PAGE, MCP_CONTEXT_NEW_NEW_PAGE],
      [MCP_CONTEXT_OLD_SNAPSHOT, MCP_CONTEXT_NEW_SNAPSHOT],
      [MCP_CONTEXT_OLD_IS_PAGE, MCP_CONTEXT_NEW_IS_PAGE],
    ],
  },
  {
    rel: 'out/Default/gen/src/index.js',
    originalSha256: '6098afc2349ace139ef9964bcd1f569722d5ef07d9f6e96d620816dae616ae92',
    replacements: [[INDEX_OLD_ONINIT, INDEX_NEW_ONINIT]],
  },
];

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fail(message) {
  console.error(`[owner-patch] ${message}`);
  process.exit(1);
}

function replaceOnce(text, oldText, newText, label) {
  const first = text.indexOf(oldText);
  if (first === -1) fail(`target snippet not found: ${label}`);
  if (text.indexOf(oldText, first + 1) !== -1) fail(`target snippet matched more than once: ${label}`);
  return text.slice(0, first) + newText + text.slice(first + oldText.length);
}

function checkVersion() {
  if (!fs.existsSync(PACKAGE_JSON)) fail(`package not installed: ${PACKAGE_JSON}`);
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8'));
  if (pkg.version !== VERSION) fail(`expected chrome-devtools-mcp@${VERSION}, got ${pkg.version}`);
}

function checkPatched() {
  checkVersion();
  if (!fs.existsSync(MANIFEST)) fail('patch manifest missing; run patches/apply-owner-patch.mjs first');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  if (manifest.version !== VERSION) fail(`patch manifest version mismatch: ${manifest.version}`);
  for (const target of TARGETS) {
    const file = path.join(PACKAGE_ROOT, target.rel);
    if (!fs.existsSync(file)) fail(`patched file missing: ${file}`);
    const expected = manifest.files?.[target.rel]?.patchedSha256;
    const actual = sha256File(file);
    if (!expected || actual !== expected) fail(`patched file hash mismatch: ${target.rel}`);
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(MARKER)) fail(`patch marker missing: ${target.rel}`);
  }
  console.log(`[owner-patch] OK: chrome-devtools-mcp@${VERSION} patched and verified`);
}

function applyPatch() {
  checkVersion();
  if (process.argv.includes('--check')) {
    checkPatched();
    return;
  }
  let already = false;
  try {
    if (fs.existsSync(MANIFEST)) {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
      already = manifest.version === VERSION && TARGETS.every((target) => {
        const file = path.join(PACKAGE_ROOT, target.rel);
        return fs.existsSync(file) && sha256File(file) === manifest.files?.[target.rel]?.patchedSha256;
      });
    }
  } catch {}
  if (already) {
    console.log(`[owner-patch] already patched: chrome-devtools-mcp@${VERSION}`);
    return;
  }
  const manifest = {version: VERSION, marker: MARKER, files: {}};
  for (const target of TARGETS) {
    const file = path.join(PACKAGE_ROOT, target.rel);
    if (!fs.existsSync(file)) fail(`target file missing: ${file}`);
    const originalHash = sha256File(file);
    if (originalHash !== target.originalSha256) {
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes(MARKER)) fail(`incomplete or stale patch detected for ${target.rel}; reinstall chrome-devtools-mcp@${VERSION} then rerun`);
      fail(`unexpected source hash for ${target.rel}: ${originalHash}`);
    }
    let text = fs.readFileSync(file, 'utf8');
    for (const [index, [oldText, newText]] of target.replacements.entries()) {
      text = replaceOnce(text, oldText, newText, `${target.rel}#${index + 1}`);
    }
    fs.writeFileSync(file, text, 'utf8');
    manifest.files[target.rel] = {
      originalSha256: originalHash,
      patchedSha256: sha256File(file),
    };
    console.log(`[owner-patch] patched ${target.rel}`);
  }
  manifest.generatedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  checkPatched();
}

applyPatch();
