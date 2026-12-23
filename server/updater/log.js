import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — one line per event in data\update.log. Logging never breaks updating.
// Past MAX_LOG_BYTES the file is renamed to <file>.1 (replacing an older .1) and a new one starts.
export const MAX_LOG_BYTES = 1024 * 1024;

export function makeLogger(file, { echo = true, maxBytes = MAX_LOG_BYTES } = {}) {
  return function log(message) {
    if (echo) console.log('[updater] ' + message);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > maxBytes) {
          fs.rmSync(file + '.1', { force: true });
          fs.renameSync(file, file + '.1');
        }
      } catch { /* no log yet, or cannot rotate: keep appending */ }
      fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8');
    } catch { /* disk full, read-only, or the path is a folder: say nothing, keep going */ }
  };
}
