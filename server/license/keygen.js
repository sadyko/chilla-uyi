// server/license/keygen.js
// LICENSE_V1 — создать ключи поставщика. Запускается один раз, на машине поставщика:
//
//   node server/license/keygen.js            — создать пару ключей
//   node server/license/keygen.js --force    — заменить существующую (старые коды перестанут приниматься)
//
// Закрытый ключ — в ~/.easymed-vendor/private.key (НЕ в папке программы: её
// копируют клиентам). Открытый — в server/license/public-key.json: он часть
// программы, по нему каждая установка проверяет коды. После замены ключей
// клиентам нужна новая копия этого файла и новые коды.
import { generateVendorKeys, vendorDir, publicKeyFile } from './vendor-files.js';

const force = process.argv.includes('--force');
try {
  const r = generateVendorKeys({ force });
  console.log('Vendor keys created.');
  console.log('  private key (keep secret, back it up): ' + r.privateKeyPath);
  console.log('  public key  (part of the program):      ' + r.publicKeyFile);
  console.log('');
  console.log('This computer is now the vendor machine: the program runs here without activation,');
  console.log('and Settings -> «Активация программы» can issue codes (after a vendor password is set).');
} catch (e) {
  console.error(e.message);
  console.error('Vendor directory: ' + vendorDir() + '; public key file: ' + publicKeyFile());
  console.error('Run with --force to replace the existing keys (codes issued before will stop being accepted).');
  process.exit(1);
}
