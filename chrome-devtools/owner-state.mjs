import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_ENDPOINT = 'http://127.0.0.1:9235';

export function normalizeOwner(name) {
  let value = String(name || '').trim();
  if (!value) return 'default';
  const original = value;
  let sanitized = '';
  for (const ch of value) {
    if (/[\p{L}\p{N}]/u.test(ch) || ch === '.' || ch === '_' || ch === '-') sanitized += ch;
    else sanitized += '_';
  }
  value = sanitized.replace(/^\.+|\.+$/g, '');
  if (!value) {
    return `owner-${crypto.createHash('sha1').update(original, 'utf8').digest('hex').slice(0, 8)}`;
  }
  const chars = Array.from(value);
  if (value === original && chars.length <= 48) return value;
  const digest = crypto.createHash('sha256').update(original, 'utf8').digest('hex').slice(0, 10);
  return `${chars.slice(0, 36).join('')}-${digest}`;
}

export function endpointSlug(endpoint) {
  let value = String(endpoint || '').trim();
  value = value.replace(/^[a-zA-Z]+:\/\//, '').replace(/\/+$/, '');
  value = value.replace(/[^0-9A-Za-z._-]+/g, '_').replace(/^\.+|\.+$/g, '');
  return value || 'endpoint';
}

export function stateRoot() {
  const configured = (process.env.BROWSER_STATE_DIR || '').trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), 'browser-state');
}

export function ownerFileFor(endpoint, owner) {
  const normalizedOwner = normalizeOwner(owner);
  return path.join(stateRoot(), 'owners', endpointSlug(endpoint), `${normalizedOwner}.json`);
}

export function readWorktab(endpoint, owner) {
  try {
    const record = JSON.parse(fs.readFileSync(ownerFileFor(endpoint, owner), 'utf8'));
    return typeof record?.targetId === 'string' && record.targetId ? record.targetId : undefined;
  } catch {
    return undefined;
  }
}

function localIso() {
  const date = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function writeWorktab(endpoint, owner, targetId) {
  const file = ownerFileFor(endpoint, owner);
  try {
    if (!targetId) {
      try { fs.unlinkSync(file); } catch {}
      return;
    }
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const record = {
      owner: normalizeOwner(owner),
      endpoint,
      targetId,
      updatedAt: localIso(),
    };
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(temp, file);
  } catch {}
}
