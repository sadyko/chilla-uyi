// public/js/admin/views/funds.js
// FUND_CASES_V1 — «Фонды»: пациенты, чьё лечение оплачивает фонд
// (государственное страхование, VAQF, «Saxovat va ko'mak»).
//
// Один случай = одно направление (Yo'llanma). Канбан по этапам; в карточке —
// чек-лист документов, которые требует фонд случая. Пациент заводится ТОЙ ЖЕ
// формой, что в регистратуре и CRM (с проверкой на дубликат). Правила — на
// сервере (server/services/rpc/fund-cases.js); экран лишь заранее гасит кнопки.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, PageHead } from '../ui.js';
import { tr } from '../i18n.js';
import { patientFormCard, openDuplicatePatientDialog } from './registration.js?v=fin2pf';
import { uploadFile, signedUrl, BRANCH_BUCKET } from '../storage.js';
import { FUNDS, FUND_LABEL, docLabel, requiredDocs } from '../../shared/fund-docs.js';
import { STAGES, STAGE_LABEL, BOARD_STAGES, GATED_STAGES, groupByStage, docsBadge, fundStats, moveTarget, SYSTEM_STAGES, nextShown } from './funds-board.js';

const MAX_FILE = 20 * 1024 * 1024;   // предел сервера (/api/storage)
const state = { fund: '', search: '', from: '', to: '', showRejected: false, rows: [] };
let boardEl = null;
let statEl = null;   // FUNDS_STATS_V1

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '');

// EASYMED_REVIEW clinical-documents-funds-11 — надпись с подстановкой: ключ словаря один
// («Документы {have}/{need}»), значения ставятся после tr(). Склеенная строка
// («Документы 2/4») не совпала бы ни с одним ключом и осталась бы русской.
const fill = (key, slots) => Object.entries(slots)
  .reduce((s, [k, v]) => s.replace('{' + k + '}', () => String(v)), tr(key));
const stageName = (k) => tr(STAGE_LABEL[k] || k);
// Деталь событий о документах сервер пишет как «Паспорт: scan.jpg»: название слота
// переводим, имя файла оставляем как есть.
const docDetail = (d) => {
  const i = d.indexOf(': ');
  return i < 0 ? tr(d) : tr(d.slice(0, i)) + d.slice(i);
};

// Удалять и возвращать заявки может только администратор: у менеджера фонда для
// закрытия заявки есть «Отказ», а убрать её из системы целиком — решение другого веса.
// Решает сервер (fund-case-delete.js); экран лишь не показывает кнопок.
const isAdmin = () => {
  const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
  return u.role === 'admin';
};

export async function renderFunds(container) {
  clear(container);
  // Контролы ниже строятся пустыми — состояние фильтров должно совпадать с тем, что видно.
  Object.assign(state, { fund: '', search: '', from: '', to: '', showRejected: false, rows: [] });
  boardEl = h('div', { class: 'fund-board' });
  statEl = h('div', { class: 'fstat' });

  const fundSel = h('select', null,
    h('option', { value: '' }, 'Все фонды'),
    ...FUNDS.map(([k, label]) => h('option', { value: k }, label)));
  fundSel.addEventListener('change', async () => { state.fund = fundSel.value; await load(); paintBoard(); });

  const search = h('input', { type: 'search', placeholder: 'ФИО, телефон или номер карты' });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => { state.search = search.value; await load(); paintBoard(); }, 300);
  });

  // Период по дате создания случая: «с» и «по» необязательны и независимы.
  const dateInp = (key) => {
    const inp = h('input', { type: 'date' });
    inp.addEventListener('change', async () => { state[key] = inp.value; await load(); paintBoard(); });
    return inp;
  };
  const fromInp = dateInp('from');
  const toInp = dateInp('to');

  const rejectedCb = h('input', { type: 'checkbox' });
  rejectedCb.addEventListener('change', () => { state.showRejected = rejectedCb.checked; paintBoard(); });

  const newBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openNewCase() },
    Icon('Plus', { size: 14 }), ' Новый случай');
  // EASYMED_REVIEW clinical-documents-funds-3 — удалённые заявки и их возврат.
  const trashBtn = isAdmin()
    ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => openDeletedCases() },
      Icon('Trash', { size: 14 }), ' ', 'Удалённые заявки')
    : null;

  container.appendChild(h('div', { class: 'fade-in' },
    PageHead({ title: 'Фонды', subtitle: 'Пациенты по фондам: случаи, документы и этапы', right: [trashBtn, newBtn] }),
    // FUNDS_STATS_V1 — сводка НАД фильтрами: сначала «сколько всего и где
    // затык», потом инструменты сужения. Числа пересчитываются в paintBoard,
    // то есть идут за фильтрами — иначе «Всего 120» над отфильтрованной доской
    // из трёх карточек противоречило бы тому, что на экране.
    statEl,
    // FUNDS_MODERN_V1 — фильтры одной панелью, а не строкой сырых контролов.
    h('div', { class: 'fbar' },
      fundSel,
      h('div', { class: 'fbar__search' },
        // Тоньше и чуть крупнее: на 15px со штрихом 1.75 лупа выглядела
        // кляксой и липла к тексту подсказки.
        h('span', { class: 'fbar__search-ico' }, Icon('Search', { size: 16, stroke: 1.5 })),
        search),
      // Период — один контрол: два «дд.мм.гггг» подряд читались как два
      // независимых фильтра и занимали треть строки.
      h('div', { class: 'fbar__range' },
        h('label', null, 'Период'), fromInp,
        h('span', { class: 'fbar__range-dash' }, '—'), toInp),
      h('label', { class: 'fbar__toggle' }, rejectedCb, h('span', null, 'Показать «Отказ»'))),
    boardEl));
  await load();
  paintBoard();
}

async function load() {
  try {
    const d = await rpc('fund_case_board', {
      fund: state.fund || undefined, search: state.search.trim() || undefined,
      from: state.from || undefined, to: state.to || undefined,
    });
    state.rows = (d && d.rows) || [];
  } catch (e) {
    state.rows = [];
    toast(fill('Не удалось загрузить случаи: {e}', { e: e.message }), 'fail');
  }
}

// FUNDS_STATS_V1 — одна плитка сводки.
//
// Ноль показываем обычным цветом, а не приглушаем: «0 ждут документов» — это
// хорошая новость, и гасить её значит прятать то, ради чего смотрят.
// FUNDS_TONES_V1 — `stage` красит плитку цветом её колонки (CSS по data-stage),
// чтобы сводка и доска читались вместе.
function statTile(label, value, kind, stage) {
  return h('div', { class: 'fstat__tile' + (kind ? ' is-' + kind : ''), 'data-stage': stage || null },
    h('div', { class: 'fstat__n' }, String(value)),
    h('div', { class: 'fstat__l' }, label));
}

function paintStats() {
  if (!statEl) return;
  clear(statEl);
  const st = fundStats(state.rows);
  const by = st.byFund || {};

  // FUNDS_BY_FUND_V2 — разбивка по фондам ПЕРВОЙ строкой, а не подписью под
  // плитками. Снизу и серым она читалась как сноска к сводке, хотя отвечает на
  // первый вопрос, который задают этому экрану: чей это поток и сколько его.
  // Порядок сверху вниз теперь «от общего к частному»: фонды → этапы →
  // фильтры → доска.
  //
  // Тона и значки — ТЕ ЖЕ, что у карточек выбора фонда в окне «Новый случай»
  // ([data-fund] и FUND_ICON). Свой набор цветов здесь означал бы, что один
  // и тот же фонд на соседних экранах разного цвета.
  statEl.appendChild(h('div', { class: 'fstat__funds' },
    ...FUNDS.map(([k, label]) => h('div', { class: 'fstat__fund', 'data-fund': k },
      h('span', { class: 'fstat__fund-ico' }, Icon(FUND_ICON[k] || 'Folder', { size: 17 })),
      h('div', { class: 'fstat__fund-txt' },
        h('div', { class: 'fstat__fund-l' }, label),
        h('div', { class: 'fstat__fund-n' }, String(by[k] || 0)))))));

  statEl.appendChild(h('div', { class: 'fstat__row' },
    statTile('Всего случаев', st.total),
    // «Ждут документов» выделено: это единственная строка сводки, по которой
    // нужно ДЕЙСТВОВАТЬ, остальные просто сообщают положение дел.
    statTile('Ждут документов', st.waitingDocs, 'warn'),
    statTile('Документы готовы', st.ready, null, 'ready'),
    // FUND_STAGES_V2 (mig 101) — этапы после «Документы готовы».
    statTile('Госпитализация', st.hospitalized, null, 'hospitalized'),
    statTile('Выписан', st.discharged, null, 'discharged'),
    statTile('Отправлено в фонд', st.sent, 'ok', 'sent'),
    statTile('Отказ', st.rejected, 'mute', 'rejected')));
}

function paintBoard() {
  if (!boardEl) return;
  paintStats();
  clear(boardEl);
  const groups = groupByStage(state.rows);
  const columns = state.showRejected ? [...BOARD_STAGES, 'rejected'] : BOARD_STAGES;

  // FUNDS_MODERN_V1 — пока случаев нет, пять колонок со словом «Пусто»
  // занимают пол-экрана и не сообщают ничего. Одно состояние на весь экран
  // говорит, в чём дело и что делать. Как только случай появится — доска.
  if (!state.rows.length) {
    const filtered = !!(state.fund || state.search.trim() || state.from || state.to);
    boardEl.style.gridTemplateColumns = 'minmax(0, 1fr)';
    boardEl.appendChild(h('div', { class: 'fund-blank' },
      h('div', { class: 'fund-blank__title' }, filtered ? 'Ничего не найдено' : 'Случаев пока нет'),
      h('div', { class: 'fund-blank__sub' }, filtered
        ? 'Под выбранные фильтры не попал ни один случай. Снимите фильтры или расширьте период.'
        : 'Когда пациента ведут по фонду, случай заводят здесь: документы, этапы и сроки в одном месте.'),
      filtered ? null : h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openNewCase() },
        Icon('Plus', { size: 14 }), ' Новый случай')));
    return;
  }

  boardEl.style.gridTemplateColumns = `repeat(${columns.length}, minmax(220px, 1fr))`;
  for (const key of columns) {
    const rows = groups[key] || [];
    // FUNDS_COLUMN_SCROLL_V1 — карточки живут в своём прокручиваемом теле
    // колонки: страница не растёт на сотню случаев, заголовок колонки со
    // счётчиком (всего в колонке) остаётся на виду. Сначала 20 карточек, ещё
    // по 20 — когда тело колонки докрутили почти до низа.
    let shown = nextShown(0, rows.length);
    const body = h('div', { class: 'fund-col__body' },
      ...rows.slice(0, shown).map(caseCard),
      rows.length ? null : h('div', { class: 'fund-col__empty' }, 'Пусто'));
    const more = () => {
      const next = nextShown(shown, rows.length);
      for (const r of rows.slice(shown, next)) body.appendChild(caseCard(r));
      shown = next;
    };
    body.addEventListener('scroll', () => {
      if (shown >= rows.length) return;
      if (body.scrollTop + body.clientHeight < body.scrollHeight - 120) return;
      more();
    });
    // На очень высоком экране 20 карточек могут не дать полосы прокрутки — тогда
    // и прокрутить нечем, и остальные карточки не появились бы никогда.
    // Догружаем, пока полоса не появится или карточки не кончатся.
    requestAnimationFrame(() => {
      while (shown < rows.length && body.isConnected && body.scrollHeight <= body.clientHeight) more();
    });
    // FUNDS_DND_V1 — колонка принимает брошенную карточку. dragover обязан
    // вызвать preventDefault, иначе браузер не разрешит drop вовсе.
    const col = h('div', {
      class: 'fund-col', 'data-stage': key,
      ondragover: (e) => { if (dragRow && dragRow.stage !== key) { e.preventDefault(); col.classList.add('is-drop'); } },
      ondragleave: (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('is-drop'); },
      ondrop: (e) => { e.preventDefault(); col.classList.remove('is-drop'); dropOn(key); },
    },
      h('div', { class: 'fund-col__head' },
        h('span', { class: 'fund-col__title' }, STAGE_LABEL[key]),
        // Счётчик прячем на нуле: пустая колонка и так видна, а серый ноль
        // у края заголовка читается как мусор.
        rows.length ? h('span', { class: 'fund-col__n' }, String(rows.length)) : null),
      body);
    boardEl.appendChild(col);
  }
}

// FUNDS_DND_V1 — карточка, которую сейчас тащат (null — ничего не тащат).
let dragRow = null;

// Брошенную карточку переводим через тот же fund_case_set_stage, что и кнопки
// в окне случая: правило «без документов дальше нельзя» решает сервер, и его
// отказ («Не хватает документов: …») показываем как есть — карточка остаётся
// на месте, потому что доска перерисовывается только после успеха.
async function dropOn(stage) {
  const mv = moveTarget(dragRow, stage);
  dragRow = null;
  if (!mv) return;
  // FUND_INPATIENT_V1 — «Госпитализацию»/«Выписан» ставит стационар: объясняем
  // сразу, без запроса, — карточка просто остаётся на месте.
  if (mv.error) { toast(tr(mv.error), 'fail'); return; }
  try {
    await rpc('fund_case_set_stage', mv);
    toast(fill('Этап: {stage}', { stage: stageName(stage) }), 'ok');
    await load(); paintBoard();
  } catch (e) {
    toast(e.message, 'fail');
  }
}

function caseCard(r) {
  const badge = docsBadge(r.docs_have, r.docs_need);
  return h('div', {
    class: 'fund-card',
    role: 'button', tabindex: '0',
    // FUNDS_DND_V1 — карточку можно взять и перенести в другую колонку.
    draggable: 'true',
    ondragstart: (e) => {
      dragRow = r;
      try { e.dataTransfer.setData('text/plain', String(r.id)); e.dataTransfer.effectAllowed = 'move'; } catch (_) { /* старые браузеры */ }
      e.currentTarget.classList.add('is-dragging');
    },
    ondragend: (e) => { e.currentTarget.classList.remove('is-dragging'); dragRow = null; },
    onclick: () => openCase(r.id),
    onkeydown: (e) => { if (e.key === 'Enter') openCase(r.id); },
  },
    h('div', { style: { fontWeight: 600, fontSize: '13px' } }, r.patient_name),
    h('div', { class: 'muted', style: { fontSize: '12px' } }, [r.phone, r.mrn].filter(Boolean).join(' · ')),
    h('div', { class: 'row', style: { gap: '6px', marginTop: '6px', flexWrap: 'wrap', alignItems: 'center' } },
      h('span', { style: { fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: 'var(--primary-50)', color: 'var(--primary-700)' } }, FUND_LABEL[r.fund] || r.fund),
      h('span', { style: { fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: badge.complete ? 'var(--ok-50, #e8f6ed)' : 'var(--warn-50, #fdf3e1)', color: badge.complete ? 'var(--ok-700, #2e8b52)' : 'var(--warn-700, #b07d1f)' } },
        fill('Документы {have}/{need}', { have: r.docs_have, need: r.docs_need })),
      h('span', { class: 'muted', style: { fontSize: '11px' } }, fmtDate(r.created_at))));
}

function modal(width) {
  const overlay = h('div', { class: 'modal' });
  const close = () => overlay.remove();
  overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
  // FUNDS_MODERN_V1 — .modal-compact обязателен.
  //
  // MODAL_FULLSCREEN_V1 (admin.css) растягивает КАЖДОЕ окно без этого класса
  // до calc(100vw-24px) × calc(100vh-24px) и перебивает инлайновую ширину.
  // Поэтому окно случая открывалось во весь экран: три строки документов и
  // короткая история расползались по двум тысячам пикселей, а глаз искал
  // кнопку «Открыть» в полутора метрах от названия документа.
  const card = h('div', { class: 'modal-card modal-compact', style: { width, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 60px)', display: 'flex', flexDirection: 'column' } });
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  return { card, close };
}

// FUNDS_NEWCASE_V2 — значок фонда на карточке выбора.
const FUND_ICON = { gov_insurance: 'Building', vaqf: 'Coins', saxovat: 'Heart' };

function openNewCase() {
  const { card, close } = modal('960px');
  // FUNDS_NEWCASE_V2 — фонд выбирают карточкой, а не выпадающим списком: на
  // карточке сразу видно, какие документы этот фонд потребует, — то, что
  // сотрудник иначе узнал бы, только открыв случай.
  let fund = '';
  const fundCards = FUNDS.map(([k, label]) => {
    const pick = () => {
      fund = k;
      for (const c of fundCards) {
        const on = c.dataset.fund === k;
        c.classList.toggle('is-on', on);
        c.setAttribute('aria-checked', on ? 'true' : 'false');
      }
    };
    return h('div', {
      class: 'fnew-fund', 'data-fund': k,
      role: 'radio', 'aria-checked': 'false', tabindex: '0',
      onclick: pick,
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } },
    },
      h('div', { class: 'fnew-fund__head' },
        h('span', { class: 'fnew-fund__ico' }, Icon(FUND_ICON[k] || 'Folder', { size: 16 })),
        h('span', { class: 'fnew-fund__name' }, label),
        h('span', { class: 'fnew-fund__tick' }, Icon('Check', { size: 13 }))),
      h('ul', { class: 'fnew-fund__docs' },
        ...requiredDocs(k).map((d) => h('li', null, docLabel(d)))));
  });
  const noteInp = h('textarea', { class: 'fnew-note', rows: '2', placeholder: 'Например: направил поликлиники №3, звонить после 14:00' });

  async function createFor(patient) {
    if (!fund) { toast(tr('Выберите фонд.'), 'fail'); return; }
    try {
      const d = await rpc('fund_case_create', { patient_id: Number(patient.id), fund, note: noteInp.value.trim() });
      close();
      toast(tr('Случай создан.'), 'ok');
      await load(); paintBoard();
      openCase(d.case.id);
    } catch (e) { toast(fill('Случай не создан: {e}', { e: e.message }), 'fail'); }
  }

  // Нашли уже заведённого пациента в шапке формы — случай открывается на НЕГО.
  const form = patientFormCard({ onPickExisting: (p) => { if (p) createFor(p); } });
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' Создать случай');
  const submit = async ({ force = false } = {}) => {
    if (!fund) { toast(tr('Выберите фонд.'), 'fail'); return; }
    saveBtn.disabled = true;
    try {
      const p = await form.save({ force });
      if (p) await createFor(p);
    } catch (e) {
      if (e && e.code === 'DUPLICATE_PATIENT') {
        openDuplicatePatientDialog(e, { onOpenExisting: (c) => createFor(c), onForceCreate: () => submit({ force: true }) });
      } else {
        toast(fill('Пациент не сохранён: {e}', { e: (e && e.message) || e }), 'fail');
      }
    } finally { saveBtn.disabled = false; }
  };
  saveBtn.addEventListener('click', () => submit());

  card.append(
    h('header', { class: 'modal-head' }, h('h2', { style: { margin: 0 } }, 'Новый случай'),
      h('button', { class: 'modal-close', onclick: close }, '×')),
    // FUNDS_NEWCASE_V2 — окно читается сверху вниз шагами: фонд, комментарий, пациент.
    h('div', { class: 'modal-body fnew', style: { display: 'block', overflowY: 'auto' } },
      h('div', { class: 'fnew-step' }, h('span', { class: 'fnew-step__n' }, '1'), 'Фонд', h('span', { class: 'fnew-step__req' }, '*')),
      h('div', { class: 'fnew-funds', role: 'radiogroup', 'aria-label': 'Фонд' }, ...fundCards),
      h('div', { class: 'fnew-step' }, h('span', { class: 'fnew-step__n' }, '2'), 'Комментарий',
        h('span', { class: 'fnew-step__opt' }, 'необязательно')),
      noteInp,
      h('div', { class: 'fnew-step' }, h('span', { class: 'fnew-step__n' }, '3'), 'Пациент',
        h('span', { class: 'fnew-step__opt' }, 'найдите в поиске формы или заведите нового')),
      form.card),
    h('footer', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
      h('span', { class: 'grow' }),
      saveBtn));
}

async function openCase(caseId) {
  // 960px, как у «Нового случая»: окно случая содержит самые длинные строки во
  // всём разделе — «Удалён документ — Направление (Yo'llanma): IMG_0001 (1).jpg»
  // с именем сотрудника справа. На 820px история переносилась по словам, и
  // колонка «кто» уезжала от своей строки.
  const { card, close } = modal('960px');
  const body = h('div', { class: 'modal-body', style: { display: 'block', overflowY: 'auto' } }, 'Загрузка…');
  const headTitle = h('h2', { style: { margin: 0 } }, 'Случай');
  card.append(
    h('header', { class: 'modal-head' }, headTitle, h('button', { class: 'modal-close', onclick: close }, '×')),
    body);

  async function refresh() {
    let g;
    try { g = await rpc('fund_case_get', { case_id: caseId }); }
    catch (e) { clear(body); body.append(fill('Не удалось открыть случай: {e}', { e: e.message })); return; }
    const c = g.case;
    headTitle.textContent = c.patient_name + ' — ' + tr(FUND_LABEL[c.fund] || c.fund);
    clear(body);

    const docsByKey = new Map(g.docs.map((d) => [d.doc_key, d]));
    const reuseByKey = new Map(g.reusable.map((r) => [r.doc_key, r]));
    const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    for (const key of requiredDocs(c.fund)) list.appendChild(docRow(c, key, docsByKey.get(key), reuseByKey.get(key)));

    const missingText = g.missing.length
      ? fill('Не хватает: {docs}', { docs: g.missing.map((k) => tr(docLabel(k))).join(', ') }) : '';
    // Текущий этап ПОКАЗЫВАЕМ, а не выбрасываем из ряда: исчезнувшая кнопка
    // заставляет искать, где ты сейчас, по строке выше. Он просто неактивен.
    const stageBtns = h('div', { class: 'fcase__stages' },
      ...STAGES.map(([k, label]) => {
        const current = k === c.stage;
        // FUND_INPATIENT_V1 — «Госпитализацию»/«Выписан» ставит стационар, и из
        // них назад к этапам до стационара не вернуться. Кнопка гаснет с
        // объяснением — решает всё равно сервер.
        const viaWard = SYSTEM_STAGES.includes(k);
        const noWayBack = SYSTEM_STAGES.includes(c.stage) && ['new', 'collecting', 'ready'].includes(k);
        const missingBlock = GATED_STAGES.includes(k) && g.missing.length > 0;
        const reason = viaWard ? (k === 'hospitalized'
            ? 'Ставится автоматически при поступлении в стационар'
            : 'Ставится автоматически при выписке из стационара')
          : noWayBack ? 'Пациент уже в стационаре — вернуть случай на этот этап нельзя'
          : missingBlock ? missingText : '';
        const blocked = !current && !!reason;
        if (current) return h('span', { class: 'fcase__stage-btn is-current' }, Icon('Check', { size: 13 }), ' ', label);
        return h('button', {
          class: 'fcase__stage-btn', type: 'button', disabled: blocked, title: blocked ? reason : '',
          onclick: async () => {
            try { await rpc('fund_case_set_stage', { case_id: c.id, stage: k }); toast(fill('Этап: {stage}', { stage: tr(label) }), 'ok'); await load(); paintBoard(); await refresh(); }
            catch (e) { toast(e.message, 'fail'); }
          },
        }, label);
      }));

    // FUND_SET_FUND_V1 — «Изменить фонд»: те же карточки фондов, что в «Новом
    // случае» (.fnew-fund, цвета [data-fund]), кроме текущего. Щелчок меняет
    // фонд сразу; документы остаются при случае, отказ сервера (на позднем
    // этапе у нового фонда не хватает документов) показываем как есть.
    const fundPicker = h('div', { class: 'fcase__fundpick', hidden: true },
      h('div', { class: 'fcase__fundpick-hint' },
        'Выберите правильный фонд. Приложенные документы сохранятся.'),
      h('div', { class: 'fnew-funds' },
        ...FUNDS.filter(([k]) => k !== c.fund).map(([k, label]) => {
          const apply = async () => {
            try {
              await rpc('fund_case_set_fund', { case_id: c.id, fund: k });
              toast(fill('Фонд: {fund}', { fund: tr(label) }), 'ok');
              await load(); paintBoard(); await refresh();
            } catch (e) { toast(e.message, 'fail'); }
          };
          return h('div', {
            class: 'fnew-fund', 'data-fund': k, role: 'button', tabindex: '0',
            onclick: apply,
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); apply(); } },
          },
            h('div', { class: 'fnew-fund__head' },
              h('span', { class: 'fnew-fund__ico' }, Icon(FUND_ICON[k] || 'Folder', { size: 16 })),
              h('span', { class: 'fnew-fund__name' }, label)),
            h('ul', { class: 'fnew-fund__docs' }, ...requiredDocs(k).map((d) => h('li', null, docLabel(d)))));
        })));
    const fundLink = h('button', {
      class: 'fcase__fundlink', type: 'button',
      onclick: () => { fundPicker.hidden = !fundPicker.hidden; },
    }, Icon('Edit', { size: 12 }), ' Изменить фонд');

    // FUNDS_MODERN_V1 — body.append это ДОМовский append, а не h(): он
    // превращает null в строку «null» и печатает её на экране. Именно так под
    // «Перевести на этап» появлялось слово null, когда документов хватало и
    // подсказке нечего было сказать. h() пустые узлы отбрасывает сам.
    body.append(h('div', { class: 'fcase' },
      h('div', { class: 'fcase__sum' },
        c.phone ? h('span', { class: 'fcase__sum-item' }, Icon('Phone', { size: 13 }), ' ', c.phone) : null,
        c.mrn ? h('span', { class: 'fcase__sum-item' }, Icon('ID', { size: 13 }), ' ', c.mrn) : null,
        h('span', { class: 'fcase__stage' }, STAGE_LABEL[c.stage] || c.stage),
        c.note ? h('span', { class: 'fcase__sum-item muted' }, c.note) : null),
      // FUND_SET_FUND_V1 — фонд случая и кнопка его исправить.
      h('div', { class: 'fcase__fundrow' },
        h('span', { class: 'fcase__fundchip', 'data-fund': c.fund },
          Icon(FUND_ICON[c.fund] || 'Folder', { size: 13 }), ' ', FUND_LABEL[c.fund] || c.fund),
        fundLink),
      fundPicker,

      h('div', { class: 'fcase__sect' },
        h('span', { class: 'fcase__sect-t' }, 'Документы'),
        h('span', { class: 'fcase__sect-n' + (g.missing.length ? ' is-warn' : ' is-ok') },
          fill('{have} из {need}', { have: requiredDocs(c.fund).length - g.missing.length, need: requiredDocs(c.fund).length }))),
      list,

      h('div', { class: 'fcase__sect' }, h('span', { class: 'fcase__sect-t' }, 'Перевести на этап')),
      missingText ? h('div', { class: 'fcase__warn' }, Icon('Alert', { size: 13 }), ' ', missingText) : null,
      stageBtns,

      // FUND_CASE_DELETE_V1 — удаление стоит ПОСЛЕ этапов и до истории, и
      // только у администратора.
      //
      // Это не «Отказ». «Отказ» — исход работы: фонд не дал денег, и такие
      // заявки считают. Удаление — «записи не должно было быть»: завели
      // дважды, на тестовом пациенте, по ошибке. Поэтому кнопка не стоит в
      // ряду этапов: нажать её по соседству с «Отказом» было бы слишком легко.
      deleteRow(c),

      h('div', { class: 'fcase__sect' }, h('span', { class: 'fcase__sect-t' }, 'История')),
      h('div', { class: 'fcase__log' },
        ...g.events.map((e) => h('div', { class: 'fcase__log-row' },
          h('span', { class: 'fcase__log-when' }, new Date(e.created_at).toLocaleString('ru-RU')),
          h('span', { class: 'fcase__log-what' }, eventText(e)),
          h('span', { class: 'fcase__log-who' }, e.user_name || '—'))))));
  }

  function deleteRow(c) {
    if (!isAdmin()) return null;
    const btn = h('button', { class: 'fcase__del', type: 'button' }, 'Удалить заявку');
    btn.addEventListener('click', async () => {
      // Причина спрашивается ДО подтверждения и обязательна: удалённая заявка
      // пропадает из работы, и через месяц «куда она делась» должно иметь
      // ответ в базе, а не в чьей-то памяти.
      const why = window.prompt(
        tr('Удалить заявку целиком?') + '\n\n'
        + tr('Это НЕ «Отказ»: отказ значит «фонд не дал», и такие заявки считают. Удаление — для записей, которых не должно было быть.')
        + '\n\n' + tr('Напишите причину:'), '');
      if (why === null) return;
      btn.disabled = true;
      try {
        await rpc('fund_case_delete', { case_id: c.id, reason: why });
        toast(tr('Заявка удалена. Вернуть её может администратор.'), 'ok');
        close();
        // EASYMED_REVIEW clinical-documents-funds-7 — список с сервера заново, как после
        // любого другого действия: paintBoard рисует из state.rows, и без load()
        // удалённая заявка оставалась в колонке и в «Всего случаев».
        await load(); paintBoard();
      } catch (e) {
        toast((e && e.message) || tr('Не удалось удалить заявку.'), 'fail');
        btn.disabled = false;
      }
    });
    return h('div', { class: 'fcase__delrow' }, btn,
      h('span', { class: 'fcase__delhint' },
        'Заявка исчезнет с доски и из счётчиков. История сохранится, вернуть может администратор.'));
  }

  // EASYMED_REVIEW clinical-documents-funds-11 — история на языке экрана: подписи событий —
  // ключи со {слотами}, а русские части детали (этапы, фонды, слоты документов, пометка
  // «автоматически») переводятся по отдельности.
  function eventText(e) {
    const d = String(e.detail || '');
    if (e.kind === 'created') return tr('Случай создан');
    if (e.kind === 'stage') {
      // FUND_INPATIENT_V1 — у автоматических переходов после « · » причина
      // («автоматически: поступление в стационар»).
      const [pair, note] = d.split(' · ');
      const [from, to] = pair.split(' → ');
      return fill('Этап: {stage}', { stage: stageName(from) + ' → ' + stageName(to) + (note ? ' (' + tr(note) + ')' : '') });
    }
    if (e.kind === 'fund') return fill('Фонд: {fund}', { fund: d.split(' → ').map((f) => tr(f)).join(' → ') });   // FUND_SET_FUND_V1
    if (e.kind === 'doc_added') return fill('Загружен документ — {doc}', { doc: docDetail(d) });
    if (e.kind === 'doc_replaced') return fill('Заменён документ — {doc}', { doc: docDetail(d) });
    if (e.kind === 'doc_removed') return fill('Удалён документ — {doc}', { doc: docDetail(d) });
    // fund-case-delete.js: «Заявка удалена: <причина>» и «Заявка возвращена из удалённых».
    if (e.kind === 'deleted') { const i = d.indexOf(': '); return fill('Заявка удалена: {reason}', { reason: i < 0 ? d : d.slice(i + 2) }); }
    if (e.kind === 'restored') return tr('Заявка возвращена из удалённых');
    return d || e.kind;
  }

  function docRow(c, key, doc, reuse) {
    const fileInp = h('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png,image/webp,image/heic', style: { display: 'none' } });
    fileInp.addEventListener('change', async () => {
      const f = fileInp.files && fileInp.files[0];
      if (!f) return;
      fileInp.value = '';   // тот же файл можно выбрать снова
      if (f.size > MAX_FILE) { toast(tr('Файл больше 20 МБ.'), 'fail'); return; }
      try {
        const up = await uploadFile(BRANCH_BUCKET, f, `fund-cases/${c.id}/${key}/`);
        await rpc('fund_case_attach', { case_id: c.id, doc_key: key, file_name: f.name, file_path: up.path, file_size: f.size, content_type: f.type || null });
        toast(tr('Документ загружен.'), 'ok');
        await load(); paintBoard(); await refresh();
      } catch (e) { toast(fill('Не удалось загрузить: {e}', { e: e.message }), 'fail'); }
    });
    const openBtn = doc ? h('button', {
      class: 'btn fdoc__btn', type: 'button',
      onclick: async () => { const url = await signedUrl(BRANCH_BUCKET, doc.file_path); if (url) window.open(url, '_blank'); else toast(tr('Файл недоступен.'), 'fail'); },
    }, 'Открыть') : null;
    const uploadBtn = h('button', { class: 'btn fdoc__btn' + (doc ? '' : ' btn-primary'), type: 'button', onclick: () => fileInp.click() },
      doc ? 'Заменить' : 'Загрузить');
    // FUND_DOC_REMOVE_V1 — убрать ошибочно приложенный документ.
    //
    // «Заменить» требует СРАЗУ новый файл. Когда приложили не тот скан, а
    // правильного под рукой ещё нет, слот должен вернуться в «Не приложен», а
    // не держать неверный документ до тех пор, пока замена найдётся.
    //
    // Подтверждение спрашиваем, хотя удаление мягкое и запись в базе остаётся:
    // для сотрудника документ исчезает с экрана и этап снова закрывается, и
    // случайный щелчок по соседней кнопке не должен это устраивать.
    const removeBtn = doc ? h('button', {
      class: 'btn fdoc__btn fdoc__btn--danger', type: 'button',
      onclick: async () => {
        if (!window.confirm(fill('Удалить документ «{doc}»?', { doc: tr(docLabel(key)) }) + '\n\n'
          + tr('Слот снова станет пустым, и этап, который требует этот документ, будет закрыт.'))) return;
        try {
          await rpc('fund_case_remove_doc', { case_id: c.id, document_id: doc.id });
          toast(tr('Документ удалён.'), 'ok');
          await load(); paintBoard(); await refresh();
        } catch (e) {
          // Сервер отказывает, когда случай стоит на этапе, требующем
          // документов, и объясняет, что сделать. Показываем ЕГО текст.
          toast(e.message, 'fail');
        }
      },
    }, 'Удалить') : null;
    const reuseBtn = (!doc && reuse) ? h('button', {
      class: 'btn fdoc__btn', type: 'button', title: reuse.file_name,
      onclick: async () => {
        try { await rpc('fund_case_reuse_doc', { case_id: c.id, from_document_id: reuse.id }); toast(tr('Документ перенесён.'), 'ok'); await load(); paintBoard(); await refresh(); }
        catch (e) {
          toast(tr(e.message), 'fail');
          // Документ мог уйти из прошлого случая, пока окно было открыто
          // (clinical-documents-funds-8): окно — по свежему списку.
          await refresh();
        }
      },
    }, 'Взять из прошлого случая') : null;

    // Галочка — настоящий значок, а не символ «✔» шрифтом: в разных шрифтах
    // он разной ширины и съезжает относительно соседней строки.
    return h('div', { class: 'fdoc' + (doc ? ' is-done' : '') },
      h('span', { class: 'fdoc__mark' }, doc ? Icon('Check', { size: 13 }) : null),
      h('div', { class: 'fdoc__body' },
        h('div', { class: 'fdoc__name' }, docLabel(key)),
        h('div', { class: 'fdoc__meta' },
          doc ? (doc.file_name + ' · ' + fmtDate(doc.created_at) + (doc.user_name ? ' · ' + doc.user_name : '')) : 'Не приложен')),
      h('div', { class: 'fdoc__acts' }, openBtn, reuseBtn, uploadBtn, removeBtn), fileInp);
  }

  await refresh();
}

// EASYMED_REVIEW clinical-documents-funds-3 — «Удалённые заявки» (только администратор).
//
// Удаление мягкое (fund-case-delete.js), и тост, подсказка и отказ сервера обещают,
// что вернуть заявку может администратор. Без этого окна обещание было не выполнить:
// fund_cases_deleted и fund_case_restore не звал ни один экран, удалённую заявку было
// просто негде найти. Возвращённая встаёт на доску на тот же этап — с документами и
// историей.
async function openDeletedCases() {
  const { card, close } = modal('760px');
  const body = h('div', { class: 'modal-body', style: { display: 'block', overflowY: 'auto' } }, 'Загрузка…');
  card.append(
    h('header', { class: 'modal-head' }, h('h2', { style: { margin: 0 } }, 'Удалённые заявки'),
      h('button', { class: 'modal-close', onclick: close }, '×')),
    body);

  function row(r) {
    const btn = h('button', { class: 'btn btn-primary fdoc__btn', type: 'button' }, 'Вернуть');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await rpc('fund_case_restore', { case_id: r.id });
        toast(tr('Заявка возвращена на доску.'), 'ok');
        await load(); paintBoard(); await paint();
      } catch (e) {
        toast((e && e.message) || tr('Не удалось вернуть заявку.'), 'fail');
        btn.disabled = false;
      }
    });
    const fund = FUND_LABEL[r.fund] ? tr(FUND_LABEL[r.fund]) : r.fund;
    const stage = STAGE_LABEL[r.stage] ? tr(STAGE_LABEL[r.stage]) : r.stage;
    return h('div', { class: 'fdoc' },
      h('div', { class: 'fdoc__body' },
        h('div', { class: 'fdoc__name' }, [r.patient_name, r.mrn].filter(Boolean).join(' · ')),
        h('div', { class: 'fdoc__meta' }, [fund, stage, tr('Удалена') + ' ' + fmtDate(r.deleted_at), r.deleted_by_name]
          .filter(Boolean).join(' · ')),
        r.delete_reason ? h('div', { class: 'fdoc__meta' }, tr('Причина') + ': ' + r.delete_reason) : null),
      h('div', { class: 'fdoc__acts' }, btn));
  }

  async function paint() {
    let rows;
    try { rows = ((await rpc('fund_cases_deleted', {})) || {}).rows || []; }
    catch (e) {
      clear(body);
      body.append(h('div', { class: 'empty', style: { padding: '24px' } }, 'Не удалось загрузить удалённые заявки.'),
        h('div', { class: 'muted', style: { fontSize: '12px' } }, (e && e.message) || ''));
      return;
    }
    clear(body);
    if (!rows.length) {
      body.append(h('div', { class: 'empty', style: { padding: '24px' } }, 'Удалённых заявок нет.'));
      return;
    }
    body.append(
      h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } },
        'Возвращённая заявка встаёт на доску на тот же этап — с документами и историей.'),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, ...rows.map(row)));
  }

  await paint();
}
