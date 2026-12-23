// server/license/vendor-files.js
// LICENSE_V1 — файлы поставщика: закрытый ключ, пароль, журнал выданных кодов.
//
// Закрытый ключ лежит НЕ в папке программы, а в домашней папке пользователя
// (~/.easymed-vendor): программу клиенту ставят копированием папки, и ключ в
// ней уехал бы к клиенту вместе с программой. Машина, на которой этот ключ
// есть, — машина поставщика: на ней программа не требует активации, и только
// на ней открывается выдача кодов.
//
// Открытый ключ, наоборот, — часть программы (server/license/public-key.json):
// по нему каждая установка проверяет код активации.
//
// Пути можно переопределить переменными окружения — так тесты держат ключи во
// временной папке и не трогают ключ поставщика на этой машине.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_KEY_FILE = path.join(HERE, 'public-key.json');

export function vendorDir() {
  return process.env.EASYMED_VENDOR_DIR || path.join(os.homedir(), '.easymed-vendor');
}
export function publicKeyFile() {
  return process.env.EASYMED_PUBLIC_KEY_FILE || DEFAULT_PUBLIC_KEY_FILE;
}
const privateKeyPath = (dir) => path.join(dir || vendorDir(), 'private.key');
const vendorJsonPath = (dir) => path.join(dir || vendorDir(), 'vendor.json');

// Машина поставщика? Папку спрашиваем не чаще раза в несколько секунд: вопрос
// задаётся на каждом запросе к серверу.
let known = { dir: null, has: false, at: 0 };
export function hasPrivateKey() {
  const dir = vendorDir();
  const now = Date.now();
  if (known.dir === dir && now - known.at < 5000) return known.has;
  known = { dir, has: fs.existsSync(privateKeyPath(dir)), at: now };
  return known.has;
}

export function readPrivateKey(dir) {
  const file = privateKeyPath(dir);
  if (!fs.existsSync(file)) return null;
  return crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
}

export function readVendor(dir) {
  const file = vendorJsonPath(dir);
  let v = {};
  try { v = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { v = {}; }
  return { password_hash: v.password_hash || null, issued: Array.isArray(v.issued) ? v.issued : [] };
}

export function writeVendor(v, dir) {
  const d = dir || vendorDir();
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(vendorJsonPath(d), JSON.stringify({ password_hash: v.password_hash || null, issued: v.issued || [] }, null, 2), 'utf8');
}

/**
 * Создать пару ключей поставщика: закрытый — в папку поставщика, открытый —
 * файлом программы. Существующий закрытый ключ не перезаписывается без force:
 * коды, выданные старым ключом, новый открытый ключ не примет.
 */
export function generateVendorKeys({ dir, publicKeyFile: pub, force = false } = {}) {
  const d = dir || vendorDir();
  const pubFile = pub || publicKeyFile();
  if (!force && fs.existsSync(privateKeyPath(d))) throw new Error('Private key already exists: ' + privateKeyPath(d));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(privateKeyPath(d), privateKey.export({ type: 'pkcs8', format: 'pem' }), { encoding: 'utf8', mode: 0o600 });
  fs.mkdirSync(path.dirname(pubFile), { recursive: true });
  fs.writeFileSync(pubFile, JSON.stringify({
    algorithm: 'ed25519',
    public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    created_at: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8');
  if (!fs.existsSync(vendorJsonPath(d))) writeVendor({ password_hash: null, issued: [] }, d);
  known = { dir: null, has: false, at: 0 };
  return { privateKeyPath: privateKeyPath(d), publicKeyFile: pubFile };
}
