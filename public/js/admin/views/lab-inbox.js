// LIS_INGEST_V1 — лоток «Необработанные»: результаты, не нашедшие заказ.
//
// Экран существует ради одного действия: лаборант видит пришедший результат,
// узнаёт пробу по сырому сообщению и привязывает её к заказу. Без этого экрана
// весь приём с анализаторов — молчаливая яма: данные сохраняются, но никто о
// них не знает, а пациенту назначают повторный забор крови.
//
// Отдельным модулем, а не внутри laboratory.js: тот и так на 900 строк и
// занят очередью проб. Здесь другая работа и другой читатель — не «кто
// следующий на забор», а «что прибор прислал мимо».

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, fmtDateTime } from '../ui.js';
import { MIN_DIGITS } from '../../shared/lab-sample-id.js';
import { openModal } from '../modal-shell.js?v=mshell1';

const STATUS_RU = {
  unmatched: 'заказ не найден',
  unmapped: 'коды анализов не распознаны',
  rejected: 'сообщение не разобрано',
  applied: 'разложено',
};
const STATUS_COLOR = {
  unmatched: 'var(--warn-700, #b45309)',
  unmapped: 'var(--warn-700, #b45309)',
  rejected: 'var(--crit-600, #dc2626)',
  applied: 'var(--ok-700, #047857)',
};

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || 'Не удалось выполнить запрос.');
  return data;
}

// Сколько лежит в лотке — для значка в «Лаборатории». Тихо: отсутствие ответа
// не должно мешать работе с очередью проб.
export async function inboxCount() {
  try { return (await rpc('lab_inbox_count')).open || 0; } catch { return 0; }
}

export async function openLabInbox({ onChange } = {}) {
  // MODAL_SHELL_V1 — тот же каркас, что у «Анализаторов»: своя разметка здесь
  // разъехалась бы с CSS ровно так же.
  const { body } = openModal({
    title: 'Необработанные результаты', icon: 'Flask', width: '860px',
  });
  body.appendChild(h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0' } },
    'Сюда попадает всё, что прибор прислал, а EasyMed Light не смог разложить по заказу. '
    + 'Ничего не потеряно: найдите пробу по сообщению и привяжите к заказу.'));
  const list = h('div', { style: { display: 'grid', gap: '10px' } });
  body.appendChild(list);

  async function reload() {
    clear(list);
    list.appendChild(h('div', { class: 'muted', style: { padding: '14px' } }, 'Загрузка…'));
    let data;
    try { data = await rpc('lab_inbox_list'); }
    catch (e) { clear(list); list.appendChild(h('div', { class: 'empty' }, e.message)); return; }

    clear(list);
    if (!data.rows.length) {
      list.appendChild(h('div', { class: 'empty' },
        'Лоток пуст — всё, что прислали приборы, разложено по заказам.'));
      return;
    }
    for (const r of data.rows) list.appendChild(messageCard(r));
  }

  function messageCard(r) {
    const rawBox = h('pre', {
      style: {
        display: 'none', margin: '8px 0 0', padding: '10px 12px', maxHeight: '220px', overflow: 'auto',
        background: 'var(--ink-25, #f8fafa)', border: '1px solid var(--ink-100)', borderRadius: '8px',
        fontSize: '11.5px', lineHeight: '1.5', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
      },
    }, String(r.raw || '').replace(/\r/g, '\n'));

    const toggle = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => {
      const on = rawBox.style.display === 'none';
      rawBox.style.display = on ? 'block' : 'none';
      toggle.textContent = on ? 'Скрыть сообщение' : 'Показать сообщение';
    } }, 'Показать сообщение');

    // Номер с этикетки вводится руками: смысл лотка в том, что машина
    // прочитать его не смогла. Принимаем и LAB-000123, и просто число.
    const orderInp = h('input', {
      class: 'inp', placeholder: 'LAB-000123',
      style: { width: '150px', height: '32px', fontSize: '12.5px' },
    });
    orderInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') attach(); });

    const attachBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => attach() },
      'Привязать');

    async function attach() {
      const order = orderInp.value.trim();
      if (!order) return toast('Введите номер заказа с этикетки.', 'fail');
      attachBtn.disabled = true;
      try {
        const res = await rpc('lab_inbox_attach', { id: r.id, order });
        toast(res.status === 'applied'
          ? `Результат записан в заказ ${res.visit_service_id}.`
          : `Привязано к заказу ${res.visit_service_id}: ${res.detail}`, 'ok');
        if (onChange) onChange();
        await reload();
      } catch (e) {
        toast(e.message, 'fail');
        attachBtn.disabled = false;
      }
    }

    async function dismiss() {
      // Спрашиваем ПРИЧИНУ, а не просто подтверждение: убранное из лотка
      // сообщение больше никто не увидит, и через месяц вопрос «куда делся
      // результат» должен иметь ответ в базе.
      const why = window.prompt(
        'Убрать из лотка без записи в бланк?\n\n'
        + 'Напишите причину — она останется в истории (контроль качества, чужая пробирка, пробный прогон):', '');
      if (why === null) return;
      try {
        await rpc('lab_inbox_dismiss', { id: r.id, reason: why });
        toast('Убрано из лотка.', 'ok');
        if (onChange) onChange();
        await reload();
      } catch (e) { toast(e.message, 'fail'); }
    }

    // EASYMED_REVIEW lab-diagnostics-8 — неразобранному ('rejected') привязывать
    // нечего: результатов в нём нет, сервер такую привязку отклоняет.
    const needsOrder = r.status === 'unmatched';

    return h('div', {
      style: {
        border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '12px 14px',
        background: 'var(--white, #fff)',
      },
    },
      h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap' } },
        h('b', { style: { fontSize: '13.5px' } }, r.device || 'Анализатор'),
        h('span', { class: 'muted', style: { fontSize: '11.5px' } }, fmtDateTime(r.received_at)),
        r.sample_id
          ? h('span', { class: 'num', style: { fontSize: '12px' } }, 'проба ' + r.sample_id)
          : h('span', { class: 'muted', style: { fontSize: '12px' } }, 'номер пробы не прислан'),
        h('span', { style: { marginLeft: 'auto', fontSize: '12px', fontWeight: 700, color: STATUS_COLOR[r.status] || 'var(--ink-600)' } },
          STATUS_RU[r.status] || r.status)),

      h('div', { style: { fontSize: '12.5px', color: 'var(--ink-700)', marginTop: '4px' } }, r.detail || ''),

      r.patient
        ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '2px' } },
            'заказ: ' + r.patient + ' · ' + (r.service || ''))
        : null,

      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' } },
        needsOrder ? orderInp : null,
        needsOrder ? attachBtn : null,
        toggle,
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: dismiss }, 'Убрать')),

      needsOrder
        ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '6px' } },
            `Номер с этикетки: LAB- и ${MIN_DIGITS} цифр. Короткий номер на экране прибора — это его собственный счётчик, не номер заказа.`)
        : null,

      rawBox);
  }

  await reload();
}
