// public/js/admin/views/baby-vitals-chart.js
// BABY_CHART_V1 — «График» в карточке «Витальные показатели ребёнка».
//
// Те же записи, что в таблице листа, но линиями: видно, как показатель менялся
// за всё пребывание, а не за одну неделю. У каждого показателя свой график со
// своей шкалой — единицы у них разные (°C, уд/мин, граммы), и на общей шкале
// линии ничего бы не значили. Ось времени у всех одна: дни листа, в каждом дне
// два места — дневная и ночная смена, как столбцы таблицы.
//
// BABY_CHART_POPUP_V1 — графики открываются ОКНОМ и нарисованы крупно. Маленькие
// графики в самой карточке читались плохо: значение было видно только при
// наведении, а само изменение — тонкой чертой в 90 пикселей высотой. Теперь:
//   · окно почти во весь экран, по два графика в ряд;
//   · у каждой точки подписано значение — график читается без мыши;
//   · в заголовке графика последнее значение стоит крупно, а рядом — на сколько
//     оно изменилось к прошлой записи (▲ +0.4 / ▼ −0.9 / без изменений);
//   · под линией заливка, полоса нормы подписана, сегодняшний день подсвечен.
// Стрелка изменения окрашена нейтрально: рост веса — хорошо, рост температуры —
// плохо, и «хорошо / плохо» здесь показывает не стрелка, а выход за норму.
//
// Вид ничего не загружает и не пишет: он рисует лист, который карточка уже
// получила. Мышь над любым графиком (или стрелки с клавиатуры) ставит
// перекрестие на одну и ту же запись во всех графиках сразу, и заголовок
// показывает её значение; без наведения там последнее записанное.
// Значение вне нормы новорождённого помечено трижды: точка и подпись рыжие,
// точка стоит за пределами зелёной полосы, и в заголовке у числа стрелка ↑ или ↓.
import { h, Icon } from '../ui.js';
import { tr } from '../i18n.js';
// ADULT_VITALS_V1 — лист ведут взрослым: полоса нормы — по нормам взрослого,
// вес — в килограммах.
import { ADULT_RANGES, dayNumber, dateOfDay } from '../../shared/baby-sheet.js?v=bv1';
import { SLOTS_PER_DAY, dayOfSlot, shiftOfSlot, chartDayCount, seriesPoints, recordedSlots, nearestSlot,
         yScale, rangeSide as rangeSideFor, labelStep } from '../../shared/baby-chart.js?v=bc1';
const RANGES = ADULT_RANGES;
const rangeSide = (key, value) => rangeSideFor(key, value, RANGES);

const SVG_NS = 'http://www.w3.org/2000/svg';
// Рисуем в условных единицах 640×300; SVG растягивается по ширине графика.
const W = 640, H = 300;
const PAD = { left: 50, right: 26, top: 34, bottom: 48 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
const BOTTOM = PAD.top + PLOT_H;
const DOT_R = 6, DOT_R_ACTIVE = 8.5;
// Когда между соседними точками меньше этого, точки рисуются мелкими.
const DENSE_GAP = 20, DOT_R_DENSE = 3.5;
// Подписать значение у КАЖДОЙ точки можно, пока соседние точки не ближе этого;
// на долгом пребывании подписаны только первая, последняя и крайние значения.
const LABEL_MIN_GAP = 34;
const LABEL_EDGE = 16;   // ближе этого к краю рисунка середина подписи не подходит
// До стольких дней ось подписана словами и числами календаря («3-й день», 08.11),
// дальше — только номерами дней.
const WORDY_AXIS_DAYS = 10;
const SHIFT_LABEL = { day: 'Днём', night: 'Ночью' };
const MINUS = '−';
const kg = (c) => (c.weight_kg != null ? Math.round(c.weight_kg * 10) / 10 : null);

// Графики — в порядке строк бумажной формы. pad — запас шкалы над и под
// крайними значениями; floor и ceil — границы, за которые шкала не выходит;
// fixed — шкала задана заранее. Норму (зелёная полоса) берём по key из
// NEWBORN_RANGES; у давления и веса её нет.
const PANELS = [
  { key: 'temp_c',     label: 'Температура тела, °C', digits: 1, pad: 0.3, series: [{ get: (c) => c.temp_c }] },
  { key: 'bp',         label: 'АД, мм рт.ст.',        pad: 5, floor: 0,
    series: [{ get: (c) => c.bp_sys, name: 'сист.' }, { get: (c) => c.bp_dia, name: 'диаст.', second: true }] },
  { key: 'pulse_bpm',  label: 'Пульс, уд/мин',        pad: 10, floor: 0, series: [{ get: (c) => c.pulse_bpm }] },
  { key: 'resp_rate',  label: 'ЧДД, /мин',            pad: 5, floor: 0, series: [{ get: (c) => c.resp_rate }] },
  { key: 'spo2',       label: 'SpO₂, %',              pad: 2, ceil: 100, series: [{ get: (c) => c.spo2 }] },
  { key: 'weight_g',   label: 'Вес, кг',              digits: 1, pad: 1, floor: 0, series: [{ get: kg }] },
  { key: 'pain_score', label: 'Боль 0–10',            fixed: [0, 10], series: [{ get: (c) => c.pain_score }] },
];

function fmt(key, vars) {
  return tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
}
const px = (v) => v.toFixed(1);
const shortDate = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7);
let gradientSeq = 0;   // id градиента должен быть свой у каждого графика на странице

// Узел SVG. Текст кладём текстовым узлом, а не разметкой.
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const kid of kids.flat()) {
    if (kid == null) continue;
    el.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// Пояснение: образец (полоса, точка или отрезок линии) и подпись к нему.
function legendKey(kind, label) {
  return h('span', { class: 'ahx__chart-key' }, h('i', { class: 'ahx__chart-sw ' + kind }), label);
}

// Какие точки линии подписать значением. Пока точкам просторно — все; когда
// тесно — последнюю, первую, наибольшую и наименьшую: по ним видно, куда
// показатель дошёл, откуда пришёл и где были края. Порядок — по важности:
// подпись, которой не хватило места рядом с более важной, не ставится.
function labelledPoints(points, gapPx) {
  if (gapPx >= LABEL_MIN_GAP) return new Set(points);
  if (!points.length) return new Set();
  let min = points[0], max = points[0];
  for (const pt of points) {
    if (pt.value < min.value) min = pt;
    if (pt.value > max.value) max = pt;
  }
  const kept = [];
  for (const pt of [points[points.length - 1], points[0], max, min]) {
    if (kept.every((k) => Math.abs(k.slot - pt.slot) * gapPx >= LABEL_MIN_GAP)) kept.push(pt);
  }
  return new Set(kept);
}

// Один график. m — общее для всех: { sheet, admitYmd, days, todayNo, xOf }.
function buildPanel(p, m) {
  const range = RANGES[p.key] || null;
  const series = p.series.map((sr) => ({ ...sr, points: seriesPoints(m.sheet, m.admitYmd, sr.get) }));
  const values = series.flatMap((sr) => sr.points.map((pt) => pt.value));
  const scale = yScale(values, { range, pad: p.pad, floor: p.floor, ceil: p.ceil, fixed: p.fixed });
  const yOf = (v) => PAD.top + (1 - (v - scale.min) / (scale.max - scale.min)) * PLOT_H;
  const fmtVal = (v) => (p.digits ? v.toFixed(p.digits) : String(v));
  const kids = [];

  // Заливка под линией — градиент сверху вниз.
  const gradId = 'ahx-chart-g' + (++gradientSeq);
  kids.push(s('defs', null, s('linearGradient', { id: gradId, x1: 0, y1: 0, x2: 0, y2: 1 },
    s('stop', { class: 'ahx__chart-g0', offset: '0%' }), s('stop', { class: 'ahx__chart-g1', offset: '100%' }))));

  // Сегодняшний день — подсвеченный столбец: видно, где «сейчас».
  if (m.todayNo >= 1 && m.todayNo <= m.days) {
    kids.push(s('rect', { class: 'ahx__chart-today', x: px(PAD.left + (m.todayNo - 1) / m.days * PLOT_W), y: PAD.top,
      width: px(PLOT_W / m.days), height: PLOT_H }));
  }

  if (scale) {
    if (range) {
      const top = yOf(Math.min(range.high ?? scale.max, scale.max));
      const bottom = yOf(Math.max(range.low ?? scale.min, scale.min));
      if (bottom > top) {
        kids.push(s('rect', { class: 'ahx__chart-band', x: PAD.left, y: px(top), width: PLOT_W, height: px(bottom - top) }));
        // Подпись полосы — на поле справа от сетки, боком: внутри графика она
        // рано или поздно оказалась бы под значением последней записи.
        if (bottom - top >= 40) {
          const lx = W - PAD.right + 15, ly = px((top + bottom) / 2);
          kids.push(s('text', { class: 'ahx__chart-bandlbl', x: lx, y: ly, 'text-anchor': 'middle',
            transform: 'rotate(-90 ' + lx + ' ' + ly + ')' }, tr('норма')));
        }
      }
    }
    const tickText = (t) => (Number.isInteger(scale.step) ? String(t) : t.toFixed(1));
    for (const t of scale.ticks) {
      const y = px(yOf(t));
      kids.push(s('line', { class: 'ahx__chart-grid', x1: PAD.left, x2: W - PAD.right, y1: y, y2: y }));
      kids.push(s('text', { class: 'ahx__chart-tick', x: PAD.left - 8, y: px(yOf(t) + 4), 'text-anchor': 'end' }, tickText(t)));
    }
  }

  // Дни: тонкая черта на границе дня и подпись под осью. Пока дней немного —
  // словами и с числом календаря; на длинной оси — номерами и не каждый день
  // (черты стоят там же, где подписи).
  const wordy = m.days <= WORDY_AXIS_DAYS;
  const every = labelStep(m.days);
  for (let d = 1; d <= m.days; d++) {
    if ((d - 1) % every !== 0) continue;
    if (d > 1) {
      const x = px(PAD.left + (d - 1) / m.days * PLOT_W);
      kids.push(s('line', { class: 'ahx__chart-grid', x1: x, x2: x, y1: PAD.top, y2: BOTTOM }));
    }
    const cx = px(PAD.left + (d - 0.5) / m.days * PLOT_W);
    kids.push(s('text', { class: 'ahx__chart-tick ahx__chart-day' + (d === m.todayNo ? ' is-today' : ''),
      x: cx, y: BOTTOM + 19, 'text-anchor': 'middle' }, wordy ? fmt('{n}-й день', { n: d }) : String(d)));
    if (wordy) {
      kids.push(s('text', { class: 'ahx__chart-date', x: cx, y: BOTTOM + 34, 'text-anchor': 'middle' }, shortDate(dateOfDay(m.admitYmd, d))));
    }
  }
  kids.push(s('line', { class: 'ahx__chart-axis', x1: PAD.left, x2: W - PAD.right, y1: BOTTOM, y2: BOTTOM }));

  const cross = s('line', { class: 'ahx__chart-cross', x1: 0, x2: 0, y1: PAD.top, y2: BOTTOM, visibility: 'hidden' });
  kids.push(cross);

  const at = (pt) => ({ x: m.xOf(pt.slot), y: yOf(pt.value) });
  // Заливка — только у графика с одной линией: под верхней линией давления она
  // накрыла бы нижнюю.
  if (series.length === 1 && series[0].points.length >= 2) {
    const pts = series[0].points.map(at);
    kids.push(s('path', { class: 'ahx__chart-area', fill: 'url(#' + gradId + ')',
      d: 'M' + px(pts[0].x) + ',' + px(BOTTOM) + ' ' + pts.map((q) => 'L' + px(q.x) + ',' + px(q.y)).join(' ')
        + ' L' + px(pts[pts.length - 1].x) + ',' + px(BOTTOM) + ' Z' }));
  }
  // Линии — под точками: точка с белым ободком остаётся читаемой на линии.
  for (const sr of series) {
    if (sr.points.length < 2) continue;
    kids.push(s('polyline', { class: 'ahx__chart-line' + (sr.second ? ' is-second' : ''),
      points: sr.points.map((pt) => px(m.xOf(pt.slot)) + ',' + px(yOf(pt.value))).join(' ') }));
  }
  // На тесной оси (долгое пребывание) точки мельче: крупные слились бы в полосу.
  const gap = PLOT_W / (m.days * SLOTS_PER_DAY);
  const dense = gap < DENSE_GAP;
  const dotR = dense ? DOT_R_DENSE : DOT_R;
  const dotActiveR = dense ? DOT_R : DOT_R_ACTIVE;
  // Ореол у значения вне нормы: такую точку видно издалека.
  for (const sr of series) {
    for (const pt of sr.points) {
      if (rangeSide(p.key, pt.value)) kids.push(s('circle', { class: 'ahx__chart-halo', cx: px(m.xOf(pt.slot)), cy: px(yOf(pt.value)), r: dotR + 5 }));
    }
  }
  const dots = [];
  for (const sr of series) {
    for (const pt of sr.points) {
      const cls = 'ahx__chart-dot' + (sr.second ? ' is-second' : '') + (rangeSide(p.key, pt.value) ? ' is-bad' : '');
      const el = s('circle', { class: cls, cx: px(m.xOf(pt.slot)), cy: px(yOf(pt.value)), r: dotR });
      dots.push({ slot: pt.slot, el, cls });
      kids.push(el);
    }
  }
  // Значения у точек. У второй линии (диастолическое) подпись под точкой, чтобы
  // не встречаться с подписью верхней.
  for (const sr of series) {
    const labelled = labelledPoints(sr.points, gap);
    for (const pt of sr.points) {
      if (!labelled.has(pt)) continue;
      const cy = yOf(pt.value);
      // У краёв подпись сдвигается внутрь: слева она легла бы на числа шкалы,
      // справа — вышла бы за рисунок. На неделе точкам до краёв далеко, и
      // подпись стоит ровно над своей точкой.
      const lx = Math.min(Math.max(m.xOf(pt.slot), PAD.left + LABEL_EDGE), W - LABEL_EDGE);
      kids.push(s('text', { class: 'ahx__chart-lbl' + (sr.second ? ' is-second' : '') + (rangeSide(p.key, pt.value) ? ' is-bad' : ''),
        x: px(lx), y: px(sr.second ? cy + 23 : cy - 13), 'text-anchor': 'middle' }, fmtVal(pt.value)));
    }
  }
  if (!values.length) {
    kids.push(s('text', { class: 'ahx__chart-empty', x: px(PAD.left + PLOT_W / 2), y: px(PAD.top + PLOT_H / 2 + 4),
      'text-anchor': 'middle' }, tr('нет записей')));
  }
  const svg = s('svg', { class: 'ahx__chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': tr(p.label) }, kids);

  // Заголовок: значение крупно, к какой записи оно относится и на сколько
  // изменилось к прошлой записи.
  const valEl = h('b', { class: 'ahx__chart-val' });
  const whenEl = h('span', { class: 'ahx__chart-when' });
  const deltaEl = h('span', { class: 'ahx__chart-delta' });
  const deltaCap = h('span', { class: 'ahx__chart-delta-cap' });
  const lastSlot = Math.max(-1, ...series.flatMap((sr) => sr.points.map((pt) => pt.slot)));

  // Изменение значения pt к предыдущей записи той же линии: «▲ +0.4», «▼ −0.9»;
  // null — сравнивать не с чем.
  function change(sr, pt) {
    if (!pt) return null;
    const i = sr.points.indexOf(pt);
    if (i < 1) return null;
    const diff = Number((pt.value - sr.points[i - 1].value).toFixed(p.digits || 0));
    if (diff === 0) return { side: 'same', text: '0' };
    const size = fmtVal(Math.abs(diff));
    return diff > 0 ? { side: 'up', text: '▲ +' + size } : { side: 'down', text: '▼ ' + MINUS + size };
  }

  // slot — место под перекрестием; null — перекрестия нет, показываем последнее.
  function show(slot) {
    const on = slot != null;
    cross.setAttribute('visibility', on ? 'visible' : 'hidden');
    if (on) {
      const x = px(m.xOf(slot));
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
    }
    for (const d of dots) {
      const hit = on && d.slot === slot;
      d.el.setAttribute('class', d.cls + (hit ? ' is-active' : ''));
      d.el.setAttribute('r', hit ? dotActiveR : dotR);
    }
    const shown = on ? slot : (lastSlot >= 0 ? lastSlot : null);
    deltaEl.textContent = '';
    deltaEl.className = 'ahx__chart-delta';
    deltaCap.textContent = '';
    if (shown == null) {
      valEl.textContent = '';
      valEl.className = 'ahx__chart-val';
      whenEl.textContent = '';
      return;
    }
    const found = series.map((sr) => sr.points.find((pt) => pt.slot === shown) || null);
    let text = '—';
    let side = null;
    if (found.some(Boolean)) {
      text = found.map((pt) => (pt ? fmtVal(pt.value) : '—')).join('/');
      if (series.length === 1) side = rangeSide(p.key, found[0].value);
      if (side) text += side === 'high' ? ' ↑' : ' ↓';
    }
    valEl.textContent = text;
    valEl.className = 'ahx__chart-val' + (side ? ' is-bad' : '');
    whenEl.textContent = fmt('{n}-й день', { n: dayOfSlot(shown) }) + ' · ' + tr(SHIFT_LABEL[shiftOfSlot(shown)]);

    const changes = series.map((sr, i) => change(sr, found[i]));
    if (changes.every(Boolean)) {
      if (changes.length === 1) {
        const c = changes[0];
        deltaEl.textContent = c.side === 'same' ? tr('без изменений') : c.text;
        deltaEl.className = 'ahx__chart-delta is-' + c.side;
      } else {
        deltaEl.textContent = changes.map((c) => c.text).join(' / ');
        deltaEl.className = 'ahx__chart-delta is-multi';
      }
      deltaCap.textContent = tr('к прошлой записи');
    }
  }

  // Рядом с названием: у давления — какая линия что значит, у остальных — норма
  // числами (полоса показывает её лишь на глаз).
  let sub = null;
  if (series.length > 1) {
    sub = series.map((sr) => legendKey('is-line' + (sr.second ? ' is-second' : ''), sr.name));
  } else if (range && range.low != null && range.high != null) {
    sub = fmt('норма {a}–{b}', { a: fmtVal(range.low), b: fmtVal(range.high) });
  } else if (range && range.low != null) {
    sub = fmt('норма от {a}', { a: fmtVal(range.low) });
  } else if (range && range.high != null) {
    sub = fmt('норма до {b}', { b: fmtVal(range.high) });
  }

  const el = h('div', { class: 'ahx__chart ahx__chart--big' },
    h('div', { class: 'ahx__chart-head' },
      h('span', { class: 'ahx__chart-t' }, p.label),
      h('span', { class: 'ahx__chart-sub' }, sub)),
    h('div', { class: 'ahx__chart-now' },
      h('span', { class: 'ahx__chart-read' }, valEl, whenEl),
      h('span', { class: 'ahx__chart-change' }, deltaEl, deltaCap)),
    svg);
  return { el, svg, show };
}

/**
 * Графики листа наблюдения за всё пребывание.
 * @param sheet     клетки листа (d.baby_sheet)
 * @param admitYmd  день 1 листа, 'YYYY-MM-DD'
 * @param todayYmd  сегодняшний день клиники
 */
export function babyVitalsChart({ sheet, admitYmd, todayYmd }) {
  const slots = recordedSlots(sheet, admitYmd);
  if (!slots.length) {
    return h('div', { class: 'muted', style: { fontSize: '13.5px', padding: '18px 4px' } },
      'Записей пока нет. График появится после первой записи.');
  }
  const days = chartDayCount(sheet, admitYmd, todayYmd);
  const model = {
    sheet, admitYmd, days,
    todayNo: dayNumber(admitYmd, todayYmd),
    xOf: (slot) => PAD.left + (slot + 0.5) / (days * SLOTS_PER_DAY) * PLOT_W,
  };
  const panels = PANELS.map((p) => buildPanel(p, model));

  let active = null;
  const setActive = (slot) => {
    active = slot;
    for (const p of panels) p.show(slot);
  };

  for (const p of panels) {
    const onPoint = (e) => {
      const box = p.svg.getBoundingClientRect();
      if (!box.width) return;
      const x = (e.clientX - box.left) / box.width * W;
      setActive(nearestSlot(slots, (x - PAD.left) / PLOT_W * days * SLOTS_PER_DAY - 0.5));
    };
    p.svg.addEventListener('pointermove', onPoint);
    p.svg.addEventListener('pointerdown', onPoint);
    // Палец, в отличие от мыши, «уходит» сразу после касания: выбранную запись
    // на сенсорном экране держим, пока не коснутся другой или не уйдёт фокус.
    p.svg.addEventListener('pointerleave', (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      setActive(null);
    });
  }

  const grid = h('div', { class: 'ahx__charts ahx__charts--big', tabindex: '0', role: 'group', 'aria-label': 'График показателей пациента' },
    ...panels.map((p) => p.el));
  grid.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const i = active == null ? -1 : slots.indexOf(active);
    let next;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End' || i < 0) next = slots.length - 1;
    else next = Math.min(slots.length - 1, Math.max(0, i + (e.key === 'ArrowLeft' ? -1 : 1)));
    setActive(slots[next]);
  });
  grid.addEventListener('blur', () => setActive(null));
  setActive(null);

  return h('div', null,
    h('div', { class: 'ahx__chart-legend' },
      legendKey('is-band', 'норма взрослого'),
      legendKey('is-bad', 'вне нормы'),
      h('span', null, 'по горизонтали — дни наблюдения, две точки в день: днём и ночью')),
    grid);
}

/**
 * BABY_CHART_POPUP_V1 — окно с графиками листа. Открывается кнопкой «График» в
 * карточке; закрывается кнопкой, щелчком мимо окна и клавишей Escape.
 * @param sheet, admitYmd, todayYmd  то же, что у babyVitalsChart
 * @param patientName  чей это график (в шапку окна)
 * @param ageText      возраст ребёнка, уже словами («5 дн.»)
 * @returns { el, close }
 */
export function openBabyChartWindow({ sheet, admitYmd, todayYmd, patientName = '', ageText = '' }) {
  const overlay = h('div', { class: 'modal' });
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
  // Escape ловим первыми и дальше не пускаем: у окна койки свой Escape, и без
  // этого он закрыл бы карточку койки ПОД графиком, а окно графика осталось бы
  // висеть.
  const onKey = (ev) => { if (ev.key !== 'Escape') return; ev.stopPropagation(); close(); };
  document.addEventListener('keydown', onKey, true);
  overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

  // Имя — текстом как есть: h() перевёл бы его, совпади оно со строкой словаря.
  const who = h('span', { class: 'ahx__chartwin-who' });
  who.textContent = [patientName, ageText].filter(Boolean).join(' · ');

  overlay.appendChild(h('div', { class: 'modal-card ahx__chartwin' },
    h('header', { class: 'modal-head' },
      h('h2', null, Icon('Chart', { size: 16 }), ' ', 'График изменений', who),
      h('button', { class: 'modal-close', type: 'button', onclick: close }, '×')),
    h('div', { class: 'modal-body' }, babyVitalsChart({ sheet, admitYmd, todayYmd }))));
  document.body.appendChild(overlay);
  return { el: overlay, close };
}
