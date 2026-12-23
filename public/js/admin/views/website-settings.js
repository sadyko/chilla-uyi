// WEBSITE_ADMIN_V1 — «Веб-сайт»: настройки публичного сайта клиники.
//
// Весь раздел — одна страница с рейкой вкладок. Эта задача закрывает «Основное»
// и «SEO»; остальные вкладки пока показывают «Скоро» и наполняются следующими
// слайсами: чтобы добавить вкладку, достаточно вписать функцию в TAB_RENDERERS —
// переключатель вкладок трогать не нужно.
//
// Доступ к данным — ТОЛЬКО через supabase.rpc(): таблицы website_* намеренно не
// зарегистрированы в schema-registry, поэтому supabase.from('website_settings')
// вернёт 403. Это не обход, а сама конструкция: настройки сайта редактирует
// человек с ключом 'website', а не любой, кто дотянулся до /api/db.
//
// Сохранение всегда отправляет ВЕСЬ объект settings (read-modify-write): RPC
// website_settings_save перезаписывает JSON целиком, поэтому вкладка, приславшая
// только свои поля, стёрла бы чужие.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast, field, checkField, Tag } from '../ui.js';
import { canEdit } from '../permissions.js';
import { tr } from '../i18n.js';   // toast()/textContent минуют tr() внутри h() — переводим сами
import { uploadFile } from '../storage.js';

const PERM = 'website';

// Языки сайта — тот же порядок и тот же набор, что проверяет websiteSettingsSave.
const LANGS = [
    ['uz', 'Узбекский'],
    ['ru', 'Русский'],
    ['en', 'Английский'],
];

const TABS = [
    ['general',      'Основное'],
    ['home',         'Главная страница'],
    ['doctors',      'Врачи'],
    ['services',     'Услуги'],
    ['departments',  'Отделения'],
    ['testimonials', 'Отзывы'],
    ['faq',          'Вопросы и ответы'],
    ['posts',        'Новости'],
    ['seo',          'SEO'],
];

const state = {
    settings:   {},
    site_port:  null,
    updated_at: null,
    tab:        'general',
    saving:     false,
};

const refs = { root: null, body: null };

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || tr('Не удалось выполнить запрос.'));
    return data;
}

const readOnly = () => !canEdit(PERM);

// Ветка settings, создаваемая по требованию: администратор открыл вкладку —
// значит объект должен существовать, даже если в базе его ещё нет.
function branch(key) {
    const s = state.settings;
    if (!s[key] || typeof s[key] !== 'object' || Array.isArray(s[key])) s[key] = {};
    return s[key];
}
// То же самое, но для массивов верхнего уровня (stats/why_us): редактор
// списков не может работать поверх {}, ему нужен именно Array.
function branchArray(key) {
    const s = state.settings;
    if (!Array.isArray(s[key])) s[key] = [];
    return s[key];
}
// Ветка внутри уже полученной ветки (hero.ru, legal.privacy и т.п.) — тот же
// приём, что и branch(), но без обращения к state.settings напрямую.
function subBranch(parent, key) {
    if (!parent[key] || typeof parent[key] !== 'object' || Array.isArray(parent[key])) parent[key] = {};
    return parent[key];
}
const str = (v) => (v == null ? '' : String(v));

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------
export async function renderWebsiteSettings(container, ctx = {}) {
    clear(container);
    state.settings = {};
    state.saving = false;

    refs.root = h('div', { class: 'fade-in' });
    container.appendChild(refs.root);

    refs.root.appendChild(PageHead({
        title: 'Веб-сайт',
        subtitle: 'Публичный сайт клиники: контакты, языки и поисковая выдача. Сохранённые изменения посетитель видит сразу.',
        // WEBSITE_ADMIN_V1 (W3 Task 4) — «Отчёт по сайту» не получил своего пункта
        // меню (см. permissions.js): единственный вход — эта кнопка и та же в
        // website-requests.js, обе на тот же ключ доступа 'website'.
        right: h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => ctx.onNavigate && ctx.onNavigate('website-report') },
            Icon('Chart', { size: 14 }), ' ', 'Отчёт сайта'),
    }));

    refs.body = h('div');
    refs.root.appendChild(refs.body);
    refs.body.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));

    let data;
    try {
        data = await rpc('website_settings_get');
    } catch (e) {
        clear(refs.body);
        refs.body.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
            'Не удалось загрузить настройки сайта.', ' ' + (e.message || e)));
        return;
    }

    const loaded = data && data.settings;
    state.settings   = (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) ? loaded : {};
    state.site_port  = Number(data && data.site_port) || 0;
    state.updated_at = (data && data.updated_at) || null;

    paint();
}

function paint() {
    clear(refs.body);
    refs.body.appendChild(tabRail());
    const tabBody = h('div', { style: { paddingTop: '16px' } });
    refs.body.appendChild(tabBody);
    renderTab(tabBody, state);
}

function tabRail() {
    return h('div', { class: 'tabs', style: { marginTop: '-4px', flexWrap: 'wrap' } },
        ...TABS.map(([id, label]) => h('button', {
            class: 'tab' + (state.tab === id ? ' on' : ''),
            type: 'button',
            onclick: () => { if (state.tab !== id) { state.tab = id; paint(); } },
        }, label)));
}

// Реестр вкладок. Следующие слайсы добавляют сюда свою функцию — сам
// переключатель и рейка их не знают.
const TAB_RENDERERS = {
    general:      renderGeneralTab,
    home:         renderHomeTab,
    doctors:      (bodyEl) => renderContentTab('doctors', bodyEl),
    services:     (bodyEl) => renderContentTab('services', bodyEl),
    departments:  (bodyEl) => renderContentTab('departments', bodyEl),
    testimonials: (bodyEl) => renderContentTab('testimonials', bodyEl),
    faq:          (bodyEl) => renderContentTab('faq', bodyEl),
    posts:        (bodyEl) => renderContentTab('posts', bodyEl),
    seo:          renderSeoTab,
};

function renderTab(bodyEl, st) {
    const fn = TAB_RENDERERS[st.tab] || renderPlaceholderTab;
    fn(bodyEl, st);
}

function renderPlaceholderTab(bodyEl) {
    bodyEl.appendChild(h('div', { class: 'empty', style: { padding: '48px 24px', textAlign: 'center' } },
        h('div', { style: { fontWeight: '600', color: 'var(--ink-900)', marginBottom: '4px' } }, 'Скоро'),
        h('div', { class: 'muted' }, 'Этот раздел скоро будет доступен.')));
}

// ---------------------------------------------------------------------------
// Общие мелочи оформления
// ---------------------------------------------------------------------------
function card(title, iconName, ...children) {
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon(iconName, { size: 16 }), ' ', title)),
        h('div', { style: { padding: '4px 16px 16px', display: 'flex', flexDirection: 'column' } }, ...children));
}

function hint(text) {
    return h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '-6px', marginBottom: '12px' } }, text);
}

// Заголовок группы карточек внутри вкладки — вкладка «Главная страница»
// показывает несколько групп карточек «одна на язык» подряд (hero, о клинике,
// правовые документы), и без подписи группы читатель не поймёт, где кончился
// hero и начался «о клинике»: обе группы иначе выглядели бы как три одинаковые
// карточки «Узбекский/Русский/Английский» без разделения.
function subheading(text) {
    return h('div', { style: { fontWeight: '700', fontSize: '13.5px', margin: '18px 2px 6px' } }, text);
}

// Текстовое поле, привязанное к ветке settings: пишет прямо в объект, который
// уедет на сервер целиком.
function textInput(obj, key, opts = {}) {
    const el = h('input', {
        type: 'text',
        value: str(obj[key]),
        placeholder: opts.placeholder || null,
        disabled: readOnly() ? true : null,
        oninput: (e) => { obj[key] = e.target.value; },
    });
    return el;
}

function textArea(obj, key, rows = 4) {
    const el = h('textarea', {
        rows: String(rows),
        disabled: readOnly() ? true : null,
        oninput: (e) => { obj[key] = e.target.value; },
    });
    el.value = str(obj[key]);   // через .value, а не текстовым узлом: содержимое пользователя не переводится
    return el;
}

// Кнопка сохранения вкладки. В режиме «только чтение» её нет вовсе — вместо
// неё строка-объяснение, почему поля серые.
function saveRow(validate) {
    if (readOnly()) {
        return h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '4px 2px 0' } },
            'Доступ только для чтения: менять настройки сайта нельзя.');
    }
    const btn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' ', 'Сохранить');
    btn.addEventListener('click', async () => {
        if (state.saving) return;
        if (validate) {
            const err = validate();
            if (err) { toast(tr(err), 'fail'); return; }
        }
        state.saving = true;
        btn.disabled = true;
        const label = btn.textContent;
        btn.textContent = tr('Сохранение…');
        try {
            // WEBSITE_SETTINGS_LOST_UPDATE_V1 — присылаем updated_at, который эта
            // вкладка прочитала. Сервер откажет, если после чтения кто-то успел
            // сохранить: лучше попросить обновить страницу, чем молча стереть
            // чужую работу целым объектом настроек.
            await rpc('website_settings_save', { settings: state.settings, prev_updated_at: state.updated_at });
            const fresh = await rpc('website_settings_get');
            const loaded = fresh && fresh.settings;
            state.settings   = (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) ? loaded : {};
            state.updated_at = (fresh && fresh.updated_at) || state.updated_at;
            toast(tr('Сохранено'));
            state.saving = false;
            paint();
            return;
        } catch (e) {
            toast(tr('Не удалось сохранить.') + ' ' + (e.message || e), 'fail');
        }
        state.saving = false;
        btn.disabled = false;
        btn.textContent = label;
    });
    const row = h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', padding: '4px 2px 0' } }, btn);
    if (state.updated_at) {
        row.appendChild(h('span', { class: 'muted', style: { fontSize: '11.5px' } },
            'Последнее изменение', ': ' + String(state.updated_at).replace('T', ' ').replace('Z', '')));
    }
    return row;
}

// ---------------------------------------------------------------------------
// Вкладка «Основное»
// ---------------------------------------------------------------------------
function renderGeneralTab(bodyEl) {
    const s = state.settings;
    const contact = branch('contact');
    const social  = branch('social');
    const notify  = branch('notify');

    // --- сайт и языки ---
    const defLang = str(s.default_lang) || 'uz';
    const siteUrl = `http://${location.hostname}:${state.site_port || 8001}/${defLang}/`;

    const langSel = h('select', {
        disabled: readOnly() ? true : null,
        onchange: (e) => { s.default_lang = e.target.value; },
    }, ...LANGS.map(([code, label]) => h('option', { value: code, selected: defLang === code }, label)));

    const enabled = Array.isArray(s.langs) && s.langs.length ? s.langs.slice() : LANGS.map(([c]) => c);
    s.langs = enabled;
    const langChecks = LANGS.map(([code, label]) => {
        const box = h('input', {
            type: 'checkbox',
            checked: enabled.includes(code),
            disabled: readOnly() ? true : null,
            onchange: (e) => {
                const set = new Set(s.langs || []);
                if (e.target.checked) set.add(code); else set.delete(code);
                s.langs = LANGS.map(([c]) => c).filter((c) => set.has(c));
            },
        });
        return checkField(label, box);
    });

    bodyEl.appendChild(card('Публичный сайт', 'Globe',
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', padding: '10px 0 4px' } },
            h('span', { class: 'muted', style: { fontSize: '12.5px' } },
                'Сайт работает на этом компьютере, порт', ' ' + (state.site_port || 8001) + '.'),
            h('a', { class: 'btn btn-outline btn-sm', href: siteUrl, target: '_blank', rel: 'noopener noreferrer' },
                Icon('Globe', { size: 13 }), ' ', 'Открыть сайт')),
    ));

    bodyEl.appendChild(card('Языки', 'Doc',
        field('Язык по умолчанию', langSel),
        hint('С этого языка начинает посетитель, который пришёл без указания языка.'),
        h('div', { style: { fontWeight: '600', fontSize: '12.5px', marginBottom: '6px' } }, 'Доступные языки'),
        ...langChecks,
    ));

    bodyEl.appendChild(card('Контакты', 'Phone',
        field('Телефон', textInput(contact, 'phone', { placeholder: '+998 71 200 00 00' })),
        field('Email', textInput(contact, 'email', { placeholder: 'info@clinic.uz' })),
        field('Адрес', textInput(contact, 'address')),
        field('Ссылка на карту', textInput(contact, 'map_url', { placeholder: 'https://maps.google.com/…' })),
        field('Карта на странице (HTML-код виджета)', textArea(contact, 'map_embed', 4)),
        // CONTACT_HOME_V1 — кнопка «Вызвать такси» под картой. Ссылка, а не
        // координаты: у Яндекс Go, Uber и Bolt форматы разные, и хранить
        // готовую ссылку honest — клиника вставляет ту, которой пользуется.
        // Пусто — кнопки нет: кнопка, ведущая в никуда, хуже её отсутствия.
        field('Ссылка «Вызвать такси» (Яндекс Go и т. п.)', textInput(contact, 'taxi_url', { placeholder: 'https://3.redirect.appmetrica.yandex.com/route?…' })),
        hint('Код вставляется на сайт как есть. Политика безопасности сайта автоматически разрешает карты с google.com, maps.google.com и yandex.ru; виджет с другого источника может быть отклонён — тогда оставьте только ссылку на карту.'),
    ));

    bodyEl.appendChild(card('Социальные сети', 'Msg',
        field('Instagram', textInput(social, 'instagram', { placeholder: 'https://instagram.com/…' })),
        field('Telegram',  textInput(social, 'telegram',  { placeholder: 'https://t.me/…' })),
        field('Facebook',  textInput(social, 'facebook',  { placeholder: 'https://facebook.com/…' })),
        field('YouTube',   textInput(social, 'youtube',   { placeholder: 'https://youtube.com/…' })),
        hint('Только полные адреса, начинающиеся с https://. Пустое поле — значок в подвале сайта не показывается.'),
    ));

    bodyEl.appendChild(card('Уведомления', 'Msg',
        field('Chat ID в Telegram', textInput(notify, 'telegram_chat_id', { placeholder: '-1001234567890' })),
        hint('Куда бот присылает новые заявки с сайта. Свой ID можно узнать у @userinfobot; для группы ID начинается с минуса.'),
    ));

    bodyEl.appendChild(saveRow(validateGeneral));
}

function validateGeneral() {
    const s = state.settings;
    const langs = Array.isArray(s.langs) ? s.langs : [];
    if (!langs.length) return 'Оставьте включённым хотя бы один язык сайта.';
    if (s.default_lang && !langs.includes(s.default_lang)) {
        return 'Язык по умолчанию должен быть среди доступных языков.';
    }
    const social = branch('social');
    for (const key of ['instagram', 'telegram', 'facebook', 'youtube']) {
        const v = str(social[key]).trim();
        if (v && !/^https:\/\//i.test(v)) return 'Ссылки на соцсети должны начинаться с https://';
    }
    return null;
}

// ---------------------------------------------------------------------------
// Вкладка «SEO»
// ---------------------------------------------------------------------------
// Форма хранения повторяет то, что читает сам сайт (server/site/seo.js и
// render/*.js): seo.base_url — строка, seo.title / seo.description — объекты
// {uz,ru,en}. Раскладка «поле → язык», а не «язык → поле», потому что
// pickText() на сайте ищет значение именно так.
function renderSeoTab(bodyEl) {
    const seo = branch('seo');
    if (!seo.title || typeof seo.title !== 'object' || Array.isArray(seo.title)) {
        seo.title = typeof seo.title === 'string' ? { uz: seo.title, ru: seo.title, en: seo.title } : {};
    }
    if (!seo.description || typeof seo.description !== 'object' || Array.isArray(seo.description)) {
        seo.description = typeof seo.description === 'string'
            ? { uz: seo.description, ru: seo.description, en: seo.description } : {};
    }

    bodyEl.appendChild(card('Поисковая оптимизация', 'Chart',
        field('Базовый адрес сайта', textInput(seo, 'base_url', { placeholder: 'https://clinic.uz' })),
        hint('Пока адрес не задан, sitemap.xml и канонические ссылки не формируются: без домена абсолютный адрес страницы построить не из чего.'),
    ));

    for (const [code, label] of LANGS) {
        bodyEl.appendChild(card(label, 'Doc',
            field('Заголовок в поиске (title)', textInput(seo.title, code)),
            field('Описание в поиске (description)', textArea(seo.description, code, 3)),
        ));
    }

    // W4 (правило W4-R3) — код аналитики (Google Analytics/Яндекс.Метрика и
    // т.п.) вставляется на публичный сайт КАК ЕСТЬ, без экранирования (см.
    // server/site/render/layout.js page(): раз-экранирование, исключение №3,
    // тот же уровень доверия, что и «Карта на странице» в «Основном»)
    // — поэтому та же предупреждающая строка, что и у map_embed там.
    const analytics = branch('analytics');
    bodyEl.appendChild(card('Аналитика', 'Chart',
        field('Код аналитики (HTML)', textArea(analytics, 'inject_snippet', 6)),
        hint('Вставляется на сайт как есть — только из доверенного источника. Политика безопасности сайта автоматически разрешает Google Tag Manager и Яндекс.Метрику; скрипты с других доменов будут заблокированы.'),
    ));

    bodyEl.appendChild(saveRow(validateSeo));
}

function validateSeo() {
    const seo = branch('seo');
    const base = str(seo.base_url).trim();
    if (base && !/^https?:\/\//i.test(base)) {
        return 'Базовый адрес должен начинаться с http:// или https://';
    }
    return null;
}

// ---------------------------------------------------------------------------
// Вкладка «Главная страница» — ещё один read-modify-write, как «Основное»/
// «SEO»: hero/stats/why_us/about/legal — top-level ветки того же settings.
// Формы повторяют ТОЧНО то, что читает сайт (проверено по server/site/):
//   hero  — server/site/render/home.js heroSection: pickContent(hero) —
//           per-lang {title, subtitle, cta}, «язык → поля».
//   stats — home.js statsSection: pickText(s.value)/pickText(s.label) — value
//           терпит и строку, и {uz,ru,en}; здесь — простая строка (число на
//           главной обычно одно для всех языков, например «15+»).
//   why_us — БОЛЬШЕ НЕ ЧИТАЕТСЯ САЙТОМ (WHY_US_REMOVED_V1): блок снят с
//           главной и со страницы «О клинике», редактор убран отсюда. Ветка
//           остаётся в settings с сохранённым текстом на трёх языках — на
//           случай, если блок решат вернуть.
//   about  — static-pages.js renderAbout: pickContent(settings.about) —
//           per-lang {title, body}, «язык → поля», как hero.
//   legal  — static-pages.js renderLegal: settings.legal = {privacy, terms},
//           КАЖДОЕ — per-lang ПРОСТАЯ СТРОКА (не объект {title,body} по
//           аналогии с about!), «поле → язык», как seo.title/description.
function renderHomeTab(bodyEl) {
    // Каждая группа — карточка на язык, тот же приём, что и в «SEO»
    // (renderSeoTab): заголовок карточки — просто название языка, а не
    // склеенная строка вида «Заголовок — Русский» (это была бы отдельная
    // строка на перевод под каждый язык, а не переиспользование уже
    // переведённого). subheading() перед группой — иначе несколько групп
    // карточек «Узбекский/Русский/Английский» подряд неотличимы друг от друга.
    bodyEl.appendChild(subheading('Заголовок сайта (hero)'));
    const hero = branch('hero');
    for (const [code, label] of LANGS) {
        const heroLang = subBranch(hero, code);
        bodyEl.appendChild(card(label, 'Sparkles',
            field('Заголовок', textInput(heroLang, 'title')),
            field('Подзаголовок', textArea(heroLang, 'subtitle', 2)),
            field('Текст кнопки записи', textInput(heroLang, 'cta', { placeholder: 'Записаться' })),
        ));
    }

    // HERO_ELEGANT_V1 — остальные части героя лежат В ТОЙ ЖЕ ветке hero, но
    // рядом с языковыми, а не внутри них: цена и фото языка не имеют вовсе, а
    // кикер и подписи кнопок хранят свои {uz,ru,en} (см. server/site/render/
    // home.js heroSection). Каждая часть на сайте появляется, только когда
    // заполнена, — пустые поля здесь это норма, а не недоделка.
    bodyEl.appendChild(heroKickerCard(hero));
    bodyEl.appendChild(heroPriceCard(hero));
    bodyEl.appendChild(heroCtaCard(hero, 'cta2', 'Вторая кнопка (с обводкой)'));
    bodyEl.appendChild(heroCtaCard(hero, 'cta3', 'Третья кнопка (мягкая)'));
    bodyEl.appendChild(heroPhotosCard(hero));

    bodyEl.appendChild(statsCard());
    // WHY_US_REMOVED_V1 — редактор «Почему нас выбирают» убран вместе с блоком.
    // Владелец снял блок с сайта (render убран из home.js и static-pages.js), а
    // редактор остался бы живым и бессмысленным: заполняешь четыре пункта,
    // сохраняешь, на сайте ничего не появляется. Такой мёртвый экран дороже
    // отсутствующего — на нём теряют полдня, прежде чем заподозрят неладное.
    //
    // САМИ ДАННЫЕ (settings.why_us) НЕ ТРОГАЕМ: тексты четырёх карточек на трёх
    // языках остаются в базе. Вернуть блок — это правка кода, а не набор
    // контента заново.

    bodyEl.appendChild(subheading('О клинике'));
    const about = branch('about');
    for (const [code, label] of LANGS) {
        const aboutLang = subBranch(about, code);
        bodyEl.appendChild(card(label, 'Doc',
            field('Заголовок', textInput(aboutLang, 'title')),
            field('Текст', textArea(aboutLang, 'body', 4)),
        ));
    }
    bodyEl.appendChild(hint('Пустая карточка «О клинике» не остаётся пустой на сайте: страница переиспользует hero, статистику и «Почему нас выбирают».'));

    bodyEl.appendChild(subheading('Правовые документы'));
    const legal = branch('legal');
    const privacy = subBranch(legal, 'privacy');
    const terms = subBranch(legal, 'terms');
    for (const [code, label] of LANGS) {
        bodyEl.appendChild(card(label, 'Doc',
            field('Политика конфиденциальности', textArea(privacy, code, 6)),
            field('Условия использования', textArea(terms, code, 6)),
        ));
    }
    bodyEl.appendChild(hint('Пока текст не заполнен, посетитель видит заглушку страницы, помеченную noindex.'));

    bodyEl.appendChild(saveRow());
}

// HERO_ELEGANT_V1 — надзаголовок над самим заголовком: короткая строка
// капителью. Форма — hero.kicker = {uz,ru,en}, «поле → язык», как seo.title.
function heroKickerCard(hero) {
    const kicker = subBranch(hero, 'kicker');
    return card('Строка над заголовком', 'Sparkles',
        h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } },
            ...LANGS.map(([code, label]) => h('div', { style: { flex: '1', minWidth: '150px' } },
                field(label, textInput(kicker, code))))),
        hint('Короткая строка над заголовком — например, направление клиники. Пустое поле: на сайте строки нет вовсе.'),
    );
}

// HERO_ELEGANT_V1 — ценовой «якорь»: hero.price = {from, amount}. Языка у
// цены нет: число одно на все языки, а слово «от» и валюту сайт подставляет
// сам из своего словаря (price.from / price.currency).
function heroPriceCard(hero) {
    const price = subBranch(hero, 'price');
    const amount = h('input', {
        type: 'number', min: '0', step: '1',
        value: (price.amount == null || price.amount === '') ? '' : String(price.amount),
        disabled: readOnly() ? true : null,
        oninput: (e) => {
            const v = e.target.value.trim();
            // Пустое поле хранится пустым, а не нулём: сайт одинаково молчит и
            // на пустом, и на нуле, но «0» в настройках выглядел бы как цена.
            price.amount = v === '' ? '' : Number(v);
        },
    });
    const fromCb = h('input', {
        type: 'checkbox', checked: !!price.from, disabled: readOnly() ? true : null,
        onchange: (e) => { price.from = e.target.checked; },
    });
    return card('Цена в заголовке', 'Chart',
        field('Сумма', amount),
        checkField('Показывать слово «от»', fromCb),
        hint('Разряды и название валюты сайт расставит сам, на языке страницы. Пустая сумма: строки с ценой на сайте нет вовсе.'),
    );
}

// HERO_ELEGANT_V1 — дополнительные кнопки героя: hero.cta2 / hero.cta3 =
// {label:{uz,ru,en}, href}. Первая кнопка («Записаться») остаётся языковой
// внутри hero.<язык>.cta и ведёт на форму записи — её адрес не настраивается.
function heroCtaCard(hero, key, title) {
    const cta = subBranch(hero, key);
    const label = subBranch(cta, 'label');
    return card(title, 'Target',
        h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } },
            ...LANGS.map(([code, lbl]) => h('div', { style: { flex: '1', minWidth: '150px' } },
                field(lbl, textInput(label, code))))),
        field('Ссылка', textInput(cta, 'href', { placeholder: '/ru/services' })),
        hint('Кнопка появляется на сайте, только когда заполнены и подпись, и ссылка. Годятся адрес внутри сайта («/ru/services»), полный адрес с https://, tel: и mailto:.'),
    );
}

// HERO_ELEGANT_V1 — два фото коллажа: hero.img1 (переднее, в форме арки) и
// hero.img2 (второе, ниже и правее). Загрузка — тот же путь, что и у фото
// врачей/обложек новостей: uploadFile в bucket 'website', папка 'hero/'.
function heroPhotoField(hero, key, label) {
    const preview = h('img', {
        style: { maxWidth: '150px', maxHeight: '180px', borderRadius: '8px', objectFit: 'cover', marginTop: '8px' },
    });
    const clearBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, 'Убрать');
    const sync = () => {
        const path = str(hero[key]);
        preview.style.display = path ? '' : 'none';
        clearBtn.style.display = (path && !readOnly()) ? '' : 'none';
        if (path) preview.src = supabase.storage.from('website').getPublicUrl(path).data.publicUrl;
    };
    clearBtn.addEventListener('click', () => { hero[key] = ''; sync(); });

    const fileInp = h('input', {
        type: 'file', accept: 'image/*', disabled: readOnly() ? true : null,
        onchange: async (e) => {
            const f = e.target.files && e.target.files[0];
            if (!f) return;
            try {
                const { path } = await uploadFile('website', f, 'hero/');
                hero[key] = path;
                sync();
                toast(tr('Изображение загружено'));
            } catch (err) {
                toast(tr('Не удалось загрузить изображение.') + ' ' + (err.message || err), 'fail');
            }
        },
    });
    sync();
    return h('div', { style: { flex: '1', minWidth: '200px' } }, field(label, fileInp), preview, clearBtn);
}

// HERO_SLIDESHOW_V1 — список фотографий заголовка произвольной длины.
//
// Прежние два поля (img1/img2) заводились под КОЛЛАЖ: второе фото рисовалось
// меньшим и смещённым. Для смены кадров нужен список, а не пара, поэтому
// список добавлен рядом, а пара оставлена: у клиники уже загружено фото
// первым способом, и подменять его молча нельзя.
//
// Правило простое и написано прямо в подсказке: есть список — работает он,
// пусто — работает пара.
function heroPhotosCard(hero) {
    if (!Array.isArray(hero.photos)) hero.photos = [];
    const list = hero.photos;
    const listBody = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px' } });

    function paint() {
        clear(listBody);
        if (!list.length) {
            listBody.appendChild(h('div', { class: 'empty', style: { padding: '12px' } },
                'Фотографий нет — заголовок покажет то, что загружено ниже.'));
        }
        list.forEach((path, idx) => {
            const img = h('img', {
                src: supabase.storage.from('website').getPublicUrl(path).data.publicUrl,
                style: { width: '120px', height: '150px', objectFit: 'cover', borderRadius: '8px', display: 'block' },
            });
            const left = h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Левее',
                disabled: idx === 0 ? true : null,
                onclick: () => { [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]]; paint(); } }, '←');
            const right = h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Правее',
                disabled: idx === list.length - 1 ? true : null,
                onclick: () => { [list[idx + 1], list[idx]] = [list[idx], list[idx + 1]]; paint(); } }, '→');
            const del = h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Убрать' },
                Icon('Trash', { size: 13 }));
            del.addEventListener('click', () => { list.splice(idx, 1); paint(); });
            listBody.appendChild(h('div', { class: 'card', style: { padding: '8px' } }, img,
                readOnly() ? null : h('div', { class: 'row', style: { gap: '4px', marginTop: '6px' } }, left, right, del)));
        });
    }
    paint();

    const addInp = h('input', {
        type: 'file', accept: 'image/*', multiple: true, disabled: readOnly() ? true : null,
        onchange: async (e) => {
            const files = [].slice.call(e.target.files || []);
            for (const f of files) {
                try {
                    const { path } = await uploadFile('website', f, 'hero/');
                    list.push(path);
                } catch (err) {
                    toast(tr('Не удалось загрузить изображение.') + ' ' + (err.message || err), 'fail');
                }
            }
            e.target.value = '';
            paint();
            if (files.length) toast(tr('Изображение загружено'));
        },
    });

    return card('Фотографии в заголовке', 'Image',
        listBody,
        readOnly() ? null : field('Добавить фотографии', addInp),
        hint('Две и больше — заголовок меняет их каждые 5 секунд; одна — стоит неподвижно. Порядок задаётся стрелками, первая показывается первой. Пока список пуст, работают два поля ниже (коллаж). Не забудьте сохранить кнопкой внизу вкладки.'),
        h('div', { class: 'row', style: { gap: '16px', flexWrap: 'wrap', alignItems: 'flex-start', marginTop: '10px' } },
            heroPhotoField(hero, 'img1', 'Переднее фото (если список пуст)'),
            heroPhotoField(hero, 'img2', 'Второе фото (коллаж)')),
    );
}

// Список статистики на главной: [{value, label:{uz,ru,en}}]. Добавление и
// удаление — только в state.settings.stats, до сохранения ничего не уходит
// на сервер (та же кнопка «Сохранить» внизу вкладки, что и у остального).
function statsCard() {
    const stats = branchArray('stats');
    const listBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });

    function paint() {
        clear(listBody);
        if (!stats.length) {
            listBody.appendChild(h('div', { class: 'empty', style: { padding: '14px' } }, 'Пока ничего не добавлено.'));
        }
        stats.forEach((st, idx) => {
            subBranch(st, 'label');
            const up = h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', title: 'Выше',
                disabled: idx === 0 ? true : null,
                onclick: () => { [stats[idx - 1], stats[idx]] = [stats[idx], stats[idx - 1]]; paint(); },
            }, '↑');
            const down = h('button', {
                class: 'btn btn-outline btn-sm', type: 'button', title: 'Ниже',
                disabled: idx === stats.length - 1 ? true : null,
                onclick: () => { [stats[idx + 1], stats[idx]] = [stats[idx], stats[idx + 1]]; paint(); },
            }, '↓');
            const del = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, Icon('Trash', { size: 13 }));
            del.addEventListener('click', () => { stats.splice(idx, 1); paint(); });

            listBody.appendChild(h('div', { class: 'card', style: { padding: '10px', display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' } },
                h('div', { style: { flex: '0 0 100px' } }, field('Значение', textInput(st, 'value', { placeholder: '15+' }))),
                ...LANGS.map(([code, label]) => h('div', { style: { flex: '1', minWidth: '120px' } }, field(label, textInput(st.label, code)))),
                readOnly() ? null : h('div', { class: 'row', style: { gap: '4px' } }, up, down, del),
            ));
        });
    }
    paint();

    const addBtn = readOnly() ? null : h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, Icon('Plus', { size: 13 }), ' ', 'Добавить');
    if (addBtn) addBtn.addEventListener('click', () => { stats.push({ value: '', label: { uz: '', ru: '', en: '' } }); paint(); });

    return card('Статистика (цифры на главной)', 'Chart',
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginBottom: '10px' } }, addBtn),
        listBody);
}

// ---------------------------------------------------------------------------
// Вкладки «Врачи» / «Услуги» / «Отделения» — один генератор на три вида.
//
// Каждая — «оверлей» поверх сущности ЕРП (website-content.js на сервере):
// администратор публикует карточку по мотивам врача/услуги/отделения, сама
// запись ЕРП при этом не трогается. Список показывает ВСЕХ кандидатов из
// pickList (website_pick_lists — системная истина), а не только тех, у кого
// уже есть оверлей: отдельного «Добавить»/picker'а тут больше нет — включить
// видимость значит переключить тумблер у нужной строки (см. paintPickListTab/
// pickListRow ниже). fk — колонка внешнего ключа (то же имя, что и в
// pick_lists), fields — поля content по языкам, scalarFields — остальные
// колонки формы, photoField — колонка с путём к файлу (bucket 'website' в
// /api/storage).
// ---------------------------------------------------------------------------
const CONTENT_KINDS = {
    doctors: {
        tabLabel: 'Врачи',
        pickList: 'doctors',
        fk: 'user_id',
        pickLabel: (p) => p.full_name || '',
        pickHint: (p) => p.specialty || '',
        fields: [
            ['name',      'Имя',              'text'],
            ['specialty', 'Специальность',    'text'],
            ['bio',       'Биография',        'textarea'],
            ['education', 'Образование',      'textarea'],
            ['focus',     'Направление работы', 'textarea'],
        ],
        photoField: 'photo_path',
        imageLabel: 'Фото',
        scalarFields: [
            { key: 'experience_years', label: 'Стаж (лет)', type: 'number' },
            { key: 'langs_spoken',     label: 'Языки общения', type: 'text', placeholder: 'ru, uz, en' },
        ],
    },
    services: {
        tabLabel: 'Услуги',
        pickList: 'services',
        fk: 'service_id',
        pickLabel: (p) => p.name || '',
        pickHint: (p) => (p.price != null ? String(p.price) : ''),
        fields: [
            ['name',        'Название',            'text'],
            ['short_desc',  'Краткое описание',    'textarea'],
            ['body',        'Полное описание',     'textarea'],
            ['preparation', 'Подготовка к услуге', 'textarea'],
        ],
        photoField: 'image_path',
        imageLabel: 'Изображение',
        scalarFields: [
            { key: 'featured', label: 'Рекомендуемая услуга', type: 'checkbox' },
        ],
    },
    departments: {
        tabLabel: 'Отделения',
        pickList: 'departments',
        fk: 'department_id',
        pickLabel: (p) => p.name || '',
        pickHint: () => '',
        fields: [
            ['name',        'Название', 'text'],
            ['description', 'Описание', 'textarea'],
        ],
        photoField: 'image_path',
        imageLabel: 'Изображение',
        scalarFields: [],
    },
    // Отзывы/FAQ — вид без picker'а и без fk на ЕРП (KIND_CONFIG.testimonials/
    // faq на сервере: fkCol не задан — строки создаются напрямую). «Добавить»
    // у такого вида открывает редактор сразу с пустым черновиком (см.
    // paintContentTab): выбирать нечего, ЕРП-сущности тут ни при чём.
    // primaryField — какое поле content считается «главным» для чипов «нет
    // uz/ru» (по умолчанию — 'name', которого здесь нет). rowLabel — как
    // подписать строку списка вместо contentName()/pickLabel().
    testimonials: {
        tabLabel: 'Отзывы',
        fields: [
            ['text', 'Текст отзыва', 'textarea'],
        ],
        scalarFields: [
            { key: 'author_name', label: 'Имя автора', type: 'text' },
            {
                key: 'rating', label: 'Оценка', type: 'select', default: '5',
                options: [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']],
            },
        ],
        primaryField: 'text',
        rowLabel: (row) => row.author_name || row.content?.ru?.text || row.content?.uz?.text || row.content?.en?.text || '',
    },
    faq: {
        tabLabel: 'Вопросы и ответы',
        fields: [
            ['q', 'Вопрос', 'text'],
            ['a', 'Ответ', 'textarea'],
        ],
        scalarFields: [],
        primaryField: 'q',
        rowLabel: (row) => row.content?.ru?.q || row.content?.uz?.q || row.content?.en?.q || '',
    },
    // Новости (W4) — тоже pickerless, но, в отличие от отзывов/FAQ, СО своим
    // слагом (сервер считает его сам из заголовка — см. website-content.js
    // KIND_CONFIG.posts.hasSlug) и с обложкой (photoField). noReorder — ручной
    // сортировки нет вовсе: лента идёт по дате публикации (см. websiteContentList/
    // Reorder на сервере), поэтому стрелки ↑/↓ в списке этого вида не рисуются.
    posts: {
        tabLabel: 'Новости',
        hasSlug: true,
        fields: [
            ['title',   'Заголовок',         'text'],
            ['excerpt', 'Краткое описание',  'textarea'],
            ['body',    'Полное описание',   'textarea'],
        ],
        photoField: 'cover_path',
        imageLabel: 'Обложка',
        scalarFields: [],
        primaryField: 'title',
        noReorder: true,
        rowLabel: (row) => row.content?.ru?.title || row.content?.uz?.title || row.content?.en?.title || '',
        metaLine: (row) => row.published_at ? String(row.published_at).slice(0, 10).split('-').reverse().join('.') : '—',
    },
};

function contentName(content) {
    return (content.ru && content.ru.name) || (content.uz && content.uz.name) || (content.en && content.en.name) || '';
}

// WEBSITE_CONTENT_PICKLIST_V1 — вкладки «Врачи»/«Услуги»/«Отделения» показывают ВЕСЬ список сущностей
// ЕРП, а не только те, что уже опубликованы на сайте: список кандидатов
// (website_pick_lists) — системная истина, оверлей — то, что администратор
// поверх неё донаполнил. Отдельная строка-подсказка над списком объясняет,
// откуда взялись все эти строки и что делать с переключателем.
const PICKLIST_HINT = 'Врачи и услуги берутся из системы — включите видимость и заполните публичную карточку';

// Посев content при первом включении «На сайте» без оверлея: без этого
// публичный сайт отрисовал бы карточку без имени вовсе. Слаг из этого имени
// сервер посчитает сам (upsertWithSlug → makeSlug(contentName(content))).
function seedContent(kind, pick) {
    if (kind === 'doctors') return { ru: { name: pick.full_name || '', specialty: pick.specialty || '' } };
    return { ru: { name: pick.name || '' } };   // services / departments
}

// ---------------------------------------------------------------------------
// BULK_VISIBILITY_V1 — массовое включение/скрытие видимости на вкладках
// «Врачи»/«Услуги»/«Отделения» (см. paintPickListTab ниже). Один RPC на
// строку вместо двух: website_content_save теперь сам принимает published
// (сервер, Part 1 этого же слайса) — раньше переключатель одной строки
// делал save()+publish(), здесь это было бы вдвое дороже при сотнях строк.
//
// Для строки БЕЗ оверлея — сеем content, как и одиночный переключатель
// (pickListRow ниже). Для строки С оверлеем — content вообще не шлём:
// server/services/rpc/website-content.js трактует отсутствующее content как
// «не трогать» (см. тест «content не передан у существующего оверлея» в
// website-content.test.js) — то есть уже сохранённая карточка не стирается.
async function bulkSaveVisibility(kind, cfg, entry, published) {
    const fk = entry.pick ? entry.pick[cfg.fk] : (entry.overlay ? entry.overlay[cfg.fk] : null);
    const row = { [cfg.fk]: fk, published: published ? 1 : 0 };
    if (!entry.overlay) row.content = seedContent(kind, entry.pick);
    await rpc('website_content_save', { kind, row });
}

// Простой пул с ограничением параллелизма — 786 строк последовательно были бы
// минутами ожидания, а без лимита разом — сервер захлебнётся сотнями
// одновременных SQLite-транзакций. progress(done, total) дергается после
// КАЖДОЙ завершённой строки (успешной или нет) — кнопка правит свой текст.
async function runLimited(items, worker, limit, progress) {
    let next = 0;
    let done = 0;
    const errors = [];
    async function lane() {
        while (next < items.length) {
            const item = items[next++];
            try { await worker(item); } catch (err) { errors.push(err); }
            done++;
            if (progress) progress(done, items.length);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
    return { errors };
}

// Русское склонение счётного существительного «запись» (родовое слово для
// строк любого из трёх видов — не «врачей»/«услуг»/«отделений» по отдельности,
// чтобы не заводить по три формы на каждый kind): 1 запись, 2-4 записи, 5+
// записей (и те же формы для 11-14, где обычное «2-4» правило не работает).
function pluralEntries(n) {
    const mod100 = Math.abs(n) % 100;
    const mod10 = mod100 % 10;
    if (mod100 > 10 && mod100 < 20) return 'записей';
    if (mod10 === 1) return 'запись';
    if (mod10 >= 2 && mod10 <= 4) return 'записи';
    return 'записей';
}

// House-модалка подтверждения (те же классы .modal/.modal-card, что и у
// openDeleteConfirm/openEditorModal ниже) — НЕ window.confirm: явно называет
// количество строк, которые реально изменятся (после поиска их может быть
// куда меньше, чем «на сайте: N из M»).
function openBulkVisibilityConfirm(action, count, onConfirm) {
    const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const verb = action === 'show' ? 'Показать' : 'Скрыть';
    const okBtn = h('button', { class: action === 'show' ? 'btn btn-primary' : 'btn btn-danger', type: 'button' }, verb);
    okBtn.addEventListener('click', () => { close(); onConfirm(); });

    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '420px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, verb, ' ', String(count), ' ', pluralEntries(count), '?'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' },
            h('div', { class: 'muted' }, action === 'show'
                ? 'Карточки без публичного описания получат имя из системной записи — остальное можно заполнить позже.'
                : 'Карточки исчезнут с публичного сайта; сами записи ЕРП и уже сохранённый контент останутся нетронутыми.')),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn btn-outline', type: 'button', onclick: close }, 'Отмена'),
            okBtn),
    ));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
}

// 6-8 параллельных RPC — компромисс между «побайтовым» ожиданием сотен строк
// по одной и сотнями одновременных SQLite-транзакций, если бить без лимита.
const BULK_LANES = 7;

// Общий раннер: подтверждение → пул RPC (BULK_LANES) с прогрессом прямо в
// тексте progressBtn → итоговый toast → полная перезагрузка вкладки (reload
// из paintPickListTab, а не локальный repaint — данные правда изменились на
// сервере у всех затронутых строк). Дергается и кнопками «Показать/Скрыть все
// найденные», и мастер-чекбоксом рядом с поиском (review-фикс 2) — раз им
// положено вести себя идентично, реализация у обоих тоже одна и та же.
function triggerBulkVisibility(action, kind, cfg, entries, progressBtn, reload) {
    if (!entries.length) return;
    openBulkVisibilityConfirm(action, entries.length, async () => {
        progressBtn.disabled = true;
        const orig = progressBtn.textContent;
        const published = action === 'show' ? 1 : 0;
        const { errors } = await runLimited(
            entries,
            (entry) => bulkSaveVisibility(kind, cfg, entry, published),
            BULK_LANES,
            (done, total) => { progressBtn.textContent = `${done} / ${total}…`; },
        );
        const ok = entries.length - errors.length;
        const doneLabel = tr(action === 'show' ? 'Включено' : 'Скрыто');
        toast(errors.length ? `${doneLabel} ${ok}, ${tr('ошибок')} ${errors.length}` : `${doneLabel} ${ok}`,
            errors.length ? 'fail' : 'ok');
        progressBtn.disabled = false;
        progressBtn.textContent = orig;
        reload();
    });
}

// Кнопка «Показать/Скрыть все найденные» — тонкая обвязка над
// triggerBulkVisibility: считает текущий отфильтрованный список ПРЯМО в
// момент клика (не раньше — поиск мог поменяться), сама кнопка же и
// показывает прогресс выполнения.
function bulkVisibilityButton(action, kind, cfg, getEntries, reload) {
    const label = action === 'show' ? 'Показать все найденные' : 'Скрыть все найденные';
    const btn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, label);
    btn.addEventListener('click', () => {
        if (btn.disabled) return;
        triggerBulkVisibility(action, kind, cfg, getEntries(), btn, reload);
    });
    return btn;
}

// Точка входа вкладки — асинхронно тянет и pick_lists, и список оверлея,
// затем рисует карточку списка. bodyEl — тот же контейнер, что и у
// remote-вкладок «Основное»/«SEO»; paint() пересоздаёт его при каждом
// переключении вкладки, поэтому после await сверяем, что вкладка не сменилась.
async function renderContentTab(kind, bodyEl) {
    const cfg = CONTENT_KINDS[kind];
    bodyEl.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));

    // W4 — виды без picker'а (отзывы/FAQ/новости, cfg.pickList не задан)
    // никогда не показывают список ЕРП-кандидатов (см. paintContentTab: без
    // cfg.pickList «Добавить» сразу открывает пустой редактор), поэтому
    // website_pick_lists им попросту не нужен — не зовём RPC впустую.
    let pickLists = {}, listOut;
    try {
        if (cfg.pickList) {
            [pickLists, listOut] = await Promise.all([
                rpc('website_pick_lists'),
                rpc('website_content_list', { kind }),
            ]);
        } else {
            listOut = await rpc('website_content_list', { kind });
        }
    } catch (e) {
        if (state.tab !== kind) return;
        clear(bodyEl);
        bodyEl.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
            'Не удалось загрузить данные.', ' ' + (e.message || e)));
        return;
    }
    if (state.tab !== kind) return;   // вкладку успели переключить, пока ждали ответ
    clear(bodyEl);
    paintContentTab(kind, cfg, bodyEl, pickLists || {}, (listOut && listOut.rows) || []);
}

function paintContentTab(kind, cfg, bodyEl, pickLists, rows) {
    // Врачи/услуги/отделения — сущности ЕРП с оверлеем-«витриной» поверх них:
    // список ведёт СИСТЕМА (website_pick_lists), а не то, что уже
    // опубликовано. Отзывы/FAQ/новости (cfg.pickList не задан) — без ЕРП
    // вовсе, для них ничего не изменилось (см. paintPickerlessTab ниже).
    if (cfg.pickList) {
        paintPickListTab(kind, cfg, bodyEl, pickLists[cfg.pickList] || [], rows);
        return;
    }
    paintPickerlessTab(kind, cfg, bodyEl, rows);
}

// Отзывы / FAQ / новости — самостоятельные записи без ЕРП-сущности за
// спиной: список = сами оверлеи, «Добавить» сразу открывает пустой черновик.
// Поведение НЕ менялось этим слайсом.
function paintPickerlessTab(kind, cfg, bodyEl, rows) {
    const reload = () => {
        clear(bodyEl);
        renderContentTab(kind, bodyEl);
    };

    const listBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });

    function paintRows() {
        clear(listBody);
        if (!rows.length) {
            listBody.appendChild(h('div', { class: 'empty', style: { padding: '20px' } }, 'Пока ничего не добавлено.'));
            return;
        }
        rows.forEach((row, idx) => listBody.appendChild(contentRow(kind, cfg, row, idx, rows, new Map(), reload, paintRows)));
    }
    paintRows();

    const addBtn = readOnly() ? null : h('button', { class: 'btn btn-primary btn-sm', type: 'button' },
        Icon('Plus', { size: 13 }), ' ', 'Добавить');
    if (addBtn) addBtn.addEventListener('click', () => openEditorModal(kind, cfg, freshRow(cfg, null), null, reload));

    bodyEl.appendChild(card(cfg.tabLabel, 'Doc',
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginBottom: '10px' } }, addBtn),
        listBody,
    ));
}

// Врачи / Услуги / Отделения — список ВСЕХ сущностей ЕРП (pickArr), LEFT-
// merged с оверлеями по fk. «Добавить» тут нет вовсе: включить видимость —
// значит переключить тумблер у нужной строки, отдельного picker'а не нужно.
//
// Порядок: сначала опубликованные оверлеи в серверном порядке (sort_order,
// id) — среди них работают ↑/↓; затем всё остальное (оверлея нет вовсе, или
// он есть, но снят с публикации) — по алфавиту системного имени, без ручной
// сортировки (сортировать нечего — эти карточки ещё не выстроены в ленту).
function paintPickListTab(kind, cfg, bodyEl, pickArr, rows) {
    const pickByFk = new Map(pickArr.map((p) => [p[cfg.fk], p]));
    const overlayByFk = new Map(rows.map((r) => [r[cfg.fk], r]));

    const reload = () => {
        clear(bodyEl);
        renderContentTab(kind, bodyEl);
    };

    const publishedRows = rows.filter((r) => r.published);
    const publishedFks = new Set(publishedRows.map((r) => r[cfg.fk]));

    const restEntries = pickArr
        .filter((p) => !publishedFks.has(p[cfg.fk]))
        .map((p) => ({ pick: p, overlay: overlayByFk.get(p[cfg.fk]) || null, reorderable: false }))
        .sort((a, b) => cfg.pickLabel(a.pick).localeCompare(cfg.pickLabel(b.pick)));

    // Сущность БЕЗ pick-записи, но с оверлеем не бывает (upsertWithSlug сам
    // проверяет активность ЕРП-сущности при сохранении) — поэтому entryLabel
    // всегда может опереться на pick.

    // BULK_VISIBILITY_V1 — весь список строится ОДИН раз (allEntries — те же
    // объекты, что видит одиночная строка), поиск лишь фильтрует, что из него
    // показать и что попадёт под массовую кнопку; порядок публикованных
    // строк — как раньше, серверный (sort_order), у остальных — по алфавиту.
    const allEntries = () => [
        ...publishedRows.map((row, idx) => ({ pick: pickByFk.get(row[cfg.fk]) || null, overlay: row, reorderable: true, idx, arr: publishedRows })),
        ...restEntries,
    ];
    const entryLabel = (e) => (e.pick && cfg.pickLabel(e.pick)) || (e.overlay && contentName(e.overlay.content)) || '';

    let query = '';
    const filteredEntries = () => {
        const all = allEntries();
        const q = query.trim().toLowerCase();
        return q ? all.filter((e) => entryLabel(e).toLowerCase().includes(q)) : all;
    };

    const listBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    const counterEl = h('span', { class: 'muted', style: { fontSize: '12px' } });
    const showBtn = bulkVisibilityButton('show', kind, cfg,
        () => filteredEntries().filter((e) => !(e.overlay && e.overlay.published)), reload);
    const hideBtn = bulkVisibilityButton('hide', kind, cfg,
        () => filteredEntries().filter((e) => e.overlay && e.overlay.published), reload);

    // REVIEW_FIX_2 — мастер-чекбокс рядом с поиском: тройное состояние по
    // ТЕКУЩЕМУ отфильтрованному списку (все включены/все выключены/смешано),
    // клик ведёт ровно в тот же triggerBulkVisibility, что и кнопки — то же
    // подтверждение с числом строк, тот же пул с прогрессом, тот же toast.
    const masterCb = h('input', { type: 'checkbox', title: 'Показать/скрыть все найденные' });
    masterCb.addEventListener('change', (e) => {
        const list = filteredEntries();
        const toShow = list.filter((it) => !(it.overlay && it.overlay.published));
        const toHide = list.filter((it) => it.overlay && it.overlay.published);
        if (e.target.checked) triggerBulkVisibility('show', kind, cfg, toShow, showBtn, reload);
        else triggerBulkVisibility('hide', kind, cfg, toHide, hideBtn, reload);
        // Клик уже переключил DOM-свойство checked оптимистично — пока модалка
        // подтверждения открыта (или если её отменили), чекбокс должен
        // показывать РЕАЛЬНОЕ состояние данных, а не то, что нажали; реальное
        // состояние после успешного выполнения расставит reload() заново.
        paintCounter();
    });

    function paintRows() {
        clear(listBody);
        const list = filteredEntries();
        if (!pickArr.length) {
            listBody.appendChild(h('div', { class: 'empty', style: { padding: '20px' } }, 'Пока ничего не добавлено.'));
        } else if (!list.length) {
            listBody.appendChild(h('div', { class: 'empty', style: { padding: '20px' } }, 'Ничего не найдено.'));
        } else {
            list.forEach((entry) => {
                const order = entry.reorderable ? { reorderable: true, idx: entry.idx, arr: entry.arr } : { reorderable: false };
                listBody.appendChild(pickListRow(kind, cfg, entry, order, reload, paintAll));
            });
        }
    }

    // Счётчик, обе массовые кнопки и мастер-чекбокс читают ОДИН и тот же
    // отфильтрованный список — «На сайте: X из Y», «затронет N строк» в
    // подтверждении и тройное состояние чекбокса не могут разойтись, всё
    // считается одним и тем же вызовом filteredEntries(). Пересчитывается
    // и после ввода в поиск (oninput ниже), и после reload() — вкладка
    // перерисовывается заново, paintAll() зовётся с нуля со свежими данными.
    function paintCounter() {
        const list = filteredEntries();
        const on = list.filter((e) => e.overlay && e.overlay.published).length;
        // textContent, а не дочерний узел h() — переводим вручную (тот же
        // приём, что и в toast(), см. комментарий у импорта tr() в шапке файла).
        counterEl.textContent = tr('На сайте') + ': ' + on + ' ' + tr('из') + ' ' + list.length;
        showBtn.disabled = readOnly() || (list.length - on) === 0;
        hideBtn.disabled = readOnly() || on === 0;

        masterCb.disabled = readOnly() || !list.length;
        if (on === 0) { masterCb.checked = false; masterCb.indeterminate = false; }
        else if (on === list.length) { masterCb.checked = true; masterCb.indeterminate = false; }
        else {
            // Смешано: .checked=false под indeterminate — клик по
            // indeterminate-чекбоксу переключает НАСТОЯЩЕЕ (невидимое)
            // значение checked, а не то, что нарисовано; фиксируя false, клик
            // всегда ведёт в «включить всё», как и везде в чекбоксах «выбрать
            // всё» — не в непредсказуемую сторону, зависящую от прошлого клика.
            masterCb.checked = false;
            masterCb.indeterminate = true;
        }
    }

    function paintAll() {
        paintCounter();
        paintRows();
    }
    paintAll();

    const searchInput = h('input', {
        type: 'text', placeholder: 'Поиск…', value: query,
        style: { maxWidth: '220px' },
        oninput: (e) => { query = e.target.value; paintAll(); },
    });

    bodyEl.appendChild(card(cfg.tabLabel, 'Doc',
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '2px' } },
            readOnly() ? null : masterCb, searchInput, counterEl, h('span', { class: 'grow' }),
            readOnly() ? null : showBtn, readOnly() ? null : hideBtn),
        h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '6px', marginBottom: '12px' } }, PICKLIST_HINT),
        listBody,
    ));
}

// Одна строка списка «Врачи/Услуги/Отделения»: имя всегда системное
// (pick-list), переключатель «На сайте», и — только когда оверлей уже есть —
// чипы полноты/слаг/удаление, как в contentRow(). ↑/↓ — только когда
// order.reorderable (строка внутри опубликованного блока).
function pickListRow(kind, cfg, entry, order, reload, repaintRows) {
    const { pick, overlay } = entry;
    const hasOverlay = !!overlay;
    const nameField = cfg.primaryField || 'name';
    const name = (pick && cfg.pickLabel(pick)) || (overlay && contentName(overlay.content)) || '—';

    const chips = [];
    if (hasOverlay) {
        if (cfg.photoField && !overlay[cfg.photoField]) chips.push(Tag('нет фото', { kind: 'warn' }));
        if (!(overlay.content.uz && overlay.content.uz[nameField])) chips.push(Tag('нет uz', { kind: 'warn' }));
        if (!(overlay.content.ru && overlay.content.ru[nameField])) chips.push(Tag('нет ru', { kind: 'warn' }));
    }

    const publishCb = h('input', {
        type: 'checkbox',
        checked: !!(overlay && overlay.published),
        onchange: async (e) => {
            const val = e.target.checked;
            e.target.disabled = true;
            try {
                // REVIEW_MINOR — та же функция, что и массовые кнопки
                // (bulkSaveVisibility): один website_content_save с published,
                // без content у уже существующего оверлея (Part 1: undefined
                // content его не трогает) — раньше строка без оверлея делала
                // save()+publish() отдельно от массового пути, теперь оба
                // места ведут себя идентично и не могут разойтись.
                if (overlay || (val && pick)) {
                    await bulkSaveVisibility(kind, cfg, entry, val ? 1 : 0);
                }
                toast(val ? tr('Опубликовано') : tr('Снято с публикации'));
                reload();
                return;
            } catch (err) {
                e.target.checked = !val;
                toast(tr('Не удалось изменить публикацию.') + ' ' + (err.message || err), 'fail');
            }
            e.target.disabled = false;
        },
    });

    const moveBtn = (dir) => h('button', {
        class: 'btn btn-outline btn-sm', type: 'button',
        title: dir < 0 ? 'Выше' : 'Ниже',
        disabled: (dir < 0 ? order.idx === 0 : order.idx === order.arr.length - 1) ? true : null,
        onclick: async () => {
            const arr = order.arr;
            const j = order.idx + dir;
            [arr[order.idx], arr[j]] = [arr[j], arr[order.idx]];
            try {
                await rpc('website_content_reorder', { kind, ids: arr.map((r) => r.id) });
            } catch (err) {
                [arr[order.idx], arr[j]] = [arr[j], arr[order.idx]];   // сервер не принял — откатываем локальный порядок
                toast(tr('Не удалось изменить порядок.') + ' ' + (err.message || err), 'fail');
            }
            repaintRows();
        },
    }, dir < 0 ? '↑' : '↓');

    const editBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' },
        readOnly() ? Icon('Search', { size: 13 }) : Icon('Edit', { size: 13 }), ' ', readOnly() ? 'Посмотреть' : 'Изменить');
    // Оверлея нет — открываем редактор со свежим черновиком (freshRow), тем же
    // приёмом, что раньше делал picker при выборе кандидата: заполнить
    // публичную карточку можно и до включения видимости, и после.
    editBtn.addEventListener('click', () => openEditorModal(kind, cfg, hasOverlay ? { ...overlay } : freshRow(cfg, pick), pick, reload));

    const delBtn = (readOnly() || !hasOverlay) ? null : h('button', { class: 'btn btn-outline btn-sm', type: 'button' },
        Icon('Trash', { size: 13 }), ' ', 'Удалить');
    if (delBtn) delBtn.addEventListener('click', () => openDeleteConfirm(kind, overlay, name, reload));

    // Part 3 — строка в четыре явных колонки (toggle | имя | чипы | действия),
    // а не имя+чипы одной строкой: системное имя (pick-list — то, что реально
    // есть в ЕРП) наверху жирным, ниже мельче и приглушённо — системная
    // подсказка (специальность/цена), затем, если есть оверлей, имя из него
    // (когда правили и оно отличается от системного) и слаг.
    //
    // FIX (review, bug со скриншотом) — pickHint раньше показывался только
    // «else» веткой (нет оверлея), поэтому у любой ВКЛЮЧЁННОЙ строки
    // специальность/цена пропадали, их вытеснял слаг. pickHint теперь ВСЕГДА
    // первым (когда есть), слаг больше его не перекрывает: «Имя · Специальность
    // · slug» читается целиком и на включённых, и на выключенных строках.
    const overlayName = hasOverlay ? contentName(overlay.content) : '';
    const secondaryBits = [];
    const hint = pick && cfg.pickHint(pick);
    if (hint) secondaryBits.push(hint);
    if (hasOverlay) {
        if (overlayName && overlayName !== name) secondaryBits.push(overlayName);
        secondaryBits.push(overlay.slug || '—');
    }

    return h('div', {
        class: 'card',
        style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px', opacity: hasOverlay ? '1' : '0.72' },
    },
        readOnly() ? null : publishCb,
        h('div', { style: { flex: '1 1 auto', minWidth: '0' } },
            h('div', { style: { fontWeight: '600', fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
            secondaryBits.length
                ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, secondaryBits.join(' · '))
                : null),
        chips.length ? h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', flex: '0 0 auto' } }, ...chips) : null,
        h('div', { class: 'row', style: { gap: '4px', flex: '0 0 auto' } },
            (readOnly() || !order.reorderable) ? null : moveBtn(-1),
            (readOnly() || !order.reorderable) ? null : moveBtn(1),
            editBtn, delBtn));
}

// Одна строка списка: переключатель публикации, имя + слаг + чипы полноты,
// ↑/↓ сортировка, «Изменить», «Удалить».
function contentRow(kind, cfg, row, idx, rows, pickById, reload, repaintRows) {
    const pick = cfg.fk ? pickById.get(row[cfg.fk]) : null;
    const name = (cfg.rowLabel && cfg.rowLabel(row)) || contentName(row.content) || (pick && cfg.pickLabel(pick)) || '—';

    // primaryField — какое поле content считается «главным» у видов без name
    // (отзывы: text, FAQ: q); по умолчанию — 'name', как у врачей/услуг/отделений.
    const nameField = cfg.primaryField || 'name';
    const chips = [];
    if (cfg.photoField && !row[cfg.photoField]) chips.push(Tag('нет фото', { kind: 'warn' }));
    if (!(row.content.uz && row.content.uz[nameField])) chips.push(Tag('нет uz', { kind: 'warn' }));
    if (!(row.content.ru && row.content.ru[nameField])) chips.push(Tag('нет ru', { kind: 'warn' }));

    const publishCb = h('input', {
        type: 'checkbox', checked: !!row.published,
        onchange: async (e) => {
            const val = e.target.checked;
            e.target.disabled = true;
            try {
                await rpc('website_content_publish', { kind, id: row.id, published: val });
                row.published = val ? 1 : 0;
                toast(val ? tr('Опубликовано') : tr('Снято с публикации'));
            } catch (err) {
                e.target.checked = !val;
                toast(tr('Не удалось изменить публикацию.') + ' ' + (err.message || err), 'fail');
            }
            e.target.disabled = false;
        },
    });

    // Новости не сортируются вручную (cfg.noReorder, см. ниже) — их порядок
    // задаёт published_at на сервере, кнопки ↑/↓ были бы обманом: клик вызвал
    // бы website_content_reorder, а тот отказывает для kind: 'posts'.
    const moveBtn = (dir) => h('button', {
        class: 'btn btn-outline btn-sm', type: 'button',
        title: dir < 0 ? 'Выше' : 'Ниже',
        disabled: (dir < 0 ? idx === 0 : idx === rows.length - 1) ? true : null,
        onclick: async () => {
            const j = idx + dir;
            [rows[idx], rows[j]] = [rows[j], rows[idx]];
            try {
                await rpc('website_content_reorder', { kind, ids: rows.map((r) => r.id) });
            } catch (err) {
                [rows[idx], rows[j]] = [rows[j], rows[idx]];   // сервер не принял — откатываем локальный порядок
                toast(tr('Не удалось изменить порядок.') + ' ' + (err.message || err), 'fail');
            }
            repaintRows();
        },
    }, dir < 0 ? '↑' : '↓');

    const editBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' },
        readOnly() ? Icon('Search', { size: 13 }) : Icon('Edit', { size: 13 }), ' ', readOnly() ? 'Посмотреть' : 'Изменить');
    editBtn.addEventListener('click', () => openEditorModal(kind, cfg, { ...row }, pick, reload));

    const delBtn = readOnly() ? null : h('button', { class: 'btn btn-outline btn-sm', type: 'button' },
        Icon('Trash', { size: 13 }), ' ', 'Удалить');
    if (delBtn) delBtn.addEventListener('click', () => openDeleteConfirm(kind, row, name, reload));

    return h('div', { class: 'card', style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px' } },
        readOnly() ? null : publishCb,
        h('div', { style: { flex: '1', minWidth: '0' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                h('span', { style: { fontWeight: '600', fontSize: '13px' } }, name),
                ...chips),
            // metaLine (сейчас только у новостей) — дата публикации вместо
            // слага; у отзывов/FAQ нет ни того, ни другого (нет ни слага, ни
            // даты, см. миграцию 083_website.sql), строку не рисуем вовсе.
            cfg.metaLine ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '1px' } }, cfg.metaLine(row))
                : (cfg.fk ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '1px' } }, row.slug || '—') : null)),
        (readOnly() || cfg.noReorder) ? null : h('div', { class: 'row', style: { gap: '4px' } }, moveBtn(-1), moveBtn(1)),
        editBtn, delBtn);
}

// pick — null у видов без picker'а (отзывы/FAQ): «Добавить» зовёт freshRow(cfg, null)
// напрямую. У видов с pick-листом (врачи/услуги/отделения) freshRow зовёт
// pickListRow(), когда «Изменить» нажали у сущности без оверлея ещё.
function freshRow(cfg, pick) {
    const row = { content: { uz: {}, ru: {}, en: {} } };
    if (cfg.fk) { row[cfg.fk] = pick[cfg.fk]; row.slug = ''; }
    if (cfg.photoField) row[cfg.photoField] = '';
    for (const sf of cfg.scalarFields) {
        row[sf.key] = sf.default !== undefined ? sf.default : (sf.type === 'checkbox' ? 0 : '');
    }
    return row;
}

// Редактор карточки: языковые под-вкладки над полями content, скаляры, фото.
function openEditorModal(kind, cfg, row, pick, reload) {
    const draft = { ...row, content: { uz: {}, ru: {}, en: {} } };
    for (const lang of ['uz', 'ru', 'en']) {
        const src = row.content && row.content[lang];
        draft.content[lang] = (src && typeof src === 'object') ? { ...src } : {};
    }
    let activeLang = 'ru';

    const overlay = h('div', { class: 'modal', style: { zIndex: '130' } });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const langTabs = h('div', { class: 'tabs', style: { marginBottom: '10px' } });
    const fieldsWrap = h('div', { style: { display: 'flex', flexDirection: 'column' } });
    function paintLangTabs() {
        clear(langTabs);
        for (const [code, label] of LANGS) {
            const btn = h('button', { class: 'tab' + (activeLang === code ? ' on' : ''), type: 'button' }, label);
            btn.addEventListener('click', () => { activeLang = code; paintLangTabs(); paintFields(); });
            langTabs.appendChild(btn);
        }
    }
    // WEBSITE_CONTENT_MODAL_COMPACT_V1 — окно карточки было выше экрана.
    //
    // Три текстовых поля по четыре строки подряд плюс два коротких поля в
    // столбик — и форма из семи полей не помещалась целиком, хотя половина
    // из них это одна строка текста. Короткие поля («Имя», «Специальность»,
    // «Стаж», «Языки») ставим парами, длинные оставляем на всю ширину, а
    // высоту textarea снижаем с четырёх строк до трёх: поле растягивается
    // само, когда текста больше, а пустое незачем держать в пол-экрана.
    const PAIR = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' };
    function paintFields() {
        clear(fieldsWrap);
        const langObj = draft.content[activeLang];
        let pair = null;
        for (const [key, label, kindF] of cfg.fields) {
            if (kindF === 'textarea') {
                pair = null;
                fieldsWrap.appendChild(field(label, textArea(langObj, key, 3)));
                continue;
            }
            // Короткое поле: кладём в текущую пару, а если пары нет — открываем.
            if (!pair || pair.childElementCount >= 2) {
                pair = h('div', { style: PAIR });
                fieldsWrap.appendChild(pair);
            }
            pair.appendChild(field(label, textInput(langObj, key)));
        }
    }
    paintLangTabs();
    paintFields();

    // WEBSITE_CONTENT_MODAL_COMPACT_V1 — «Стаж» и «Языки» это одна строка каждое:
    // в столбик они занимали вдвое больше места, чем содержат.
    const scalarWrap = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px', marginTop: '4px' } });
    for (const sf of cfg.scalarFields) {
        if (sf.type === 'checkbox') {
            const cb = h('input', {
                type: 'checkbox', checked: !!draft[sf.key], disabled: readOnly() ? true : null,
                onchange: (e) => { draft[sf.key] = e.target.checked ? 1 : 0; },
            });
            scalarWrap.appendChild(checkField(sf.label, cb));
        } else if (sf.type === 'number') {
            const inp = h('input', {
                type: 'number', value: (draft[sf.key] != null ? String(draft[sf.key]) : ''),
                disabled: readOnly() ? true : null,
                oninput: (e) => { draft[sf.key] = e.target.value; },
            });
            scalarWrap.appendChild(field(sf.label, inp));
        } else if (sf.type === 'select') {
            const sel = h('select', {
                disabled: readOnly() ? true : null,
                onchange: (e) => { draft[sf.key] = e.target.value; },
            }, ...sf.options.map(([val, label]) => h('option', { value: val, selected: String(draft[sf.key]) === String(val) }, label)));
            scalarWrap.appendChild(field(sf.label, sel));
        } else {
            scalarWrap.appendChild(field(sf.label, textInput(draft, sf.key, { placeholder: sf.placeholder })));
        }
    }

    // Фото/изображение — только у видов с photoField (отзывы/FAQ его не
    // используют вовсе: KIND_CONFIG.testimonials/faq на сервере не содержит
    // image_path/photo_path). Загружаем сразу в /api/storage/website/<kind>/…
    // и храним путь; предпросмотр — авторизованный GET того же маршрута.
    let photoBlock = null;
    if (cfg.photoField) {
        const hasPhoto = !!draft[cfg.photoField];
        const preview = h('img', {
            style: { maxWidth: '160px', maxHeight: '160px', borderRadius: '8px', objectFit: 'cover', display: hasPhoto ? '' : 'none', marginTop: '8px' },
        });
        if (hasPhoto) preview.src = supabase.storage.from('website').getPublicUrl(draft[cfg.photoField]).data.publicUrl;
        const fileInp = h('input', {
            type: 'file', accept: 'image/*', disabled: readOnly() ? true : null,
            onchange: async (e) => {
                const f = e.target.files && e.target.files[0];
                if (!f) return;
                try {
                    // Префикс пути в bucket — тот же приём, что у врачей/услуг/
                    // отделений (`${kind}/${fk}-`), но у видов без fk (сейчас
                    // только новости) вести файл не от кого — используем id
                    // черновика, а до первого сохранения (id ещё нет) — метку
                    // времени, лишь бы разные черновики не перезаписали друг друга.
                    const prefix = cfg.fk ? `${kind}/${draft[cfg.fk]}-` : `${kind}/${draft.id || Date.now()}-`;
                    const { path } = await uploadFile('website', f, prefix);
                    draft[cfg.photoField] = path;
                    preview.src = supabase.storage.from('website').getPublicUrl(path).data.publicUrl;
                    preview.style.display = '';
                    toast(tr('Изображение загружено'));
                } catch (err) {
                    toast(tr('Не удалось загрузить изображение.') + ' ' + (err.message || err), 'fail');
                }
            },
        });
        photoBlock = h('div', { style: { marginTop: '8px' } }, field(cfg.imageLabel, fileInp), preview);
    }

    const titleName = (pick && cfg.pickLabel(pick)) || (cfg.rowLabel && cfg.rowLabel(draft)) || contentName(draft.content) || '—';

    const saveBtn = readOnly() ? null : h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' ', 'Сохранить');
    if (saveBtn) saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        const orig = saveBtn.textContent;
        saveBtn.textContent = tr('Сохранение…');
        try {
            // id — только для видов без fk (отзывы/FAQ: сервер обновляет по
            // id строки, у fk-видов id не нужен — там ищут по самому fk).
            // Лишний ключ для fk-видов безвреден: сервер его не читает.
            const payload = { id: draft.id, content: draft.content };
            if (cfg.fk) payload[cfg.fk] = draft[cfg.fk];
            // Слаг шлём и у fk-видов, и у новостей (cfg.hasSlug) — иначе
            // повторное сохранение существующей новости пересчитало бы слаг
            // из заголовка заново на сервере (см. website-content.js
            // upsertStandalone), меняя уже опубликованный URL на пустом месте.
            if (cfg.fk || cfg.hasSlug) payload.slug = draft.slug || '';
            if (cfg.photoField) payload[cfg.photoField] = draft[cfg.photoField] || '';
            for (const sf of cfg.scalarFields) payload[sf.key] = draft[sf.key];
            await rpc('website_content_save', { kind, row: payload });
            toast(tr('Сохранено'));
            close();
            reload();
        } catch (e) {
            toast(tr('Не удалось сохранить.') + ' ' + (e.message || e), 'fail');
            saveBtn.disabled = false;
            saveBtn.textContent = orig;
        }
    });

    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '640px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, cfg.tabLabel, ' — ', titleName),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' }, langTabs, fieldsWrap, scalarWrap, photoBlock),
        h('footer', { class: 'modal-foot' },
            h('span', { class: 'grow' }),
            h('button', { class: 'btn btn-outline', type: 'button', onclick: close }, 'Отмена'),
            saveBtn),
    ));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
}

function openDeleteConfirm(kind, row, name, reload) {
    const overlay = h('div', { class: 'modal', style: { zIndex: '150' } });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const okBtn = h('button', { class: 'btn btn-danger', type: 'button' }, 'Удалить');
    okBtn.addEventListener('click', async () => {
        okBtn.disabled = true;
        try {
            await rpc('website_content_delete', { kind, id: row.id });
            toast(tr('Удалено'));
            close();
            reload();
        } catch (e) {
            toast(tr('Не удалось удалить.') + ' ' + (e.message || e), 'fail');
            okBtn.disabled = false;
        }
    });

    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '420px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, 'Удалить запись?'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' },
            h('div', { style: { fontWeight: '600' } }, name),
            h('div', { class: 'muted', style: { marginTop: '6px' } }, 'Это действие необратимо: карточка исчезнет с публичного сайта.')),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn btn-outline', type: 'button', onclick: close }, 'Отмена'),
            okBtn),
    ));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
}
