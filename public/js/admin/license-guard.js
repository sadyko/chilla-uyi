// public/js/admin/license-guard.js
// LICENSE_V1 — заслон и предупреждение об активации в приложении.
//
// Программу ставят клинике на срок (см. server/license/license.js). Пока она
// не активирована или срок вышел, сервер отвечает license_expired, а здесь
// поверх всего стоит заслон: код установки (его сообщают поставщику), поле для
// кода активации — администратору, и «Выйти». За неделю до конца срока вверху
// рабочей области — полоса предупреждения.
//
// Заслон поднимается тремя путями: при входе (состояние спрашивается у сервера),
// по любому ответу license_expired во время работы (срок вышел, пока окно было
// открыто) и по событию license-changed, которое шлёт экран настроек после
// ввода кода.
import { h, Icon, toast } from './ui.js';
import { tr } from './i18n.js';

export const LOCKED_STATES = ['none', 'invalid', 'expired', 'unverified'];
export const isLockedState = (state) => LOCKED_STATES.includes(state);

let ctx = { isAdmin: false, onNavigate: null, onLogout: null };
let lockEl = null;
let bannerEl = null;
let wrapped = false;
let listening = false;
let refreshing = null;

// Для тестов: забыть состояние между сценариями (обёртка fetch остаётся).
export function __reset() { lockEl = null; bannerEl = null; refreshing = null; }

const dmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : '');
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));

export async function fetchLicense() {
  try {
    const res = await fetch('/api/license', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

export async function activateCode(code) {
  try {
    const res = await fetch('/api/license/activate', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { status: null, error: json.error || { message: 'HTTP ' + res.status } };
    return { status: json, error: null };
  } catch (e) { return { status: null, error: { message: String(e) } }; }
}

export function copyText(text) {
  const done = () => toast(tr('Скопировано'), 'ok');
  try {
    const p = navigator.clipboard && navigator.clipboard.writeText(String(text));
    if (p && p.then) p.then(done, () => toast(tr('Скопируйте вручную'), 'info')); else done();
  } catch { toast(tr('Скопируйте вручную'), 'info'); }
}

// ---------------------------------------------------------------------------
// Заслон
// ---------------------------------------------------------------------------
function lockTitle(status) {
  switch (status.state) {
    case 'expired':    return 'Срок действия программы истёк';
    case 'invalid':    return 'Код активации не проходит проверку';
    case 'unverified': return 'В программе нет ключа поставщика';
    default:           return 'Программа не активирована';
  }
}

export function renderLicenseLock(status) {
  removeLicenseLock();
  const err = h('div', { style: { color: 'var(--crit-700, #b91c1c)', fontSize: '12.5px', minHeight: '18px', marginTop: '6px' } });
  const codeInp = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Код активации', dataset: { field: 'code' },
    style: { width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px',
             font: 'inherit', fontSize: '14px', fontFamily: 'ui-monospace, Consolas, monospace', letterSpacing: '.04em' } });
  const activateBtn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' ', 'Активировать');
  activateBtn.addEventListener('click', async () => {
    const code = String(codeInp.value || '').trim();
    err.textContent = '';
    if (!code) { err.textContent = tr('Введите код активации.'); return; }
    activateBtn.disabled = true;
    const r = await activateCode(code);
    activateBtn.disabled = false;
    if (r.error) { err.textContent = r.error.message || String(r.error); return; }
    toast(fmt('Программа активирована до {date}', { date: dmy(r.status.valid_until) }), 'ok');
    apply(r.status);
    window.dispatchEvent(new CustomEvent('license-changed', { detail: r.status }));
  });

  const when = status.state === 'expired' && status.valid_until ? fmt('Действовала до {date}', { date: dmy(status.valid_until) }) : null;
  lockEl = h('div', { id: 'license-lock', role: 'dialog', 'aria-modal': 'true',
    style: { position: 'fixed', inset: '0', zIndex: '10000', background: 'rgba(11, 20, 24, .72)', backdropFilter: 'blur(3px)',
             display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' } },
    h('div', { class: 'card', style: { width: '580px', maxWidth: '100%', padding: '28px 30px 22px', borderRadius: '16px', boxShadow: '0 24px 60px rgba(0,0,0,.3)' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--warn-700, #b45309)' } },
        Icon('Warning', { size: 22 }),
        h('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 800, color: 'var(--ink-900)' } }, lockTitle(status))),
      when ? h('p', { class: 'muted', style: { margin: '6px 0 0', fontSize: '13px' } }, when) : null,
      h('div', { style: { margin: '18px 0 6px', padding: '12px 14px', borderRadius: '12px', background: 'var(--ink-25, #f6f8fa)', border: '1px solid var(--ink-100)',
                          display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } },
        h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Код установки'),
        h('b', { style: { fontSize: '22px', letterSpacing: '.08em', fontFamily: 'ui-monospace, Consolas, monospace' } }, status.installation_id || '—'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(status.installation_id) }, 'Копировать')),
      h('p', { style: { margin: '6px 0 14px', fontSize: '13px', lineHeight: 1.5 } }, 'Сообщите код установки поставщику и введите полученный код активации.'),
      ctx.isAdmin && status.state !== 'unverified'
        ? h('div', null, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'stretch' } }, codeInp, activateBtn), err)
        : h('p', { class: 'muted', style: { margin: '0 0 8px', fontSize: '13px' } }, 'Попросите администратора ввести код активации.'),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '14px' } },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { if (ctx.onLogout) ctx.onLogout(); } }, 'Выйти'))));
  document.body.appendChild(lockEl);
  return lockEl;
}

export function removeLicenseLock() {
  if (lockEl) { lockEl.remove(); lockEl = null; }
}

// ---------------------------------------------------------------------------
// Полоса предупреждения
// ---------------------------------------------------------------------------
export function renderLicenseBanner(status) {
  removeLicenseBanner();
  const n = Number(status.days_left);
  const head = n > 0 ? fmt('Срок действия программы истекает через {n} дн.', { n }) : tr('Срок действия программы истекает сегодня.');
  bannerEl = h('div', { id: 'license-banner',
    style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', padding: '10px 18px', fontSize: '13px',
             background: '#fff7ed', borderBottom: '1px solid #fed7aa', color: '#7c2d12' } },
    Icon('Warning', { size: 16 }),
    h('span', { style: { flex: 1, minWidth: '240px' } }, head + ' (' + dmy(status.valid_until) + '). ' + tr('Обратитесь к поставщику за новым кодом.')),
    ctx.isAdmin && ctx.onNavigate
      ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => ctx.onNavigate('license') }, 'Ввести код')
      : null);
  const root = document.getElementById('view-root');
  if (root && root.parentNode) root.parentNode.insertBefore(bannerEl, root);
  else document.body.appendChild(bannerEl);
  return bannerEl;
}

export function removeLicenseBanner() {
  if (bannerEl) { bannerEl.remove(); bannerEl = null; }
}

// ---------------------------------------------------------------------------
// Связка
// ---------------------------------------------------------------------------
function apply(status) {
  if (!status) return;
  if (isLockedState(status.state)) { removeLicenseBanner(); renderLicenseLock(status); return; }
  removeLicenseLock();
  if (status.state === 'expiring') renderLicenseBanner(status); else removeLicenseBanner();
}

function refresh() {
  if (!refreshing) refreshing = fetchLicense().then((s) => { refreshing = null; apply(s); });
  return refreshing;
}

// Любой ответ license_expired во время работы — срок вышел, пока окно было
// открыто. Обёртка над fetch одна на страницу.
function wrapFetch() {
  if (wrapped) return;
  wrapped = true;
  const orig = globalThis.fetch;
  globalThis.fetch = async function licenseAwareFetch(...args) {
    const res = await orig.apply(this, args);
    try {
      if (res && res.status === 403 && String(args[0]).includes('/api/') && !String(args[0]).includes('/api/license')) {
        const j = await res.clone().json().catch(() => null);
        if (j && j.error && j.error.code === 'license_expired') refresh();
      }
    } catch { /* ответ отдаём как есть */ }
    return res;
  };
}

/**
 * Включить заслон и полосу: спросить состояние и дальше следить за ним.
 * @param isAdmin     может ли этот пользователь вводить код
 * @param onNavigate  переход к экрану активации (кнопка на полосе)
 * @param onLogout    «Выйти» на заслоне
 */
export async function installLicenseGuard({ isAdmin = false, onNavigate = null, onLogout = null } = {}) {
  ctx = { isAdmin, onNavigate, onLogout };
  wrapFetch();
  if (!listening) {
    listening = true;
    window.addEventListener('license-changed', (e) => { if (e && e.detail) apply(e.detail); else refresh(); });
  }
  apply(await fetchLicense());
}
