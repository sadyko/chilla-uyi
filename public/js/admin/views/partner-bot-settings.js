// public/js/admin/views/partner-bot-settings.js
// TELEGRAM_PARTNER_BOT_V1 — «Медпредставители → Telegram-бот».
//
// Бот для врачей-источников (отдельный от пациентского). Врач открывает бота,
// отправляет свой номер кнопкой; если номер совпал с телефоном во
// «Врачах-источниках», бот подключается и сам пишет ему о каждом пришедшем
// пациенте: ФИО и услуги. Здесь — токен, проверка связи и кто подключён.
// Токен видит только администратор (сервер отдаёт лишь хвост).
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';

let root = null;

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

export async function renderPartnerBot(container) {
  root = h('div', { class: 'fade-in' }, h('div', { class: 'empty' }, 'Загрузка…'));
  container.appendChild(root);
  try { paint(await rpc('partner_bot_get')); }
  catch (e) {
    clear(root);
    root.appendChild(h('div', { class: 'empty' }, 'Не удалось загрузить: ' + e.message));
  }
}

function tile(label, value, kind) {
  return h('div', { class: 'fstat__tile' + (kind ? ' is-' + kind : '') },
    h('div', { class: 'fstat__n' }, String(value)), h('div', { class: 'fstat__l' }, label));
}

async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try { paint(await fn()); }
  catch (e) { toast(e.message, 'fail'); }
  finally { if (btn && btn.isConnected) btn.disabled = false; }
}

function paint(d) {
  clear(root);
  const s = d.settings;
  const hasToken = !!s.bot_token_hint;
  const ok = s.last_check_status === 'ok';
  const live = hasToken && ok && s.enabled;
  const botUrl = s.bot_username ? 'https://t.me/' + s.bot_username : '';

  // --- состояние и токен ---------------------------------------------------
  const tokenInp = h('input', { type: 'password', autocomplete: 'off', class: 'pbot__token',
    placeholder: hasToken ? 'Токен сохранён (…' + s.bot_token_hint + '). Вставьте новый, чтобы заменить' : '123456789:AA… — токен от @BotFather' });
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: (e) => {
    const tok = tokenInp.value.trim();
    if (!tok) { toast('Вставьте токен бота', 'fail'); return; }
    act(e.currentTarget, async () => {
      const r = await rpc('partner_bot_save', { bot_token: tok, enabled: 1 });
      toast(r.settings.last_check_status === 'ok' ? 'Бот подключён и включён' : 'Токен сохранён, но Telegram его не принял', r.settings.last_check_status === 'ok' ? 'ok' : 'fail');
      return r;
    });
  } }, 'Сохранить токен');
  const testBtn = hasToken ? h('button', { class: 'btn btn-outline', type: 'button',
    onclick: (e) => act(e.currentTarget, () => rpc('partner_bot_test')) }, Icon('Refresh', { size: 14 }), ' Проверить связь') : null;
  const enabledCb = h('input', { type: 'checkbox', checked: s.enabled ? '' : null, disabled: hasToken ? null : '' });
  enabledCb.addEventListener('change', () => act(null, () => rpc('partner_bot_save', { enabled: enabledCb.checked ? 1 : 0 })));

  const statusLine = !hasToken
    ? h('span', { class: 'tag' }, 'Не настроен')
    : !ok
      ? h('span', { class: 'tag tag-crit' }, s.last_check_status ? 'Ошибка связи' : 'Не проверен')
      : s.enabled ? h('span', { class: 'tag tag-ok' }, 'Работает') : h('span', { class: 'tag tag-warn' }, 'Выключен');

  root.appendChild(h('div', { class: 'card pbot' },
    h('div', { class: 'card-header' },
      h('h3', null, Icon('Bot', { size: 16 }), ' Бот для врачей-источников'),
      h('span', { class: 'grow' }), statusLine),
    h('div', { class: 'pbot__body' },
      s.bot_username ? h('div', { class: 'pbot__row' },
        h('span', { class: 'muted' }, 'Бот:'),
        h('a', { href: botUrl, target: '_blank', rel: 'noopener' }, '@' + s.bot_username)) : null,
      s.last_check_status === 'error' && s.last_check_error
        ? h('div', { class: 'pbot__err' }, s.last_check_error) : null,
      h('div', { class: 'pbot__row' }, tokenInp, saveBtn, testBtn),
      h('label', { class: 'pbot__row' }, enabledCb, h('span', null, 'Бот включён — отвечает врачам и отправляет уведомления')),
      h('div', { class: 'pbot__hint' },
        h('b', null, 'Как подключить бота. '),
        'Создайте бота в @BotFather (команда /newbot), скопируйте токен и вставьте сюда — связь проверится и бот включится сам. ',
        'Это должен быть ДРУГОЙ бот, не пациентский.'),
      h('div', { class: 'pbot__hint' },
        h('b', null, 'Как подключиться врачу. '),
        'Врач открывает ', botUrl ? h('a', { href: botUrl, target: '_blank', rel: 'noopener' }, '@' + s.bot_username) : 'бота',
        ', нажимает «Start» и отправляет свой номер кнопкой. Номер должен совпадать с телефоном врача во вкладке «Врачи-источники». ',
        'После этого, когда направленный им пациент придёт (визит отмечен «пришёл»), бот пришлёт ФИО пациента и список услуг — без цен. ',
        'Сообщение уходит через 2 минуты после последней добавленной услуги, о каждом визите один раз; о визитах до подключения врача бот не пишет.'))));

  // --- сводка ----------------------------------------------------------------
  const st = d.stats;
  root.appendChild(h('div', { class: 'fstat__row', style: { margin: '14px 0' } },
    tile('Активных врачей', st.doctors_active),
    tile('С телефоном в базе', st.doctors_with_phone),
    tile('Подключили бота', st.doctors_linked, 'ok'),
    tile('Без телефона — не смогут подключиться', st.doctors_active - st.doctors_with_phone, (st.doctors_active - st.doctors_with_phone) ? 'warn' : null),
    tile('Уведомлений за 30 дней', st.sent_30d),
    tile('Из них просмотрено', st.seen_30d)));

  // --- подключённые ----------------------------------------------------------
  const list = h('div', { class: 'card', style: { overflowX: 'auto' } },
    h('div', { class: 'card-header' }, h('h3', null, 'Подключённые'), h('span', { class: 'grow' }),
      h('span', { class: 'muted' }, String(d.links.length))));
  if (!d.links.length) {
    list.appendChild(h('div', { class: 'empty', style: { padding: '22px' } }, 'Пока никто не подключился.'));
  } else {
    list.appendChild(h('table', { class: 'tbl' },
      h('thead', null, h('tr', null,
        h('th', null, 'Кто'), h('th', null, 'Telegram'), h('th', null, 'Подключён'),
        h('th', { style: { textAlign: 'right' } }, 'Уведомлений'), h('th', null, 'Последнее'), h('th', null, ''))),
      h('tbody', null, ...d.links.map((l) => h('tr', null,
        h('td', null,
          h('div', { class: 'cell-strong' }, l.name || '—'),
          h('div', { class: 'muted', style: { fontSize: '12px' } },
            l.kind === 'medrep' ? 'медпредставитель' : ('врач-источник' + (l.code ? ' · № ' + l.code : '')))),
        h('td', null,
          h('div', null, l.tg_name || ''),
          h('div', { class: 'muted', style: { fontSize: '12px' } }, [l.tg_username ? '@' + l.tg_username : '', l.phone].filter(Boolean).join(' · ')),
          l.blocked_at ? h('span', { class: 'tag tag-crit' }, 'заблокировал бота') : null),
        h('td', null, fmtDateTime(l.linked_at)),
        h('td', { style: { textAlign: 'right' } }, l.kind === 'doctor' ? `${l.sent} / ${l.seen} ✓` : '—'),
        h('td', null, l.last_sent_at ? fmtDateTime(l.last_sent_at) : h('span', { class: 'muted' }, '—')),
        h('td', { style: { textAlign: 'right' } },
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: (e) => {
            if (!confirm(`Отключить «${l.name}» от бота? Уведомления перестанут приходить, пока он снова не отправит номер.`)) return;
            act(e.currentTarget, () => rpc('partner_bot_link_revoke', { id: l.id }));
          } }, 'Отключить')))))));
  }
  root.appendChild(list);
}
