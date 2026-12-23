import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — where releases come from (fixed: this program exists for one clinic)
// and data\update.json, written by setup: the OWNER's Telegram bot, not the
// clinic's patient bot, so reports go out even when the server is down.
export const REPO = 'sadyko/chilla-uyi';
export const GITHUB_API = 'https://api.github.com';

export function readUpdateConfig(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const t = v && v.telegram;
    const chat = t && (typeof t.chat_id === 'string' || typeof t.chat_id === 'number') ? String(t.chat_id) : '';
    if (t && typeof t.token === 'string' && t.token && chat) return { telegram: { token: t.token, chatId: chat } };
  } catch { /* missing or broken: no reports */ }
  return { telegram: null };
}

export function writeUpdateConfig(file, { token, chatId }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ telegram: { token: String(token), chat_id: String(chatId) } }, null, 2) + '\n', 'utf8');
}
