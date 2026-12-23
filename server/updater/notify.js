// UPDATER_V1 — one Telegram message to the owner. Plain text (no parse_mode),
// capped at 3500 characters (by code point, so an emoji is never cut), 10 s timeout.
// NEVER throws. The token is never logged or returned: on failure the result is
// false, and `onFail(reason)` gets only 'no-config', 'http <status>' or 'network'.
const TELEGRAM_API = 'https://api.telegram.org';

// The reply is not needed: its body is cancelled, so that its socket is closed now. A body
// left unread keeps the connection (and an update-cli process holding the update lock)
// alive until a timeout, however long a broken proxy keeps it open.
function discardBody(res) {
  try {
    const p = res && res.body && typeof res.body.cancel === 'function' ? res.body.cancel() : null;
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* already read or locked: nothing to free */ }
}

export async function notify(config, text, { fetchImpl = globalThis.fetch, apiBase = TELEGRAM_API, timeoutMs = 10000, onFail } = {}) {
  const fail = (reason) => { try { if (onFail) onFail(reason); } catch { /* ignore */ } return false; };
  if (!config || !config.telegram) return fail('no-config');
  try {
    const res = await fetchImpl(`${apiBase}/bot${config.telegram.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.telegram.chatId,
        text: Array.from(String(text)).slice(0, 3500).join(''),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    discardBody(res);
    if (res && res.ok) return true;
    return fail('http ' + (res && res.status));
  } catch {
    return fail('network');
  }
}
