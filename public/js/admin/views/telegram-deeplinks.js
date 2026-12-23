// TELEGRAM_DEEPLINK_V1 — «Ссылки в бота»: воронка из рекламы в Telegram.
//
// Маркетолог заводит ключ, пишет ответ бота и получает готовый URL для
// объявления: t.me/Novomedicsbot?start=price. Человек жмёт ссылку — бот сразу
// отдаёт прайс с PDF и кнопкой «Оставить заявку», не спрашивая телефон.
//
// Экран живёт в разделе «Коммерция» рядом с сайтом и заявками, а не в
// настройках бота: настройки бота — это токен и что он выдаёт пациентам,
// администраторская работа. Ссылки ведёт тот же человек, что и сайт.
//
// Правила ключа и сборка URL — public/js/shared/deeplink.js, общий с сервером
// и с самим ботом. Показывать здесь ссылку, собранную по своим правилам,
// означало бы однажды напечатать в объявлении URL, по которому бот молчит.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast, field } from '../ui.js';
import { uploadFile, signedUrl } from '../storage.js';
import { keyError, normaliseKey, deeplinkUrl, BUTTON_KINDS, DEFAULT_LEAD_BUTTON, STEP_MAX_DEPTH }
    from '../../shared/deeplink.js';

const TYPES = [
    ['callback',    'Обратный звонок'],
    ['appointment', 'Запись на приём'],
    ['contact',     'Вопрос'],
];
const TYPE_RU = Object.fromEntries(TYPES);

const KIND_RU = {
    lead:   'Начать заявку',
    link:   'Открыть страницу',
    answer: 'Показать подробности',      // своя страница внутри кнопки
};

const state = { rows: [], bot: '', busy: false, editing: null };
let refs = { root: null };

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || 'Не удалось выполнить запрос.');
    return data;
}

export async function renderTelegramDeeplinks(container) {
    clear(container);
    // tg-dl — крючок для стилей экрана: поля вне обёртки .field иначе выезжают
    // браузерными контролами (класс .inp нигде не описан).
    refs.root = h('div', { class: 'fade-in tg-dl' });
    container.appendChild(refs.root);
    await load();
}

async function load() {
    try {
        const d = await rpc('telegram_deeplinks_list');
        state.rows = d.rows || [];
        state.bot = d.bot_username || '';
    } catch (e) {
        state.rows = []; state.bot = '';
        toast(e.message, 'error');
    }
    paint();
}

function paint() {
    clear(refs.root);
    refs.root.appendChild(PageHead('Ссылки в бота', 'Реклама ведёт человека сразу в нужный разговор', 'Msg'));

    // Бот не подключён — ссылку собрать не из чего. Говорим это первым делом,
    // иначе маркетолог заполнит форму и получит пустую колонку «Ссылка», не
    // понимая почему.
    if (!state.bot) {
        refs.root.appendChild(h('div', { class: 'card', style: { padding: '16px 20px', marginBottom: '14px' } },
            h('b', null, 'Бот не подключён.'),
            h('div', { class: 'muted', style: { marginTop: '4px', fontSize: '13px' } },
                'Ссылки можно завести, но адрес для объявления появится только после того, '
                + 'как в «Telegram-бот» будет сохранён токен.'),
        ));
    }

    // DEEPLINK_FORM_FIRST_V1 — форма ВЫШЕ списка.
    //
    // Сверху стоит то, ради чего сюда пришли. Пока ссылок нет, список — это
    // пустая рамка с надписью «заведите первую ниже», и она отодвигает саму
    // форму за нижний край экрана: человек видит сообщение о том, что надо
    // сделать, но не видит, чем. Когда ссылки появятся, список станет
    // результатом работы — а результату место под инструментом, а не над ним.
    refs.root.appendChild(formCard());
    refs.root.appendChild(listCard());
}

// --- список -----------------------------------------------------------------

function listCard() {
    const card = h('div', { class: 'card', style: { marginBottom: '18px' } });
    card.appendChild(h('div', { class: 'card-header' },
        h('h3', null, Icon('Link', { size: 15 }), ' Ссылки')));

    if (!state.rows.length) {
        card.appendChild(h('div', { class: 'empty' }, 'Пока ни одной ссылки. Заполните форму выше — ссылка появится здесь.'));
        return card;
    }

    const tbody = h('tbody');
    for (const r of state.rows) tbody.appendChild(rowEl(r));

    card.appendChild(h('table', { class: 'tbl' },
        h('thead', null, h('tr', null,
            h('th', null, 'Название'),
            h('th', null, 'Ссылка для объявления'),
            h('th', null, 'Ответ'),
            h('th', { style: { textAlign: 'right' } }, 'Переходов'),
            h('th', { style: { textAlign: 'right' } }, 'Заявок'),
            h('th', { style: { textAlign: 'center' } }, 'Вкл.'),
            h('th', null, ''))),
        tbody));
    return card;
}

function rowEl(r) {
    const url = r.url || deeplinkUrl(state.bot, r.key);

    // Адрес в поле только для чтения, а не текстом: его копируют в объявление,
    // и выделять мышью длинную ссылку в ячейке таблицы неудобно до того, что
    // копируют с обрезанным хвостом.
    const urlInput = h('input', { class: 'inp', readonly: true, style: { fontSize: '12px', minWidth: '300px' } });
    urlInput.value = url;
    urlInput.addEventListener('focus', () => urlInput.select());

    const answer = (r.answer_ru || r.answer_uz || r.answer_en || '').trim();
    const chk = h('input', { type: 'checkbox' });
    chk.checked = !!r.active;
    chk.addEventListener('change', () => toggle(r, chk));

    return h('tr', { style: { opacity: r.active ? '1' : '0.55' } },
        h('td', null,
            h('div', null, h('b', null, r.title || r.key)),
            h('div', { class: 'muted', style: { fontSize: '11.5px' } }, r.key)),
        h('td', null, urlInput),
        h('td', { style: { maxWidth: '320px' } },
            h('div', { style: { fontSize: '12.5px' } }, TYPE_RU[r.request_type] || r.request_type),
            h('div', { class: 'muted', style: { fontSize: '11.5px', whiteSpace: 'nowrap',
                                                overflow: 'hidden', textOverflow: 'ellipsis' } },
                answer.slice(0, 70) || '— ответ не заполнен —'),
            r.file_name
                ? h('div', { class: 'muted', style: { fontSize: '11.5px' } }, '📎 ' + r.file_name)
                : null),
        h('td', { class: 'num', style: { textAlign: 'right' } }, String(r.starts || 0)),
        h('td', { class: 'num', style: { textAlign: 'right' } }, String(r.requests || 0)),
        h('td', { style: { textAlign: 'center' } }, chk),
        h('td', { style: { whiteSpace: 'nowrap' } },
            h('button', { class: 'btn btn-sm', onclick: () => edit(r) }, 'Изменить'),
            ' ',
            h('button', { class: 'btn btn-sm', onclick: () => remove(r) }, 'Удалить')),
    );
}

async function toggle(r, chk) {
    try {
        await rpc('telegram_deeplink_save', { ...r, active: chk.checked, buttons: r.buttons });
        r.active = chk.checked;
        toast(chk.checked ? 'Ссылка включена' : 'Ссылка выключена');
        paint();
    } catch (e) {
        chk.checked = !chk.checked;
        toast(e.message, 'error');
    }
}

async function remove(r) {
    // Статистика кампании уходит вместе со строкой, а ссылка в напечатанном
    // объявлении — нет. Спрашиваем прямо об этом.
    const msg = `Удалить «${r.title || r.key}»?\n\n`
        + `Переходов: ${r.starts || 0}, заявок: ${r.requests || 0} — эти цифры пропадут.\n`
        + 'Если ссылка уже в рекламе, её лучше ВЫКЛЮЧИТЬ галочкой, а не удалять.';
    if (!window.confirm(msg)) return;
    try {
        await rpc('telegram_deeplink_delete', { id: r.id });
        toast('Ссылка удалена');
        await load();
    } catch (e) { toast(e.message, 'error'); }
}

function edit(r) {
    state.editing = JSON.parse(JSON.stringify(r));
    paint();
    refs.root.querySelector('[data-form-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// --- форма ------------------------------------------------------------------

function blank() {
    return { id: 0, key: '', title: '', request_type: 'callback',
             answer_ru: '', answer_uz: '', answer_en: '', buttons: [],
             file_path: '', file_name: '', active: true };
}

function formCard() {
    const f = state.editing || blank();
    const editing = !!f.id;
    const card = h('div', { class: 'card', 'data-form-card': '1' });
    card.appendChild(h('div', { class: 'card-header' },
        h('h3', null, editing ? ('Изменить «' + (f.title || f.key) + '»') : 'Новая ссылка'),
        editing
            ? h('button', { class: 'btn btn-sm', onclick: () => { state.editing = null; paint(); } }, 'Отмена')
            : null));

    const body = h('div', { style: { padding: '16px 20px' } });

    const keyInp = h('input', { class: 'inp', placeholder: 'price', disabled: editing });
    keyInp.value = f.key;
    const titleInp = h('input', { class: 'inp', placeholder: 'Цена пакетов' });
    titleInp.value = f.title;
    const typeSel = h('select', { class: 'inp' },
        ...TYPES.map(([v, l]) => h('option', { value: v }, l)));
    typeSel.value = f.request_type;

    // Готовый адрес показываем ПРЯМО ПОД ключом и обновляем по мере ввода:
    // ключ существует только ради этой строки, и увидеть её после сохранения
    // поздно — к тому времени опечатку уже скопировали в объявление.
    const preview = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } });
    const refreshPreview = () => {
        const k = normaliseKey(keyInp.value);
        const err = k ? keyError(k) : '';
        preview.textContent = err ? err : (deeplinkUrl(state.bot, k) || 'Адрес появится после подключения бота');
        preview.style.color = err ? 'var(--crit-600)' : '';
    };
    keyInp.addEventListener('input', refreshPreview);
    refreshPreview();

    body.appendChild(h('div', { class: 'grid-3', style: { gap: '14px' } },
        h('div', null, field('Ключ', keyInp), preview),
        field('Название', titleInp),
        field('Тип заявки', typeSel),
    ));

    const ru = textarea(f.answer_ru, 'Роды в клинике — от 19 999 000 сум…', 5);
    const uz = textarea(f.answer_uz, '', 3);
    const en = textarea(f.answer_en, '', 3);
    body.appendChild(field('Ответ бота (RU)', ru));
    body.appendChild(h('div', { class: 'grid-2', style: { gap: '14px' } },
        field('Ответ бота (UZ)', uz), field('Ответ бота (EN)', en)));
    body.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '-6px' } },
        'Бот выберет язык по настройкам Telegram у человека. Пустой перевод заменяется русским.'));

    body.appendChild(h('label', { class: 'lbl', style: { marginTop: '16px', display: 'block' } },
        'Кнопки под ответом'));
    body.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px', marginBottom: '8px' } },
        'У кнопки «Показать подробности» своя страница: текст, фото и свои кнопки — '
        + 'так из одной ссылки собирается воронка.'));
    const buttons = buttonsEditor(f.buttons || []);
    body.appendChild(buttons.el);

    const file = fileRow(f);
    body.appendChild(file.el);

    const save = h('button', { class: 'btn btn-primary', style: { marginTop: '14px' } },
        editing ? 'Сохранить' : 'Добавить ссылку');
    save.addEventListener('click', async () => {
        if (state.busy) return;
        state.busy = true; save.disabled = true;
        try {
            await rpc('telegram_deeplink_save', {
                id: f.id || 0,
                key: keyInp.value, title: titleInp.value, request_type: typeSel.value,
                answer_ru: ru.value, answer_uz: uz.value, answer_en: en.value,
                buttons: buttons.value(),
                file_path: file.value().path, file_name: file.value().name,
                active: f.active !== false,
            });
            toast(editing ? 'Сохранено' : 'Ссылка добавлена');
            state.editing = null;
            await load();
        } catch (e) {
            toast(e.message, 'error');
        } finally {
            state.busy = false; save.disabled = false;
        }
    });
    body.appendChild(save);

    card.appendChild(body);
    return card;
}

function textarea(value, placeholder, rows) {
    const t = h('textarea', { class: 'inp', rows: String(rows), placeholder });
    t.value = value || '';
    return t;
}

// --- кнопки и шаги воронки ---------------------------------------------------
//
// TELEGRAM_DEEPLINK_FUNNEL_V1 — редактор рекурсивный, потому что рекурсивны
// сами данные: у кнопки «Показать подробности» есть СВОЯ страница — текст,
// фото и свои кнопки, — а у тех кнопок снова своя. Так в одной карточке
// собирается воронка: объявление → о враче с фотографией → цены → записаться.
//
// Отдельной рекламной ссылки под каждый шаг не нужно: ключ ссылки печатают в
// объявлении, а шаг воронки никто не рекламирует, и список «Ссылки в бота»
// забился бы служебными строками, которые нельзя ни выключить, ни посчитать.
// Шаг лежит внутри кнопки (см. shared/deeplink.js), и бот адресует его путём
// индексов — несколько байт независимо от длины текста.

const EMPTY_STEP = () => ({ answer_ru: '', answer_uz: '', answer_en: '',
                            file_path: '', file_name: '', buttons: [] });

const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

// Старая кнопка хранила в value либо ключ соседней ссылки, либо просто текст.
// Текст превращаем в страницу шага: содержимое то же, но рядом появляется
// место под фото и свои кнопки — ровно то, чего не хватало. Ключ оставляем
// ключом: та ссылка живёт отдельно и может рекламироваться сама по себе.
function migrateButton(b) {
    if (!b || b.kind !== 'answer' || b.step) return b;
    const v = String(b.value || '').trim();
    if (!v || state.rows.some((r) => r.key === v)) return b;
    return { ...b, value: '', step: { ...EMPTY_STEP(), answer_ru: v } };
}

function buttonsEditor(initial, depth = 0) {
    const items = (initial || []).map(migrateButton);
    const list = h('div', { class: 'tgfn-list' });

    const draw = () => {
        clear(list);
        if (!items.length) {
            list.appendChild(h('div', { class: 'tgfn-empty' },
                `Кнопок нет — бот поставит одну, «${DEFAULT_LEAD_BUTTON}», чтобы разговор не оборвался.`));
        }
        items.forEach((b, i) => list.appendChild(buttonRow(b, i)));
    };

    function buttonRow(b, i) {
        const text = h('input', { class: 'inp', placeholder: 'Записаться' });
        text.value = b.text || '';
        text.addEventListener('input', () => { b.text = text.value; });

        // Глубже STEP_MAX_DEPTH «подробности» не предлагаем: дальше бот всё
        // равно обрежет, и кнопка молча перестала бы работать.
        const kinds = BUTTON_KINDS.filter((k) => k !== 'answer' || depth < STEP_MAX_DEPTH);
        const kind = h('select', { class: 'inp' },
            ...kinds.map((k) => h('option', { value: k }, KIND_RU[k])));
        kind.value = kinds.includes(b.kind) ? b.kind : 'lead';

        const val = h('input', { class: 'inp', placeholder: 'https://novomedics.uz/rody' });
        val.value = b.kind === 'link' ? (b.value || '') : '';
        val.addEventListener('input', () => { if (kind.value === 'link') b.value = val.value; });

        // Второй вариант «подробностей» — открыть уже готовую ссылку целиком.
        // Пригождается, когда один и тот же ответ нужен в нескольких воронках.
        const others = state.rows.filter((r) => r.key && r.key !== (state.editing && state.editing.key));
        const target = h('select', { class: 'inp' },
            h('option', { value: '' }, 'Своя страница'),
            ...others.map((r) => h('option', { value: r.key }, 'Готовая ссылка: ' + (r.title || r.key))));
        target.value = b.step ? '' : (others.some((r) => r.key === b.value) ? b.value : '');

        const panel = h('div', { class: 'tgfn-panel' });
        const paintPanel = () => {
            clear(panel);
            const own = kind.value === 'answer' && !target.value;
            panel.style.display = own ? '' : 'none';
            if (!own) return;
            if (!b.step) b.step = EMPTY_STEP();
            panel.appendChild(stepEditor(b.step, depth + 1));
        };

        const sync = () => {
            b.kind = kind.value;
            if (b.kind === 'link') b.value = val.value;
            else if (b.kind === 'lead') { b.value = ''; b.step = null; }
            else if (target.value) { b.value = target.value; b.step = null; }
            else b.value = '';
            val.style.display = b.kind === 'link' ? '' : 'none';
            target.style.display = b.kind === 'answer' ? '' : 'none';
            paintPanel();
        };
        kind.addEventListener('change', sync);
        target.addEventListener('change', sync);

        const del = h('button', { class: 'btn btn-sm tgfn-del', title: 'Убрать кнопку' }, '✕');
        del.addEventListener('click', () => { items.splice(i, 1); draw(); });

        const row = h('div', { class: 'tgfn-row' },
            h('div', { class: 'tgfn-head' },
                h('span', { class: 'tgfn-num' }, String(i + 1)),
                h('div', { class: 'tgfn-cell' }, text),
                h('div', { class: 'tgfn-cell tgfn-kind' }, kind),
                h('div', { class: 'tgfn-cell' }, val, target),
                del),
            panel);
        sync();
        return row;
    }

    const add = h('button', { class: 'btn btn-sm tgfn-add' }, '+ Добавить кнопку');
    add.addEventListener('click', () => { items.push({ text: '', kind: 'lead', value: '' }); draw(); });

    draw();
    const el = h('div', { class: 'tgfn' }, list, add);
    // items — живой массив: шаг-родитель держит на него ссылку и получает
    // добавленные кнопки без пересборки формы.
    return { el, items, value: () => items };
}

// Страница одного шага: что человек увидит, нажав кнопку.
function stepEditor(step, depth) {
    const ru = h('textarea', { class: 'inp', rows: '5',
        placeholder: 'Что увидит человек: о враче, условия акции, цены…' });
    ru.value = step.answer_ru || '';
    ru.addEventListener('input', () => { step.answer_ru = ru.value; });

    const uz = h('textarea', { class: 'inp', rows: '2', placeholder: 'O‘zbekcha' });
    const en = h('textarea', { class: 'inp', rows: '2', placeholder: 'English' });
    uz.value = step.answer_uz || '';
    en.value = step.answer_en || '';
    uz.addEventListener('input', () => { step.answer_uz = uz.value; });
    en.addEventListener('input', () => { step.answer_en = en.value; });

    // Переводы прячем за кнопкой: заполняют их редко, а три пустых поля на
    // каждом шаге воронки превращают форму в простыню.
    const langs = h('div', { class: 'tgfn-langs' }, field('UZ', uz), field('EN', en));
    const hasLangs = !!(step.answer_uz || step.answer_en);
    langs.style.display = hasLangs ? '' : 'none';
    const langBtn = h('button', { class: 'btn btn-sm tgfn-ghost' }, hasLangs ? 'Скрыть перевод' : 'Перевод UZ / EN');
    langBtn.addEventListener('click', () => {
        const show = langs.style.display === 'none';
        langs.style.display = show ? '' : 'none';
        langBtn.textContent = show ? 'Скрыть перевод' : 'Перевод UZ / EN';
    });

    const kids = buttonsEditor(step.buttons || [], depth);
    step.buttons = kids.items;

    return h('div', { class: 'tgfn-step' },
        h('div', { class: 'tgfn-grid' },
            h('div', { class: 'tgfn-col' },
                h('div', { class: 'tgfn-lbl' }, 'Текст ответа'),
                ru, langs, langBtn),
            h('div', { class: 'tgfn-col' },
                h('div', { class: 'tgfn-lbl' }, 'Фото или файл'),
                stepFile(step))),
        h('div', { class: 'tgfn-lbl tgfn-lbl--next' }, 'Что дальше — кнопки этого шага'),
        kids.el);
}

// Файл шага. Тот же бакет и тот же предел, что у файла самой ссылки, но форма
// компактная: она стоит внутри кнопки, а не отдельной строкой карточки.
function stepFile(step) {
    const thumb = h('div', { class: 'tgfn-thumb' });
    const name = h('div', { class: 'tgfn-fname' }, step.file_name || 'не выбран');
    const inp = h('input', { type: 'file', accept: '.pdf,image/*', style: { display: 'none' } });
    const pick = h('button', { class: 'btn btn-sm' }, step.file_name ? 'Заменить' : 'Выбрать файл');
    const drop = h('button', { class: 'btn btn-sm tgfn-ghost' }, 'Убрать');
    drop.style.display = step.file_name ? '' : 'none';

    const showThumb = async () => {
        clear(thumb);
        if (!step.file_path) { thumb.classList.remove('is-on'); return; }
        thumb.classList.add('is-on');
        if (!IMAGE_RE.test(step.file_name || step.file_path)) { thumb.textContent = 'PDF'; return; }
        try {
            const rel = step.file_path.replace(/^telegram-media\//, '');
            const url = await signedUrl('telegram-media', rel);
            // Ссылка подписывается на час и может не выдаться (бакет, политика) —
            // тогда показываем скрепку, а не пустую серую плиту.
            if (url) thumb.appendChild(h('img', { src: url, alt: '' }));
            else thumb.textContent = '📎';
        } catch { thumb.textContent = '📎'; }
    };

    pick.addEventListener('click', () => inp.click());
    drop.addEventListener('click', () => {
        step.file_path = ''; step.file_name = '';
        name.textContent = 'не выбран';
        pick.textContent = 'Выбрать файл';
        drop.style.display = 'none';
        showThumb();
    });

    inp.addEventListener('change', async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        // 10 МБ — предел Telegram для документа от бота. Проверяем ДО загрузки:
        // иначе файл ляжет на диск, а бот его не отправит.
        if (file.size > 10 * 1024 * 1024) return toast('Файл больше 10 МБ — Telegram такой не примет.', 'error');
        name.textContent = 'загрузка…';
        try {
            const up = await uploadFile('telegram-media', file, 'deeplinks/');
            step.file_path = 'telegram-media/' + up.path;
            step.file_name = up.name;
            name.textContent = up.name;
            pick.textContent = 'Заменить';
            drop.style.display = '';
            showThumb();
        } catch (e) {
            name.textContent = step.file_name || 'не выбран';
            toast(e.message || 'Не удалось загрузить файл', 'error');
        }
    });

    showThumb();
    return h('div', { class: 'tgfn-file' },
        thumb,
        h('div', { class: 'tgfn-fmeta' }, name,
            h('div', { class: 'tgfn-hint' }, 'фото или PDF, до 10 МБ')),
        h('div', { class: 'tgfn-fbtns' }, pick, drop, inp));
}


// --- файл --------------------------------------------------------------------

function fileRow(f) {
    let path = f.file_path || '';
    let name = f.file_name || '';

    const label = h('span', { class: 'muted', style: { fontSize: '12.5px' } }, name || 'не выбран');
    const inp = h('input', { type: 'file', accept: '.pdf,image/*', style: { display: 'none' } });
    const pick = h('button', { class: 'btn btn-sm' }, 'Выбрать файл');
    pick.addEventListener('click', () => inp.click());

    const clearBtn = h('button', { class: 'btn btn-sm', style: { display: name ? '' : 'none' } }, 'Убрать');
    clearBtn.addEventListener('click', () => {
        path = ''; name = '';
        label.textContent = 'не выбран';
        clearBtn.style.display = 'none';
    });

    inp.addEventListener('change', async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        // 10 МБ — не выдумка: столько Telegram принимает у бота для документа.
        // Проверяем ДО загрузки, иначе файл уедет на диск, а бот его не
        // отправит, и причина будет видна только в логе.
        if (file.size > 10 * 1024 * 1024) return toast('Файл больше 10 МБ — Telegram такой не примет.', 'error');
        label.textContent = 'загрузка…';
        try {
            const up = await uploadFile('telegram-media', file, 'deeplinks/');
            path = 'telegram-media/' + up.path;
            name = up.name;
            label.textContent = name;
            clearBtn.style.display = '';
        } catch (e) {
            label.textContent = 'не выбран';
            toast(e.message || 'Не удалось загрузить файл', 'error');
        }
    });

    const el = h('div', { style: { marginTop: '14px' } },
        h('label', { class: 'lbl' }, 'Файл к ответу'),
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center' } }, pick, label, clearBtn, inp),
        h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '4px' } },
            'PDF или фото, до 10 МБ — бот пришлёт его вторым сообщением после ответа.'));

    return { el, value: () => ({ path, name }) };
}
