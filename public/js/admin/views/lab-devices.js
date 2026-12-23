// LIS_DEVICES_V1 — «Анализаторы»: кто на связи и что присылает.
//
// Экран отвечает на вопрос, который в лаборатории задают каждый день:
// «прибор ещё шлёт?». Без него молчащий анализатор НЕВИДИМ — результатов
// просто нет, и это выглядит в точности как «сегодня не назначали анализы».
// Так теряют день, а иногда три.
//
// Поэтому первым делом здесь тишина, а не список. И вторым — исходы: прибор
// может исправно слать и при этом всё класть мимо заказов, если на пробирках
// не те этикетки. «Работает» и «работает правильно» — разные вопросы.

import { supabase } from '../../supabase.js';
import { h, clear, toast } from '../ui.js';
import { openModal } from '../modal-shell.js?v=mshell1';

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || 'Не удалось выполнить запрос.');
  return data;
}

const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  return b === 1 ? one : many;
};

function silence(d, quietHours) {
  if (d.hours_silent == null) return { text: 'ни одного сообщения', bad: true };
  if (d.hours_silent < 1) return { text: 'на связи', bad: false };
  if (d.hours_silent < quietHours) {
    return { text: `${d.hours_silent} ${plural(d.hours_silent, 'час', 'часа', 'часов')} назад`, bad: false };
  }
  const days = Math.floor(d.hours_silent / 24);
  return {
    text: days >= 1
      ? `молчит ${days} ${plural(days, 'день', 'дня', 'дней')}`
      : `молчит ${d.hours_silent} ${plural(d.hours_silent, 'час', 'часа', 'часов')}`,
    bad: true,
  };
}

export async function openLabDevices() {
  // MODAL_SHELL_V1 — каркас общий, и он же задаёт compact: иначе admin.css
  // раскрыл бы окно во весь экран, и шесть строк висели бы в полутора экранах
  // белого поля.
  const { body } = openModal({ title: 'Анализаторы', icon: 'Activity', width: '720px' });

  async function reload() {
    clear(body);
    body.appendChild(h('div', { class: 'muted', style: { padding: '10px 2px', fontSize: '12.5px' } }, 'Загрузка…'));
    let data, maps;
    try {
      [data, maps] = await Promise.all([rpc('lab_devices_list'), rpc('lab_device_map_list')]);
    } catch (e) {
      clear(body);
      body.appendChild(h('div', { class: 'empty' }, e.message));
      return;
    }

    clear(body);
    if (!data.devices.length) {
      // Пустой экран говорит, ЧТО делать, а не только что пусто: прибор
      // заводится сам, и искать кнопку «добавить» незачем.
      body.appendChild(h('div', { class: 'labdev-empty' },
        h('b', null, 'Приборов пока нет'),
        h('span', null, 'Анализатор появится здесь сам после первого сообщения.')));
    } else {
      body.appendChild(summary(data.devices, data.quiet_hours));
      body.appendChild(h('div', null, ...data.devices.map((d) => deviceRow(d, data.quiet_hours))));
    }
    body.appendChild(mapBox(maps.rows || []));
  }

  // Сводка впереди списка: экран открывают с вопросом «всё ли шлёт», и ответ
  // на него не должен требовать пересчёта строк глазами. Молчащие названы
  // отдельным числом и только когда они есть — ноль красным цветом тревожил бы
  // зря.
  function summary(devices, quietHours) {
    const quiet = devices.filter((d) => silence(d, quietHours).bad).length;
    const live = devices.length - quiet;
    const stat = (n, label, cls) => h('span', { class: cls },
      h('span', { class: 'n' }, String(n)), h('span', { class: 'lbl' }, label));
    return h('div', { class: 'labdev-sum' },
      stat(live, live === 1 ? 'прибор на связи' : 'на связи', 'ok'),
      quiet ? stat(quiet, quiet === 1 ? 'молчит' : 'молчат', 'bad') : null);
  }

  // Одна СТРОКА на прибор, не карточка. Приборов в клинике шесть, и каждый
  // описывается тремя фактами: на связи ли, что прислал за сутки, сколько ждёт
  // в лотке. Рамка вокруг каждого раздувала список впятеро и заставляла
  // прокручивать то, что помещается целиком.
  function deviceRow(d, quietHours) {
    const st = silence(d, quietHours);
    const t = d.today;

    // Нулевые исходы не печатаем вовсе: ряд из трёх нулей занимает место и не
    // сообщает ничего.
    const chip = (n, label, kind) => (n > 0
      ? h('span', { class: 'labdev-chip ' + kind }, label + ' ' + n)
      : null);

    return h('div', { class: 'labdev-row' },
      // Точка с гало вместо слова: взгляд находит красное раньше, чем читает
      // «молчит». Цвет продублирован текстом рядом — одного цвета для
      // диагноза мало.
      h('span', { class: 'labdev-dot ' + (st.bad ? 'bad' : 'ok'), title: st.text }),
      h('span', { class: 'labdev-name' }, d.name),
      h('span', { class: 'labdev-when' + (st.bad ? ' bad' : '') }, st.text),

      h('span', { style: { flex: 1 } }),

      chip(t.applied, 'разложено', 'ok'),
      chip(t.unmatched + t.unmapped, 'в лоток', 'warn'),
      chip(t.rejected, 'не разобрано', 'bad'),
      d.open > 0 ? chip(d.open, 'ждёт', 'warn') : null,

      d.peer ? h('span', { class: 'labdev-peer' }, d.peer) : null);
  }

  // Переименование кодов. Нужно редко, поэтому СВЁРНУТО: развёрнутым оно
  // занимало больше места, чем весь список приборов, и спорило за внимание с
  // тем, ради чего экран открывают.
  function mapBox(rows) {
    const list = h('div', { style: { display: 'grid', gap: '5px', marginTop: '8px' } });

    const draw = () => {
      clear(list);
      if (!rows.length) {
        list.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px' } },
          'Правил нет. Обычно они и не нужны: код прибора вписывается прямо в панель.'));
        return;
      }
      for (const r of rows) {
        list.appendChild(h('div', {
          style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12px' },
        },
          h('span', { class: 'num' }, r.device_code),
          h('span', { class: 'muted' }, '→'),
          h('span', { class: 'num' }, r.analyte_code),
          h('span', { class: 'muted', style: { fontSize: '11px' } }, r.device || 'любой прибор'),
          h('span', { style: { flex: 1 } }),
          h('button', {
            class: 'btn btn-sm', type: 'button', title: 'Удалить правило',
            onclick: async () => {
              try { await rpc('lab_device_map_delete', { id: r.id }); await reload(); }
              catch (e) { toast(e.message, 'fail'); }
            },
          }, '✕')));
      }
    };

    // Поля без собственного класса `.inp`: оформление берёт на себя группа
    // `.labdev-rule`, иначе рамка поля спорила бы с рамкой группы.
    const inp = (ph) => h('input', { type: 'text', placeholder: ph, autocomplete: 'off' });
    const dev = inp('прибор');
    const from = inp('код прибора');
    const to = inp('код в панели');

    const add = h('button', { type: 'button' }, 'Добавить');

    // Кнопка неактивна, пока выражение неполное: оба кода обязательны, и
    // отказ сервера на пустом поле — это ответ на вопрос, который можно было
    // не задавать.
    const sync = () => { add.disabled = !from.value.trim() || !to.value.trim(); };
    for (const el of [from, to]) el.addEventListener('input', sync);
    sync();

    const submit = async () => {
      if (add.disabled) return;
      add.disabled = true;
      try {
        await rpc('lab_device_map_save', {
          device: dev.value, device_code: from.value, analyte_code: to.value,
        });
        toast('Правило добавлено', 'ok');
        await reload();
      } catch (e) {
        toast(e.message, 'fail');
        sync();
      }
    };
    add.addEventListener('click', submit);
    // Enter в любом поле — то же действие: строка заполняется с клавиатуры,
    // и тянуться к кнопке после третьего поля незачем.
    for (const el of [dev, from, to]) {
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    }

    draw();
    const box = h('details', { class: 'labdev-more' },
      h('summary', null, 'Переименование кодов' + (rows.length ? ' · ' + rows.length : '')),
      h('div', { class: 'muted', style: { fontSize: '11.5px', margin: '6px 0', lineHeight: '1.45' } },
        'Когда прибор называет анализ не так, как панель, а менять панель нельзя. '
        + 'Поле «прибор» можно оставить пустым — правило подойдёт любому.'),
      list,
      h('div', { class: 'labdev-rule' },
        dev, from, h('span', { class: 'sep' }, '→'), to, add));

    // Есть правила — открываем сразу: их надо видеть, а не искать.
    if (rows.length) box.open = true;
    return box;
  }

  await reload();
}
