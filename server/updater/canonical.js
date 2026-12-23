// UPDATER_V1 — the exact bytes a release signature covers. Same rules as the
// easymed reference (server/services/control/canonical.js): keys sorted at every
// depth, undefined dropped, primitives via JSON.stringify. The signer
// (scripts/build-bundle.mjs) and the verifier (manifest.js) both use this one
// function, so they can never disagree about the text.
export function canonical(value) {
  if (Array.isArray(value)) {
    return '[' + value.map((item) => (item === undefined ? 'null' : canonical(item))).join(',') + ']';
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
    throw new TypeError('canonical: non-finite numbers and -0 cannot be signed');
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
