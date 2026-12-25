// TELEGRAM_BOT_V1 — Настройки → «Telegram-бот».
//
// Пациент получает свои документы в Telegram; здесь администратор вводит токен
// бота и решает, что именно бот выдаёт. Это первый слайс: хранение токена,
// проверка связи и режимы. Сам опрос Telegram, связывание чатов по номеру
// телефона и выдача PDF приходят следующими слайсами — поэтому переключатель
// «Бот включён» честно подписан как «пока ничего не делает».
//
// Токен НИКОГДА не приезжает в браузер: сервер отдаёт только последние четыре
// символа (token_hint), чтобы администратор узнал сохранённый токен, не увидев
// его. Всё общение — через admin-only RPC; таблица telegram_settings намеренно
// не зарегистрирована в schema-registry, поэтому через /api/db её не прочитать.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast, field, checkField, fmtDateTime } from '../ui.js';
import { uploadFile } from '../storage.js';
import { LAST_VISIT_PERIODS } from '../../shared/telegram-segments.js';   // TELEGRAM_PUSH_SEGMENTS_V1 — тот же список, что у сервера   // TELEGRAM_CHANNEL_PUSH_V1 — та же корзина, что у баннера рассылки

const DOC_KINDS = [
    ['lab',        'Результаты анализов',      'Готовый результат из лаборатории'],
    ['conclusion', 'Заключения консультаций',  'Подписанное заключение врача'],
    ['diag',       'Диагностические заключения', 'УЗИ, рентген и другая диагностика'],
    ['invoice',    'Счета и чеки',             'Только по запросу пациента — автоматически не рассылаются'],
    ['file',       'Загруженные файлы',        'Сканы и файлы, прикреплённые к визиту'],
];

// section: null — показываем плитку разделов; 'api' | 'push' — открытый раздел.
const state = { s: null, busy: false, section: null };
let refs = { root: null };

// TG_FOLD_V1 — карточка «Что и как выдаёт бот» складывается.
//
// Состояние живёт в localStorage, а не в модуле: paint() перерисовывает всю
// страницу после каждого сохранения, и сложенная карточка иначе раскрывалась бы
// сама при первом же щелчке по галочке внутри неё.
//
// По умолчанию РАЗВЁРНУТА: настройки, которые не видно, считаются выключенными,
// а тут выключенным считается бот. Свернул — запомнили.
const FOLD_KEY = 'easymed_tg_mode_collapsed';
function foldRead() {
    try { return localStorage.getItem(FOLD_KEY) === '1'; } catch (_) { return false; }
}
function foldWrite(collapsed) {
    try { localStorage.setItem(FOLD_KEY, collapsed ? '1' : '0'); } catch (_) { /* приватный режим — просто не запомним */ }
}

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || 'Не удалось выполнить запрос.');
    return data;
}

export async function renderTelegramSettings(container, { onNavigate } = {}) {
    clear(container);
    refs.onNavigate = onNavigate;
    refs.root = h('div', { class: 'fade-in' });
    container.appendChild(refs.root);

    refs.root.appendChild(PageHead({
        title: 'Telegram-бот',
        subtitle: 'Настройка подключения к Telegram и рассылка уведомлений тем, кто подключён к боту.',
    }));

    const body = h('div');
    refs.root.appendChild(body);
    refs.body = body;

    body.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));
    try {
        state.s = await rpc('telegram_settings_get');
    } catch (e) {
        clear(body);
        body.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
            'Не удалось загрузить настройки: ' + e.message));
        return;
    }
    paint();
}

// TELEGRAM_SECTIONS_V1 — экран разбит на разделы, как «Отчёты».
//
// Раньше всё лежало одной лентой: токен, что выдаёт бот, отчёт в группу — и
// каждый новый блок делал её длиннее. Разделы отвечают на «куда идти»
// плиткой, а не прокруткой: сначала настройка связи, потом рассылка.
const SECTIONS = [
    { id: 'api',  icon: 'Key',  title: 'Настройка Telegram API',
      desc: 'Токен бота, проверка связи, что именно бот выдаёт пациентам и ежедневный отчёт в группу.' },
    { id: 'push', icon: 'Msg',  title: 'Push-уведомления',
      desc: 'Новость, фото или PDF — всем, кто подключён к боту. Адресная рассылка по визитам и врачам живёт в «Отчёты → Telegram-бот».' },
    // TELEGRAM_DEEPLINK_V1 — плитка ведёт на существующий экран «Ссылки в бота»,
    // а НЕ повторяет его здесь. Две копии одного редактора — это два набора
    // ссылок, которые однажды разойдутся, и разойдутся молча.
    // Плитка тут нужна потому, что искать рекламные ссылки будут в настройках
    // бота: это его продолжение наружу, а не отдельная сущность.
    { id: 'deeplinks', icon: 'Link', title: 'Ссылки в бота', nav: 'telegram-deeplinks',
      desc: 'Рекламная ссылка открывает бота и сразу выдаёт прайс, PDF или описание — без «подтвердите номер».' },
];

function paint() {
    clear(refs.body);
    if (!state.section) return refs.body.appendChild(sectionHub());

    const back = h('button', {
        class: 'btn btn-sm', type: 'button', style: { marginBottom: '14px' },
        onclick: () => { state.section = null; paint(); },
    }, '← Все разделы');
    refs.body.appendChild(back);

    if (state.section === 'api') {
        refs.body.appendChild(tokenCard());
        refs.body.appendChild(modeCard());
        refs.body.appendChild(helpCard());
    } else if (state.section === 'push') {
        refs.body.appendChild(pushCard());
    }
}

function sectionHub() {
    return h('div', {
        style: {
            display: 'grid', gap: '14px', marginTop: '6px',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gridAutoRows: '1fr',
        },
    }, ...SECTIONS.map(sectionCard));
}

function sectionCard(sec) {
    return h('button', {
        type: 'button',
        onclick: () => {
            // Плитка-ссылка уводит на свой экран; обычная открывает раздел здесь.
            if (sec.nav) return void (refs.onNavigate && refs.onNavigate(sec.nav));
            state.section = sec.id; paint();
        },
        style: {
            display: 'flex', alignItems: 'flex-start', gap: '14px', textAlign: 'left',
            padding: '18px 20px', background: 'var(--white, #fff)',
            border: '1px solid var(--ink-100)', borderRadius: '14px',
            boxShadow: 'var(--shadow-xs, 0 1px 2px rgba(11,20,24,0.05))', cursor: 'pointer', fontFamily: 'inherit',
            transition: 'border-color .12s, box-shadow .12s, transform .12s',
        },
        onmouseenter: (e) => { e.currentTarget.style.borderColor = 'var(--primary-300)'; e.currentTarget.style.transform = 'translateY(-1px)'; },
        onmouseleave: (e) => { e.currentTarget.style.borderColor = 'var(--ink-100)'; e.currentTarget.style.transform = 'none'; },
    },
        h('div', {
            style: {
                width: '40px', height: '40px', borderRadius: '11px', flex: '0 0 auto',
                background: 'var(--primary-50)', color: 'var(--primary-700)',
                display: 'grid', placeItems: 'center',
            },
        }, Icon(sec.icon, { size: 18 })),
        h('div', { style: { minWidth: 0 } },
            h('div', { style: { fontSize: '14.5px', fontWeight: 700, color: 'var(--ink-900)' } }, sec.title),
            h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px', lineHeight: 1.45 } }, sec.desc),
            h('div', { style: { marginTop: '10px', fontSize: '12px', fontWeight: 600, color: 'var(--primary-700)', display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                (sec.nav ? 'Перейти ' : 'Открыть '), Icon('ArrowRight', { size: 12 })),
        ),
    );
}

// ---------------------------------------------------------------------------
// TELEGRAM_PUSH_FILES_V1 — push-уведомление всем, кто подключён к боту
//
// Адресат — пользователи САМОГО бота, не канал. Под капотом это рассылка
// (broadcast) без фильтров: там уже есть пауза под лимиты Telegram, пометка
// заблокировавших и запись в ленту переписки. Адресная рассылка по визитам и
// врачам осталась на своём экране — «Отчёты → Telegram-бот».
// ---------------------------------------------------------------------------
// TG_PUSH_THREE_COLUMNS_V1 — рассылка в три колонки: что отправляем, как это
// увидит пациент, кому и кнопка «Отправить».
//
// Раньше всё лежало одной лентой на полторы тысячи пикселей: фильтры сверху,
// текст, файл, ссылка, и только в самом низу — кнопка. Отправитель видел
// одновременно либо текст, либо получателей, но никогда и то и другое, а
// проверить, как сообщение выглядит в телефоне, было нельзя вовсе: узнавали
// постфактум, после рассылки на две сотни человек, которую не отозвать.
//
// Теперь: слева — содержимое, в центре — живой предпросмотр ровно тем же
// составом (фото с подписью, текст, кнопка), справа — аудитория и отправка.
// Колонки сворачиваются в одну на узком экране (auto-fit), так что планшет
// регистратуры ничего не теряет.
function pushCard() {
    // Внешняя обёртка — НЕ карточка: карточки теперь сами колонки, а карточка
    // внутри карточки читается как ошибка вёрстки, а не как структура.
    const card = h('div');

    card.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' } },
        Icon('Msg'), h('div', { style: { fontWeight: '600' } }, 'Push-уведомление')));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '14px' } },
        'Уходит всем, кто подключился к боту. Бот может написать только тому, кто сам его открыл, — '
        + 'поэтому это не «все пациенты клиники», а именно подключившиеся.'));

    // Шапка колонки: плитка-иконка, заголовок с подписью и номер шага —
    // ровно как в карточках «Настроек» (.set-card), чтобы экран не выглядел
    // чужим внутри того же продукта.
    const colHead = (n, icon, title, sub, accent, icoBg) => h('div', { class: 'tgp-head' },
        h('div', { class: 'tgp-ico' }, Icon(icon, { size: 17 })),
        h('div', { class: 'tgp-headtext' },
            h('div', { class: 'tgp-title' }, title),
            h('div', { class: 'tgp-sub' }, sub)),
        h('div', { class: 'tgp-step' }, String(n)));
    const column = (n, icon, title, sub, accent, icoBg, body) => {
        const el = h('div', { class: 'tgp-col' },
            colHead(n, icon, title, sub, accent, icoBg), h('div', { class: 'tgp-body' }, ...body));
        // ui.js кладёт объект style через Object.assign, а он НЕ умеет
        // CSS-переменные: el.style['--tgp-accent'] молча не делает ничего, и
        // все три колонки получились бы одного цвета. Ставим напрямую.
        el.style.setProperty('--tgp-accent', accent);
        el.style.setProperty('--tgp-ico-bg', icoBg);
        return el;
    };

    // ── Колонка 1: что отправляем ───────────────────────────────────────────
    // Размеры и вид — из CSS (.tgp-body textarea), здесь только смысл поля:
    // инлайновые width/resize перебивали бы оформление остальных полей.
    const text = h('textarea', { rows: '7', placeholder: 'Например: Уважаемые пациенты! С понедельника клиника работает до 20:00.' });

    const fileName = h('span', { class: 'muted', style: { fontSize: '12px' } }, 'файл не выбран');
    let filePath = null;
    let fileKind = '';      // 'photo' | 'file' — чем это уйдёт в Telegram
    let fileLabel = '';     // имя для предпросмотра
    let fileUrl = '';       // локальный objectURL картинки, до всякой загрузки
    const fileInput = h('input', {
        type: 'file', accept: 'image/*,application/pdf', style: { display: 'none' },
        onchange: async () => {
            const f = fileInput.files && fileInput.files[0];
            if (!f) return;
            // Предпросмотр рисуем СРАЗУ, не дожидаясь загрузки на сервер:
            // человек выбрал файл и хочет видеть результат, а не «загрузка…».
            if (fileUrl) { try { URL.revokeObjectURL(fileUrl); } catch (_) { /* уже отозван */ } }
            fileKind = /^image\//.test(f.type) ? 'photo' : 'file';
            fileLabel = f.name;
            fileUrl = fileKind === 'photo' ? URL.createObjectURL(f) : '';
            fileName.textContent = 'загрузка…';
            paintPreview();
            try {
                const up = await uploadFile('telegram-media', f, 'push/');
                // Путь храним БЕЗ имени корзины: ровно так его ждёт readMedia()
                // на сервере — как и баннер рассылки.
                filePath = String(up.path || up).replace(/^telegram-media\//, '');
                fileName.textContent = f.name;
            } catch (e) {
                filePath = null; fileKind = ''; fileLabel = ''; fileUrl = '';
                fileName.textContent = 'не загрузилось: ' + (e.message || e);
            }
            paintPreview();
        } });
    const pickBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => fileInput.click() },
        'Прикрепить фото или PDF');
    const clearBtn = h('button', { class: 'btn btn-sm', type: 'button',
        onclick: () => {
            if (fileUrl) { try { URL.revokeObjectURL(fileUrl); } catch (_) { /* уже отозван */ } }
            filePath = null; fileKind = ''; fileLabel = ''; fileUrl = '';
            fileInput.value = ''; fileName.textContent = 'файл не выбран';
            paintPreview();
        } }, 'Убрать');

    // Ссылку внутри текста Telegram тоже сделает кликабельной, но кнопка
    // заметнее: она одна, крупная и подписана действием.
    const linkUrl = h('input', { type: 'url', placeholder: 'https://novomedics.uz/ru/appointment' });
    const linkText = h('input', { type: 'text', placeholder: 'Записаться', maxlength: '64' });

    const colMessage = column(1, 'Edit', 'Сообщение', 'Файл, текст и кнопка',
        'var(--primary-600)', 'var(--primary-50)', [
        h('div', { class: 'tgp-attach' }, fileInput, pickBtn, clearBtn),
        fileName,
        field('Текст уведомления', text),
        h('div', { class: 'tgp-hint' },
            'Картинка уходит фотографией с подписью, PDF и прочее — файлом. '
            + 'Если текст длиннее 1024 символов, он уйдёт отдельным сообщением следом: обрезать его нельзя.'),
        field('Ссылка на кнопке (необязательно)', linkUrl),
        h('div', { class: 'tgp-hint' }, 'Только https://. Пусто — сообщение уйдёт без кнопки.'),
        field('Надпись на кнопке', linkText),
    ]);

    // ── Колонка 2: как это увидит пациент ───────────────────────────────────
    //
    // Не «примерно похоже», а тот же состав, что уйдёт в Telegram: фото с
    // подписью или файл, текст, кнопка. Предел в 1024 символа показан второй
    // «плашкой» — именно так Telegram и доставит длинную подпись к фото.
    const bubble = h('div');
    const preview = h('div', { class: 'tgp-chat' }, bubble);

    const colPreview = column(2, 'Phone', 'Как увидит пациент', 'Живой предпросмотр',
        '#4b52b0', '#e9ebfb', [
        preview,
        h('div', { class: 'tgp-hint' },
            'Так сообщение придёт в Telegram. Обновляется, пока вы печатаете; отправлено ещё не будет.'),
    ]);

    function paintPreview() {
        clear(bubble);
        const body = String(text.value || '');
        const url = String(linkUrl.value || '').trim();
        // EASYMED_REVIEW telegram-7 — та же надпись по умолчанию, что ставит
        // сервер (normalizeLink в broadcast.js): предпросмотр не должен обещать
        // пациенту другую кнопку, чем придёт.
        const label = String(linkText.value || '').trim() || 'Подробнее';
        const hasAny = body.trim() || fileKind || url;

        if (!hasAny) {
            bubble.appendChild(h('div', { class: 'tgp-empty' },
                'Пока пусто. Напишите текст или прикрепите файл — здесь появится сообщение.'));
            return;
        }

        // Пузырь входящего сообщения: белый, слева, с хвостиком-скруглением.
        const msg = h('div', { class: 'tgp-bubble' });

        if (fileKind === 'photo' && fileUrl) {
            msg.appendChild(h('img', { src: fileUrl, alt: '' }));
        } else if (fileKind === 'file') {
            msg.appendChild(h('div', { class: 'tgp-file' },
                h('div', { class: 'tgp-file-ico' }, 'PDF'),
                h('div', { style: { minWidth: 0 } },
                    h('div', { class: 'tgp-file-name' }, fileLabel || 'файл'),
                    h('div', { class: 'muted', style: { fontSize: '11px' } }, 'документ'))));
        }

        // Подпись к фото Telegram режет на 1024 символа — остальное приходит
        // вторым сообщением. Показываем это честно, двумя пузырями.
        const CAPTION_MAX = 1024;
        const split = !!fileKind && body.length > CAPTION_MAX;
        const first = split ? body.slice(0, CAPTION_MAX) : body;
        if (first) msg.appendChild(h('div', { class: 'tgp-text' }, first));
        if (url) msg.appendChild(h('div', { class: 'tgp-tgbtn' }, label));
        msg.appendChild(h('div', { class: 'tgp-time' }, 'сейчас'));
        bubble.appendChild(msg);

        if (split) {
            bubble.appendChild(h('div', { class: 'tgp-bubble' },
                h('div', { class: 'tgp-text' }, body.slice(CAPTION_MAX))));
            bubble.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px' } },
                'Длинный текст придёт вторым сообщением — это Telegram, а не ошибка.'));
        }
    }
    for (const el of [text, linkUrl, linkText]) el.addEventListener('input', paintPreview);

    // ── Колонка 3: кому и отправка ──────────────────────────────────────────
    const gender = h('select', null,
        h('option', { value: '' }, 'Любой'),
        h('option', { value: 'male' }, 'Мужчины'),
        h('option', { value: 'female' }, 'Женщины'));
    // Ширину задаёт .tgp-age (две равные половины), а не инлайновые 80px:
    // инлайновый стиль перебил бы CSS, и поля снова разъехались бы.
    const ageMin = h('input', { type: 'number', min: '0', max: '120', placeholder: 'от' });
    const ageMax = h('input', { type: 'number', min: '0', max: '120', placeholder: 'до' });
    const lastVisit = h('select', null,
        h('option', { value: '' }, 'Неважно'),
        ...LAST_VISIT_PERIODS.map((p) => h('option', { value: p.id }, p.label)));

    // TELEGRAM_PUSH_DOCTOR_GROUP_V1 — «к какому врачу приходил» и «какую группу
    // услуг получал». Оба списка грузятся один раз при открытии раздела;
    // «Любой»/«Любая» остаются выбранными, пока список едет, поэтому экран
    // работоспособен и до ответа сервера.
    const doctor = h('select', null, h('option', { value: '' }, 'Любой'));
    const svcType = h('select', null, h('option', { value: '' }, 'Любая'));
    (async () => {
        try {
            const { data } = await supabase.from('users')
                .select('id, full_name, specialty')
                .eq('role', 'doctor').eq('is_active', true).order('full_name');
            for (const d of (data || [])) {
                doctor.appendChild(h('option', { value: String(d.id) },
                    d.full_name + (d.specialty ? ' · ' + d.specialty : '')));
            }
        } catch (e) { console.warn('[push] doctors:', e && e.message); }
    })();
    (async () => {
        try {
            const { data } = await supabase.from('service_types')
                .select('id, name, active').order('name');
            for (const t of (data || [])) {
                if (t.active === 0 || t.active === false) continue;
                svcType.appendChild(h('option', { value: String(t.id) }, t.name));
            }
        } catch (e) { console.warn('[push] service types:', e && e.message); }
    })();

    const count = h('span', { style: { fontWeight: '700' } }, '…');
    const countNote = h('span', { class: 'muted', style: { fontSize: '12px' } }, '');

    const currentFilters = () => {
        const f = {};
        if (gender.value) f.gender = gender.value;
        if (ageMin.value !== '') f.age_min = Number(ageMin.value);
        if (ageMax.value !== '') f.age_max = Number(ageMax.value);
        if (lastVisit.value) f.last_visit = lastVisit.value;
        if (doctor.value) f.doctor_id = Number(doctor.value);
        if (svcType.value) f.service_type_id = Number(svcType.value);
        return f;
    };

    // Счётчик получателей живёт рядом с кнопкой и обновляется на каждое
    // изменение фильтра. Без него «отправить всем, кто подходит» — это
    // отправка вслепую: сколько людей за этим «всем», видно только постфактум.
    let previewSeq = 0;
    async function refreshCount() {
        const mine = ++previewSeq;
        count.textContent = '…';
        countNote.textContent = '';
        try {
            const p = await rpc('telegram_broadcast_preview', { filters: currentFilters() });
            // Ответы могут прийти не в том порядке, в каком ушли: показываем
            // только самый свежий, иначе счётчик соврёт устаревшим числом.
            if (mine !== previewSeq) return;
            count.textContent = String(p.count || 0);
            countNote.textContent = p.count ? '' : ' — под фильтр никто не подходит, отправлять нечего';
        } catch (e) {
            if (mine !== previewSeq) return;
            count.textContent = '?';
            countNote.textContent = ' — не удалось посчитать: ' + (e.message || e);
        }
    }
    for (const el of [gender, ageMin, ageMax, lastVisit, doctor, svcType]) el.onchange = refreshCount;

    const sendBtn = h('button', { class: 'btn btn-primary', type: 'button', style: { width: '100%' },
        onclick: async () => {
            // Единственная кнопка на странице со спросом: разосланное
            // уведомление уже прочитано людьми, отозвать его нельзя.
            if (!window.confirm('Отправить push? Получателей: ' + (count.textContent || '?')
                    + '. Отменить рассылку нельзя.')) return;
            await run(sendBtn, async () => {
                const r = await rpc('telegram_push_send', {
                    text: text.value, file_path: filePath, filters: currentFilters(),
                    link_url: linkUrl.value, link_text: linkText.value,
                });
                toast('Отправка начата: получателей ' + (r.audience_count || 0) + '.', 'success');
                text.value = '';
                linkUrl.value = ''; linkText.value = '';
                if (fileUrl) { try { URL.revokeObjectURL(fileUrl); } catch (_) { /* уже отозван */ } }
                filePath = null; fileKind = ''; fileLabel = ''; fileUrl = '';
                fileInput.value = ''; fileName.textContent = 'файл не выбран';
                paintPreview();
                await reloadHistory();
                await refreshCount();
            });
        } }, 'Отправить');

    const colSend = column(3, 'Send', 'Кому отправить', 'Фильтры и отправка',
        'var(--ok-700)', 'var(--ok-50)', [
        field('Пол', gender),
        h('div', { class: 'field' },
            h('label', null, 'Возраст'),
            h('div', { class: 'tgp-age' }, ageMin, h('span', { class: 'dash' }, '—'), ageMax)),
        field('Последний визит', lastVisit),
        field('Был у врача', doctor),
        field('Получал услуги группы', svcType),
        h('div', { class: 'tgp-hint' },
            'Врач считается и как врач визита, и как исполнитель услуги: пациент, '
            + 'которому УЗИ сделали в день приёма гинеколога, попадает и к тому, и к другому.'),
        h('div', { class: 'tgp-count' },
            h('span', { class: 'lbl' }, 'Получателей'), count, countNote),
        sendBtn,
        h('div', { class: 'tgp-hint' }, 'Отменить рассылку нельзя: сообщение уходит людям сразу.'),
    ]);

    // TG_PUSH_CALM_V2 — колонки равны по ширине И ПО ВЫСОТЕ (владелец попросил
    // «одного размера»). Было выравнивание по верху, и карточки обрывались
    // каждая на своём содержимом: первая втрое выше третьей, что читается как
    // сбой вёрстки, а не как три равноправных шага.
    //
    // Растягивается то, что в колонке главное: в предпросмотре — полотно
    // переписки, в отправке — счётчик с кнопкой прижаты к низу (margin-top:auto
    // в .tgp-count), поэтому «Отправить» у всех колонок на одной линии.
    card.appendChild(h('div', { class: 'tgp-grid' }, colMessage, colPreview, colSend));

    paintPreview();
    refreshCount();

    const histWrap = h('div', { style: { marginTop: '18px' } });
    card.appendChild(histWrap);
    // ── Статистика доставки ─────────────────────────────────────────────────
    //
    // ЧЕГО ЗДЕСЬ НЕТ: «просмотрено». Telegram не сообщает ботам, открыл ли
    // человек сообщение, — ни флагом, ни событием. Нарисовать такую цифру
    // можно, но она была бы выдуманной, а решения по ней принимались бы как
    // по настоящей. Поэтому показываем только то, что известно достоверно.
    let histTimer = null;
    async function reloadHistory() {
        clear(histWrap);
        let rows = [];
        try { rows = await rpc('telegram_push_history', { limit: 10 }); } catch { rows = []; }
        if (!rows.length) return;

        histWrap.appendChild(h('div', { style: { fontWeight: '600', marginBottom: '2px' } }, 'Последние отправки'));
        histWrap.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '10px' } },
            'Доставлено — Telegram принял сообщение и довёл до устройства. Прочитал ли человек, '
            + 'Telegram ботам не сообщает вовсе, поэтому «просмотрено» здесь нет и быть не может. '
            + 'Вместо него — «вернулись в бота»: сколько получателей после рассылки что-то в боте '
            + 'сделали (написали, нажали кнопку, забрали документ). Это измеримо и честно.'));

        const list = h('div', { class: 'tgp-hist' });
        histWrap.appendChild(list);

        // «Кому ушло» — из фильтров, сохранённых вместе с рассылкой. Вопрос
        // возникает всегда постфактум, а ответ на него лежал в базе и нигде не
        // показывался: в списке была только дата и текст.
        //
        // Имена врача и группы услуг берём из уже загруженных списков этого же
        // экрана: отдельный запрос ради двух подписей не нужен, а если список
        // ещё едет — честно показываем id, а не пустоту.
        const labelFromSelect = (sel, value) => {
            const opt = [...sel.options].find((o) => o.value === String(value));
            return opt ? opt.textContent : '#' + value;
        };
        const segmentOf = (raw) => {
            let f = {};
            try { f = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); } catch { f = {}; }
            const parts = [];
            if (f.gender) parts.push(f.gender === 'male' ? 'мужчины' : 'женщины');
            if (f.age_min != null && f.age_min !== '' || f.age_max != null && f.age_max !== '') {
                parts.push('возраст ' + (f.age_min || '…') + '–' + (f.age_max || '…'));
            }
            if (f.last_visit) {
                const p = LAST_VISIT_PERIODS.find((x) => x.id === f.last_visit);
                parts.push(p ? p.label.toLowerCase() : String(f.last_visit));
            }
            if (f.doctor_id) parts.push('врач: ' + labelFromSelect(doctor, f.doctor_id));
            if (f.service_type_id) parts.push('группа: ' + labelFromSelect(svcType, f.service_type_id));
            return parts.length ? parts.join(' · ') : 'все подключённые к боту';
        };

        let running = false;
        for (const r of rows) {
            const st = r.stats || {};
            const total = st.total != null && st.total > 0 ? st.total : (r.audience_count || 0);
            const sent = st.sent || 0, blocked = st.blocked || 0, failed = st.failed || 0, pending = st.pending || 0;
            // TELEGRAM_PUSH_OPENED_V1 — «вернулись в бота», а не «просмотрели»:
            // прочтение Telegram ботам не сообщает (см. пояснение над списком).
            const opened = st.opened || 0;
            const isRunning = r.status === 'running' || r.status === 'sending' || pending > 0;
            if (isRunning) running = true;

            // Доля, а не только число: 200 из 212 — «почти всем», 200 из 900 —
            // «что-то сломалось», и по голым цифрам это не различить.
            const pct = (n) => (total > 0 ? Math.round((n / total) * 100) : 0);
            const seg = (cls, n) => (n > 0 ? h('i', { class: cls, style: { width: pct(n) + '%' } }) : null);
            const dot = (color) => h('span', { class: 'tgp-dot', style: { background: color } });
            const leg = (color, label, n, extra) => (n > 0 ? h('span', null, dot(color),
                h('span', null, label, ' '), h('b', null, String(n)), extra ? h('span', null, ' ' + extra) : null) : null);

            list.appendChild(h('div', { class: 'tgp-hist-item' },
                h('div', { class: 'tgp-hist-top' },
                    h('span', { class: 'tgp-hist-when' }, fmtDateTime(r.sent_at || r.created_at)),
                    h('span', { class: 'tgp-badge ' + (isRunning ? 'run' : (r.status === 'failed' ? 'bad' : 'ok')) },
                        isRunning ? 'Идёт отправка' : (r.status === 'failed' ? 'Сбой' : 'Отправлено')),
                    r.author ? h('span', { class: 'tgp-hist-who' }, '· ' + r.author) : null,
                    r.link_url ? h('a', { href: r.link_url, target: '_blank', rel: 'noopener',
                        class: 'tgp-hist-who', style: { marginLeft: 'auto' } },
                        '🔗 ' + (r.link_text || 'ссылка')) : null),
                h('div', { class: 'tgp-hist-text' }, r.text_ru || '—'),
                h('div', { class: 'tgp-hist-seg' }, 'Кому: ', h('b', null, segmentOf(r.filters))),
                h('div', { class: 'tgp-bar' },
                    seg('s', sent), seg('b', blocked), seg('f', failed), seg('p', pending)),
                h('div', { class: 'tgp-legend' },
                    h('span', null, h('span', null, 'Получателей '), h('b', null, String(total))),
                    leg('var(--ok-500)', 'дошло', sent, total > 0 ? '· ' + pct(sent) + '%' : ''),
                    leg('var(--warn-500)', 'заблокировали бота', blocked, ''),
                    leg('var(--crit-500, #d9534f)', 'не доставлено', failed, ''),
                    leg('var(--ink-300)', 'в очереди', pending, '')),
                // Отдельной строкой и своими словами: это НЕ «просмотрели».
                // Внутри полосы доставки ему места нет — он меряет другое:
                // не «дошло ли», а «отозвался ли человек».
                total > 0 ? h('div', { class: 'tgp-opened' },
                    h('span', { class: 'tgp-dot', style: { background: 'var(--primary-500)' } }),
                    h('span', null, 'Вернулись в бота после рассылки: '),
                    h('b', null, String(opened)),
                    sent > 0 ? h('span', null, ' · ' + Math.round((opened / sent) * 100) + '% от доставленных') : null)
                  : null));
        }

        // Отправка идёт в фоне: счётчик, снятый в момент запуска, показал бы
        // ноль и так бы и замер. Пока есть неотправленные — обновляем сами.
        if (histTimer) { clearTimeout(histTimer); histTimer = null; }
        if (running) histTimer = setTimeout(reloadHistory, 3000);
    }
    reloadHistory();

    return card;
}

// TG_API_SECTION_RESTORE_V1 — карточки раздела «Настройка Telegram API».
//
// Они вызываются из paint() с первого дня, но при разбиении экрана на разделы
// (8175fe1) их тела потерялись: остались только вызовы. Раздел с тех пор
// открывался ПУСТЫМ — одна кнопка «← Все разделы» и белый экран, потому что
// ReferenceError на первом же tokenCard() обрывал отрисовку. Вместе с ними
// пропали их помощники statusRow()/banner(), поэтому возвращаются все четыре.
//
// Код взят из последнего рабочего состояния (79a1bd6) без правок по существу:
// задача — вернуть экран, а не переписать его.

// ---------------------------------------------------------------------------
// Статус — одной строкой, потому что это первое, что администратор ищет глазами
// ---------------------------------------------------------------------------
function statusRow() {
    const s = state.s;
    if (!s.has_token) {
        return banner('warn', 'Warning', 'Токен не задан', 'Бот не работает. Создайте бота в @BotFather и вставьте токен ниже.');
    }
    if (s.last_check_status === 'ok') {
        const who = s.bot_username ? '@' + s.bot_username : 'бот подтверждён';
        return banner('ok', 'Check', 'Связь с Telegram установлена · ' + who,
            s.last_check_at ? 'Последняя проверка: ' + fmtDateTime(s.last_check_at) : '');
    }
    if (s.last_check_status === 'error') {
        return banner('err', 'Warning', 'Telegram отклонил токен', s.last_check_error || '');
    }
    return banner('warn', 'Warning', 'Токен сохранён, связь не проверялась',
        'Нажмите «Проверить связь», чтобы убедиться, что токен рабочий.');
}

const BANNER_STYLE = {
    ok:   { bg: '#e8f6ed', fg: '#2e8b52' },
    warn: { bg: '#fdf3e1', fg: '#b07d1f' },
    err:  { bg: '#fbe8e8', fg: '#b03a3a' },
};
function banner(kind, icon, title, note) {
    const c = BANNER_STYLE[kind] || BANNER_STYLE.warn;
    return h('div', { class: 'row', style: {
        gap: '10px', alignItems: 'flex-start', background: c.bg, color: c.fg,
        padding: '12px 14px', borderRadius: '10px', marginBottom: '16px',
    } },
        h('span', { style: { flex: '0 0 auto', marginTop: '1px' } }, Icon(icon, { size: 15 })),
        h('div', null,
            h('div', { style: { fontWeight: '600' } }, title),
            note ? h('div', { style: { fontSize: '13px', opacity: '.85', marginTop: '2px' } }, note) : null),
    );
}

// ---------------------------------------------------------------------------
// Карточка токена
// ---------------------------------------------------------------------------

function tokenCard() {
    const s = state.s;
    const card = h('div', { style: { padding: '18px' } });
    card.appendChild(statusRow());

    // type=password — токен не должен светиться на экране в регистратуре, где
    // за спиной администратора стоит очередь.
    const input = h('input', {
        type: 'password', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' },
        placeholder: s.has_token ? 'Введите новый токен, чтобы заменить' : '1234567890:AAE…',
    });
    const showBtn = h('button', { class: 'btn btn-sm', type: 'button',
        onclick: () => {
            input.type = input.type === 'password' ? 'text' : 'password';
            showBtn.textContent = input.type === 'password' ? 'Показать' : 'Скрыть';
        } }, 'Показать');

    card.appendChild(field(
        s.has_token ? `Сохранённый токен: …${s.token_hint} (заменить)` : 'Токен из @BotFather',
        h('div', { class: 'row', style: { gap: '8px' } },
            h('div', { style: { flex: '1' } }, input), showBtn)));

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button',
        onclick: async () => {
            const v = input.value.trim();
            if (!v) return toast('Введите токен.', 'warn');
            await run(saveBtn, async () => {
                // Один шаг вместо трёх: сервер сам проверяет связь и включает
                // бота. Раньше здесь было «сохранить → проверить → включить»,
                // и пропуск любого шага давал молча неработающего бота.
                const res = await rpc('telegram_settings_save', { bot_token: v });
                state.s = res;
                input.value = '';
                if (res.check_error) toast('Токен сохранён, но Telegram его не принял: ' + res.check_error, 'error');
                else if (res.auto_enabled) toast('Готово! Бот @' + (res.bot_username || '') + ' включён и отвечает пациентам.', 'success');
                else toast('Токен сохранён.', 'success');
                paint();
                // TG_LINKS_IN_REPORT_V1 — здесь был loadLinks(): список чатов
                // переехал в «Отчёты → Telegram-бот» и грузится там.
            });
        } }, Icon('Check', { size: 13 }), ' Сохранить токен');

    // h() ставит checked/disabled только на ИСТИННОЕ значение, поэтому здесь
    // именно булево: `disabled: ''` тихо не сработало бы.
    const testBtn = h('button', { class: 'btn', type: 'button', disabled: !s.has_token,
        onclick: async () => {
            await run(testBtn, async () => {
                const res = await rpc('telegram_test_connection');
                state.s = res.settings;
                if (res.ok) toast('Связь есть: @' + (res.bot.username || 'бот'), 'success');
                else toast(res.error, 'error');
                paint();
            });
        } }, Icon('Refresh', { size: 13 }), ' Проверить связь');

    const clearBtn = h('button', { class: 'btn btn-danger', type: 'button',
        style: { display: s.has_token ? '' : 'none' },
        onclick: async () => {
            // Удаление выключает бота — говорим об этом до, а не после.
            if (!confirm('Удалить токен? Бот будет выключен, и пациенты перестанут получать документы.')) return;
            await run(clearBtn, async () => {
                state.s = await rpc('telegram_token_clear');
                toast('Токен удалён, бот выключен.', 'info');
                paint();
            });
        } }, 'Удалить токен');

    card.appendChild(h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } },
        saveBtn, testBtn, h('span', { class: 'grow' }), clearBtn));

    if (s.bot_username) {
        const link = 'https://t.me/' + s.bot_username;
        card.appendChild(h('div', { class: 'muted', style: { marginTop: '14px', fontSize: '13px' } },
            'Ссылка для пациентов: ',
            h('a', { href: link, target: '_blank', rel: 'noopener' }, link),
            ' · ',
            h('button', { class: 'btn btn-sm', type: 'button',
                onclick: () => { navigator.clipboard.writeText(link).then(() => toast('Ссылка скопирована.', 'success')); } },
                'Копировать')));
    }
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Bot', { size: 16 }), ' Токен бота')),
        card);
}

// ---------------------------------------------------------------------------
// Карточка режимов
// ---------------------------------------------------------------------------
function modeCard() {
    const s = state.s;
    const card = h('div', { style: { padding: '18px' } });

    // Главный выключатель сохраняется СРАЗУ по щелчку, а не по кнопке внизу.
    // Так было не всегда, и это стоило одного «почему бот не работает»: на
    // странице две кнопки сохранения, и галочку «Бот включён» легко отметить,
    // нажать «Сохранить токен» — и уйти, считая бота включённым. Выключатель
    // должен выключать, а не ждать подтверждения.
    const enabled = h('input', { type: 'checkbox', checked: !!s.enabled,
        onchange: async () => {
            enabled.disabled = true;
            try {
                state.s = await rpc('telegram_settings_save', { enabled: enabled.checked });
                toast(state.s.enabled ? 'Бот включён — пациенты могут им пользоваться.' : 'Бот выключен.', 'success');
                paint();
            } catch (e) {
                enabled.checked = !enabled.checked;   // не сохранилось — не врём галочкой
                toast(e.message || 'Не удалось сохранить.', 'error');
            } finally { enabled.disabled = false; }
        } });
    const push = h('input', { type: 'checkbox', checked: !!s.push_enabled });
    card.appendChild(checkField('Бот включён', enabled));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', margin: '-6px 0 12px 26px' } },
        'Сохраняется сразу. Пока выключено, бот не отвечает пациентам и ничего не рассылает.'));
    card.appendChild(checkField('Отправлять документ сразу, как он готов', push));
    card.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', margin: '-6px 0 14px 26px' } },
        'Без этого бот молчит и отдаёт документы только по запросу пациента. Счета не рассылаются автоматически в любом случае.'));

    const boxes = DOC_KINDS.map(([key, label, note]) => {
        const cb = h('input', { type: 'checkbox', checked: s.doc_kinds.includes(key) });
        return { key, cb, node: h('div', null,
            checkField(label, cb),
            h('div', { class: 'muted', style: { fontSize: '12px', margin: '-6px 0 10px 26px' } }, note)) };
    });
    card.appendChild(h('div', { style: { marginTop: '6px' } },
        h('div', { style: { fontWeight: '600', marginBottom: '8px' } }, 'Какие документы разрешено выдавать'),
        ...boxes.map((b) => b.node)));

    // TELEGRAM_WELCOME_TEXT_V1 — первое, что пациент читает в боте.
    //
    // Пусто — бот здоровается сам: называет клинику и перечисляет документы,
    // которые ему разрешили выдавать. Свой текст ЗАМЕНЯЕТ только эти строки;
    // список документов и просьба отправить номер остаются в любом случае —
    // без номера бот не узнает пациента, и своим приветствием владелец иначе
    // выключил бы весь сценарий, сам того не заметив. Об этом сказано прямо
    // под полем, а не в коде: администратор кода не читает.
    const welcome = h('textarea', {
        rows: '4', maxlength: '1000', style: { width: '100%', fontFamily: 'inherit', resize: 'vertical' },
        placeholder: 'Добро пожаловать в «Novo Medics»! Мы на связи с 8:00 до 20:00.',
    });
    welcome.value = s.welcome_text || '';
    card.appendChild(h('div', { style: { marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--ink-100)' } },
        h('div', { style: { fontWeight: '600', marginBottom: '8px' } }, 'Приветствие бота'),
        welcome,
        h('div', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0 0' } },
            'Первое сообщение на /start. Оставьте пустым — бот поздоровается сам, на узбекском и русском, '
            + 'и назовёт клинику. Список документов и просьба отправить номер телефона добавляются всегда: '
            + 'без номера бот не поймёт, кто к нему пришёл.'),
    ));

    // DAILY_REPORT_V1 — итог дня в группу.
    //
    // Отдельная группа, а не та, куда идут заявки с сайта: выручку смотрит
    // руководство, заявки разбирает регистратура, и это разные люди.
    const drOn = h('input', { type: 'checkbox', checked: !!s.daily_report_enabled });
    const drChat = h('input', {
        type: 'text', value: s.daily_report_chat_id || '', placeholder: '-1001234567890',
        style: { width: '100%' },
    });
    const drHour = h('input', {
        type: 'number', min: '0', max: '23', step: '1',
        value: String(s.daily_report_hour === undefined ? 20 : s.daily_report_hour),
        style: { width: '90px' },
    });
    card.appendChild(h('div', { style: { marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--ink-100)' } },
        h('div', { style: { fontWeight: '600', marginBottom: '8px' } }, 'Ежедневный отчёт в группу'),
        checkField('Присылать итог дня', drOn),
        h('div', { class: 'muted', style: { fontSize: '12px', margin: '-6px 0 10px 26px' } },
            'Деньги за день с разбивкой по способам оплаты, визиты и новые карты, выручка по отделениям и заявки колл-центра. '
            + 'Уходит один раз в день; перезапуск сервера отчёт не дублирует.'),
        field('ID группы', drChat),
        h('div', { class: 'muted', style: { fontSize: '12px', margin: '-8px 0 10px 0' } },
            'Только цифры; у групп впереди минус. Как узнать: добавьте бота в группу, напишите там любое сообщение '
            + 'и откройте https://api.telegram.org/bot<ТОКЕН>/getUpdates — id будет в поле chat.id. '
            + 'Бот должен состоять в группе, иначе Telegram откажет в отправке.'),
        field('Час отправки', drHour),
        h('div', { class: 'muted', style: { fontSize: '12px', margin: '-8px 0 0 0' } },
            'По времени клиники. 20 — вечером, когда день уже закончился и цифры окончательные.'),
    ));

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button',
        onclick: async () => {
            await run(saveBtn, async () => {
                // enabled сюда НЕ передаём: у него собственное мгновенное
                // сохранение выше, и дублировать его здесь значит поймать
                // гонку между двумя источниками правды.
                state.s = await rpc('telegram_settings_save', {
                    push_enabled: push.checked,
                    doc_kinds: boxes.filter((b) => b.cb.checked).map((b) => b.key),
                    daily_report_enabled: drOn.checked,
                    daily_report_chat_id: drChat.value,
                    daily_report_hour: drHour.value,
                    welcome_text: welcome.value,
                });
                toast('Сохранено.', 'success');
                paint();
            });
        } }, 'Сохранить остальное');
    card.appendChild(h('div', { style: { marginTop: '12px' } }, saveBtn));

    // TG_FOLD_V1 — заголовок стал кнопкой: щелчок по нему складывает карточку.
    // Разметка та же (.card-header уже flex со space-between), поэтому шеврон
    // встаёт справа сам и вид карточки не меняется.
    let collapsed = foldRead();
    const chevron = h('span', {
        style: { display: 'inline-flex', color: 'var(--ink-400)', transition: 'transform 150ms ease' },
    }, Icon('ChevronDown', { size: 16 }));
    const bodyWrap = h('div', null, card);
    const apply = () => {
        bodyWrap.style.display = collapsed ? 'none' : '';
        chevron.style.transform = collapsed ? 'rotate(-90deg)' : '';
        // Свёрнутая карточка не должна оставлять висящую линию под заголовком.
        head.style.borderBottom = collapsed ? '0' : '';
    };
    const head = h('button', {
        type: 'button', class: 'card-header',
        title: 'Свернуть или развернуть',
        'aria-expanded': collapsed ? 'false' : 'true',
        style: {
            width: '100%', border: '0', background: 'transparent', cursor: 'pointer',
            font: 'inherit', textAlign: 'left', color: 'inherit',
        },
        onclick: () => {
            collapsed = !collapsed;
            foldWrite(collapsed);
            head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            apply();
        },
    },
        h('h3', null, Icon('Doc', { size: 16 }), ' Что и как выдаёт бот'),
        chevron);
    apply();

    return h('div', { class: 'card', style: { marginBottom: '16px', overflow: 'hidden' } }, head, bodyWrap);
}

function helpCard() {
    const card = h('div', { style: { padding: '18px' } });
    const ol = h('ol', { style: { margin: '0 0 0 18px', lineHeight: '1.9' } },
        h('li', null, 'Откройте в Telegram чат с ', h('b', null, '@BotFather'), '.'),
        h('li', null, 'Отправьте команду ', h('code', null, '/newbot'), ' и придумайте имя бота — например, «Клиника · Мои документы».'),
        h('li', null, 'BotFather пришлёт строку вида ', h('code', null, '1234567890:AAE…'), ' — это и есть токен.'),
        h('li', null, 'Вставьте его в поле выше и нажмите «Проверить связь».'),
    );
    card.appendChild(ol);
    card.appendChild(h('div', { class: 'muted', style: { marginTop: '14px', fontSize: '13px' } },
        'Токен — это полный доступ к боту и переписке с пациентами. Не пересылайте его в чатах и не храните в текстовых файлах: ' +
        'на сервере он лежит зашифрованным и обратно в браузер не выдаётся. Если токен всё же куда-то попал — отзовите его ' +
        'в @BotFather командой /revoke и сохраните здесь новый.'));
    return h('div', { class: 'card' },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Help', { size: 16 }), ' Как получить токен')),
        card);
}

// Одна кнопка за раз: два параллельных сохранения настроек — это гонка,
// в которой побеждает случайное.
async function run(btn, fn) {
    if (state.busy) return;
    state.busy = true;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try { await fn(); }
    catch (e) { toast(e.message || 'Не удалось выполнить операцию.', 'error'); }
    finally {
        state.busy = false;
        try { btn.disabled = false; btn.textContent = label; } catch (_) { /* перерисовано */ }
    }
}
