// UPDATER_V1 — release versions are plain X.Y.Z, compared number by number:
// "2.10.0" is newer than "2.9.0" (a string compare gets this backwards).
export const VERSION_RE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;

export function isPlainVersion(v) {
  return typeof v === 'string' && VERSION_RE.test(v);
}

/** -1, 0 or 1. Never throws; a malformed segment counts as 0. */
export function compareVersions(a, b) {
  const pa = String(a ?? '').split('.').map((s) => (/^\d+$/.test(s) ? Number(s) : 0));
  const pb = String(b ?? '').split('.').map((s) => (/^\d+$/.test(s) ? Number(s) : 0));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Plain versions only, newest first. */
export function sortVersionsDesc(list) {
  return [...list].filter(isPlainVersion).sort((a, b) => compareVersions(b, a));
}
