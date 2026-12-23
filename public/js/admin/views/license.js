// public/js/admin/views/license.js
// LICENSE_V1 — экран «Настройки → Активация программы».
//
// Три карточки:
//   · Состояние — активна ли программа и до какой даты, и код установки с
//     кнопкой «Копировать»: его клиника сообщает поставщику;
//   · Код активации — поле для кода, выданного поставщиком (администратору);
//   · Выдача кодов — ТОЛЬКО на машине поставщика (там есть закрытый ключ):
//     открывается паролем поставщика, выдаёт код под код установки клиента на
//     столько-то дней или до даты, ведёт журнал выданных кодов.
//
// Пароль поставщика — не пароль администратора: программу ставят клиникам, и
// администратор клиники не должен уметь выдавать коды.
import { h, Icon, PageHead, clear, toast } from '../ui.js';
import { tr } from '../i18n.js';
import { fetchLicense, activateCode, copyText } from '../license-guard.js';

const dmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : '');
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const errText = (e) => (e && e.message) || String(e);
const INPUT = { width: '100%', boxSizing: 'border-box', padding: '9px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', font: 'inherit', fontSize: '13.5px', background: '#fff' };
const MONO = { fontFamily: 'ui-monospace, Consolas, monospace', letterSpacing: '.05em' };

async function api(method, path, body) {
  try {
    const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { data: null, error: json.error || { message: 'HTTP ' + res.status }, status: res.status };
    return { data: json, error: null, status: res.status };
  } catch (e) { return { data: null, error: { message: String(e) }, status: 0 }; }
}

const isAdmin = () => !!(window.easymed && window.easymed.state && window.easymed.state.user && (window.easymed.state.user.is_admin || window.easymed.state.user.role === 'admin'));

export async function renderLicense(root, { onNavigate } = {}) {
  clear(root);
  // Состояние экрана переживает перерисовку: форма выдачи помнит набранное.
  const st = { status: null, vendor: null, error: '', issued: null, form: { installation_id: '', days: '', valid_until: '', note: '' }, changePw: false };
  const page = h('div', { class: 'fade-in', style: { maxWidth: '920px' } });
  root.appendChild(page);

  async function load() {
    st.status = await fetchLicense();
    st.error = st.status ? '' : tr('Не удалось загрузить');
    st.vendor = null;
    if (st.status && st.status.vendor_machine && isAdmin()) {
      const v = await api('GET', '/api/license/vendor');
      st.vendor = v.data || null;
    }
    paint();
  }

  function card(title, ...kids) {
    return h('div', { class: 'card', style: { padding: '18px 20px', marginBottom: '14px' } },
      h('div', { style: { fontSize: '11.5px', fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--ink-600)', marginBottom: '10px' } }, title),
      ...kids);
  }
  const fieldRow = (label, input) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: 'var(--ink-500)', minWidth: 0 } }, h('span', null, label), input);
  function input(field, { type = 'text', placeholder = null, value = '', oninput = null, mono = false } = {}) {
    const inp = h('input', { type, placeholder, autocomplete: 'off', spellcheck: 'false', dataset: { field }, style: mono ? { ...INPUT, ...MONO } : INPUT });
    inp.value = value;
    if (oninput) inp.addEventListener('input', () => oninput(inp.value));
    return inp;
  }

  // ---- состояние ----
  function stateLine(s) {
    switch (s.state) {
      case 'vendor':     return { tone: 'ok',   text: tr('Поставщик — на этой машине программа не требует активации.') };
      case 'active':     return { tone: 'ok',   text: tr('Действует до') + ' ' + dmy(s.valid_until) + ' · ' + fmt('осталось {n} дн.', { n: s.days_left }) };
      case 'expiring':   return { tone: 'warn', text: tr('Действует до') + ' ' + dmy(s.valid_until) + ' · ' + fmt('осталось {n} дн.', { n: s.days_left }) };
      case 'expired':    return { tone: 'crit', text: fmt('Срок истёк {date}', { date: dmy(s.valid_until) }) };
      case 'invalid':    return { tone: 'crit', text: tr('Код активации не проходит проверку') };
      case 'unverified': return { tone: 'crit', text: tr('Нет ключа поставщика — активация невозможна.') };
      default:           return { tone: 'crit', text: tr('Не активирована') };
    }
  }
  const TONE = { ok: 'var(--ok-700, #047857)', warn: 'var(--warn-700, #b45309)', crit: 'var(--crit-700, #b91c1c)' };

  function statusCard(s) {
    const line = stateLine(s);
    return card('Состояние',
      h('div', { style: { fontSize: '16px', fontWeight: 700, color: TONE[line.tone], marginBottom: '12px' } }, line.text),
      h('div', { style: { padding: '12px 14px', borderRadius: '12px', background: 'var(--ink-25, #f6f8fa)', border: '1px solid var(--ink-100)', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } },
        h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Код установки'),
        h('b', { style: { fontSize: '22px', ...MONO, letterSpacing: '.08em' } }, s.installation_id || '—'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(s.installation_id) }, 'Копировать')),
      h('p', { class: 'muted', style: { margin: '10px 0 0', fontSize: '12.5px', lineHeight: 1.5 } }, 'Сообщите код установки поставщику — код активации выдаётся под него.'));
  }

  // ---- ввод кода ----
  function activationCard(s) {
    if (!isAdmin()) return card('Код активации', h('p', { class: 'muted', style: { margin: 0, fontSize: '13px' } }, 'Ввести код может только администратор.'));
    const inp = input('code', { placeholder: 'Код активации', mono: true });
    const btn = h('button', { class: 'btn btn-primary', type: 'button', disabled: s.state === 'unverified' ? true : null }, Icon('Check', { size: 14 }), ' ', 'Активировать');
    btn.addEventListener('click', async () => {
      const code = String(inp.value || '').trim();
      if (!code) { toast(tr('Введите код активации.'), 'fail'); return; }
      btn.disabled = true;
      const r = await activateCode(code);
      btn.disabled = false;
      if (r.error) { toast(errText(r.error), 'fail'); return; }
      toast(fmt('Программа активирована до {date}', { date: dmy(r.status.valid_until) }), 'ok');
      window.dispatchEvent(new CustomEvent('license-changed', { detail: r.status }));
      await load();
    });
    return card('Код активации',
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'stretch' } }, inp, btn));
  }

  // ---- панель поставщика ----
  function vendorCard(v) {
    if (!v.password_set) return card('Выдача кодов (поставщик)', setPasswordForm());
    if (!v.unlocked) return card('Выдача кодов (поставщик)', unlockForm());
    return card('Выдача кодов (поставщик)', issueForm(), issuedBox(), st.issued ? issuedResult(st.issued) : null, journal(v.issued), vendorFooter());
  }

  function setPasswordForm() {
    const p1 = input('vendor_password', { type: 'password', placeholder: 'Пароль поставщика' });
    const p2 = input('vendor_password2', { type: 'password', placeholder: 'Повторите пароль' });
    const btn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Задать пароль');
    btn.addEventListener('click', async () => {
      if (String(p1.value).length < 8) { toast(tr('Пароль поставщика — не короче 8 знаков.'), 'fail'); return; }
      if (p1.value !== p2.value) { toast(tr('Пароли не совпадают.'), 'fail'); return; }
      btn.disabled = true;
      const r = await api('POST', '/api/license/vendor/password', { password: p1.value });
      btn.disabled = false;
      if (r.error) { toast(errText(r.error), 'fail'); return; }
      toast(tr('Пароль задан.'), 'ok');
      await load();
    });
    return h('div', null,
      h('div', { style: { fontWeight: 700, marginBottom: '4px' } }, 'Задайте пароль поставщика'),
      h('p', { class: 'muted', style: { margin: '0 0 10px', fontSize: '12.5px' } }, 'Этот пароль нужен только для выдачи кодов. Он не связан с паролями сотрудников.'),
      h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '10px', alignItems: 'end' } },
        fieldRow('Пароль поставщика', p1), fieldRow('Повторите пароль', p2), btn));
  }

  function unlockForm() {
    const pw = input('unlock_password', { type: 'password', placeholder: 'Пароль поставщика' });
    const btn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Открыть панель');
    const go = async () => {
      btn.disabled = true;
      const r = await api('POST', '/api/license/vendor/unlock', { password: pw.value });
      btn.disabled = false;
      if (r.error) { toast(errText(r.error), 'fail'); return; }
      toast(tr('Панель открыта на 30 минут.'), 'ok');
      await load();
    };
    btn.addEventListener('click', go);
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '10px', alignItems: 'end' } },
      fieldRow('Пароль поставщика', pw), btn);
  }

  function issueForm() {
    const f = st.form;
    const inst = input('client_installation_id', { placeholder: 'XXXX-XXXX', value: f.installation_id, mono: true, oninput: (v) => { f.installation_id = v; } });
    const days = input('days', { type: 'number', placeholder: '30', value: f.days, oninput: (v) => { f.days = v; } });
    const until = input('valid_until', { type: 'date', value: f.valid_until, oninput: (v) => { f.valid_until = v; } });
    until.addEventListener('change', () => { f.valid_until = until.value; });
    const note = input('note', { placeholder: 'Chilla Uyi', value: f.note, oninput: (v) => { f.note = v; } });
    const btn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Plus', { size: 14 }), ' ', 'Выдать код');
    btn.addEventListener('click', async () => {
      const body = { installation_id: f.installation_id, note: f.note };
      if (f.valid_until) body.valid_until = f.valid_until; else body.days = Number(f.days);
      btn.disabled = true;
      const r = await api('POST', '/api/license/vendor/issue', body);
      btn.disabled = false;
      if (r.error) { toast(errText(r.error), 'fail'); return; }
      st.issued = r.data;
      toast(tr('Код выдан'), 'ok');
      await load();
    });
    return h('div', { style: { display: 'grid', gridTemplateColumns: '1.2fr .7fr 1fr 1.4fr auto', gap: '10px', alignItems: 'end', marginBottom: '12px' } },
      fieldRow('Код установки клиента', inst), fieldRow('На сколько дней', days), fieldRow('или до даты', until), fieldRow('Клиника (для себя)', note), btn);
  }

  function issuedBox() { return null; }

  function issuedResult(r) {
    return h('div', { style: { padding: '14px 16px', borderRadius: '12px', background: 'var(--ok-50, #ecfdf5)', border: '1px solid var(--ok-200, #bde5cd)', marginBottom: '14px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '6px' } },
        h('b', null, 'Код выдан'),
        h('span', { class: 'muted', style: { fontSize: '12.5px' } }, r.installation_id + ' · ' + tr('Действует до') + ' ' + dmy(r.valid_until)),
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(r.code) }, 'Копировать код')),
      h('div', { style: { ...MONO, fontSize: '14px', wordBreak: 'break-all', lineHeight: 1.6, userSelect: 'all' } }, r.code),
      h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '12px' } }, 'Отправьте этот код клиенту — он вводит его в «Настройки → Активация программы».'));
  }

  function journal(issued) {
    const list = issued || [];
    if (!list.length) return h('p', { class: 'muted', style: { margin: '0 0 8px', fontSize: '12.5px' } }, 'Кодов ещё не выдавали.');
    const th = (t) => h('th', { style: { textAlign: 'left', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--ink-500)', padding: '6px 8px', borderBottom: '1px solid var(--ink-100)' } }, t);
    const td = (t, extra = {}) => h('td', { style: { padding: '6px 8px', borderBottom: '1px solid var(--ink-50)', fontSize: '12.5px', ...extra } }, t);
    return h('div', null,
      h('div', { style: { fontWeight: 700, margin: '4px 0 6px' } }, 'Выданные коды'),
      h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
        h('thead', null, h('tr', null, th('Дата'), th('Установка'), th('Действует до'), th('Клиника'), th(''))),
        h('tbody', null, ...list.slice(0, 50).map((e) => h('tr', null,
          td(dmy(e.issued_at)), td(e.installation_id, MONO), td(dmy(e.valid_until)), td(e.note || ''),
          td(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => copyText(e.code) }, 'Копировать код')))))));
  }

  function vendorFooter() {
    const lockBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { await api('POST', '/api/license/vendor/lock', {}); st.issued = null; await load(); } }, 'Закрыть панель');
    const pwBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { st.changePw = !st.changePw; paint(); } }, 'Сменить пароль');
    const row = h('div', { style: { display: 'flex', gap: '8px', marginTop: '14px', alignItems: 'center' } }, lockBtn, pwBtn);
    if (!st.changePw) return row;
    const cur = input('current_password', { type: 'password', placeholder: 'Текущий пароль' });
    const p1 = input('new_password', { type: 'password', placeholder: 'Новый пароль' });
    const p2 = input('new_password2', { type: 'password', placeholder: 'Повторите пароль' });
    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Сохранить пароль');
    save.addEventListener('click', async () => {
      if (String(p1.value).length < 8) { toast(tr('Пароль поставщика — не короче 8 знаков.'), 'fail'); return; }
      if (p1.value !== p2.value) { toast(tr('Пароли не совпадают.'), 'fail'); return; }
      const r = await api('POST', '/api/license/vendor/password', { current: cur.value, password: p1.value });
      if (r.error) { toast(errText(r.error), 'fail'); return; }
      toast(tr('Пароль изменён.'), 'ok');
      st.changePw = false;
      await load();
    });
    return h('div', null, row,
      h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: '10px', alignItems: 'end', marginTop: '10px' } },
        fieldRow('Текущий пароль', cur), fieldRow('Новый пароль', p1), fieldRow('Повторите пароль', p2), save));
  }

  function paint() {
    clear(page);
    page.appendChild(PageHead({
      title: 'Активация программы',
      subtitle: 'Код установки, срок действия и ввод кода активации',
      right: onNavigate ? [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => onNavigate('settings') }, 'К настройкам')] : [],
    }));
    if (!st.status) {
      page.appendChild(card('Состояние',
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center' } },
          h('span', { class: 'muted' }, st.error || tr('Не удалось загрузить')),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить'))));
      return;
    }
    page.appendChild(statusCard(st.status));
    if (!st.status.vendor_machine) page.appendChild(activationCard(st.status));
    if (st.vendor) page.appendChild(vendorCard(st.vendor));
  }

  paint();
  await load();
}
