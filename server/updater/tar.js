import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// UPDATER_V1 — which tar, explicitly. Windows ships bsdtar in System32 (handles
// C:\ paths natively and rejects --force-local). Git Bash's GNU tar reads "C:" in a
// path as a remote host, so on Windows PATH is never consulted: no System32 tar,
// no update. Elsewhere plain `tar`.
export function tarCommand() {
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || process.env.windir || process.env.WINDIR || 'C:\\Windows';
    const sys = path.join(sysRoot, 'System32', 'tar.exe');
    if (!fs.existsSync(sys)) throw new Error('Windows tar.exe not found at ' + sys + ' (needs Windows 10 1803 or newer)');
    return { exe: sys, extra: [] };
  }
  return { exe: 'tar', extra: [] };
}

/** Gzipped tar of the files named (one relative POSIX path per line) in listFile. */
export function packFiles({ cwd, listFile, outFile }) {
  const { exe, extra } = tarCommand();
  execFileSync(exe, [...extra, '-czf', path.resolve(outFile), '-C', path.resolve(cwd), '-T', path.resolve(listFile)], {
    stdio: 'pipe', windowsHide: true,
  });
}

function unpackArgs(tarPath, destDir) {
  const { exe, extra } = tarCommand();
  return { exe, args: [...extra, '-xzf', path.resolve(tarPath), '-C', path.resolve(destDir)] };
}

/** Blocking. For the start-up CLI only; the running server uses unpackAsync. */
export function unpack({ tarPath, destDir }) {
  fs.mkdirSync(destDir, { recursive: true });
  const { exe, args } = unpackArgs(tarPath, destDir);
  execFileSync(exe, args, { stdio: 'pipe', windowsHide: true, timeout: 5 * 60 * 1000 });
}

/** Same extraction without blocking the event loop. */
export async function unpackAsync(tarPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const { exe, args } = unpackArgs(tarPath, destDir);
  await execFileAsync(exe, args, { windowsHide: true, timeout: 5 * 60 * 1000 });
}
