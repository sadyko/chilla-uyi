// HUB_CARD_V1 — плитка экрана-хаба.
//
// Сайдбар умеет только секции, без вложенности, поэтому «положить разделы
// внутрь пункта» в этой админке всегда означает экран с плитками. Такой экран
// уже есть в настройках бота, появился в «Коммерческих инструментах», и будет
// появляться дальше — каждый раз, когда пунктов в секции станет слишком много.
//
// Вёрстка плитки вынесена сюда, чтобы третий такой экран не принёс третью
// копию тех же сорока строк со своими отступами и своим ховером. Хабы, которые
// выглядят по-разному, читаются как разные сущности, хотя делают одно.
//
// telegram-settings.js пока рисует свои плитки сам — это чужой файл, и
// переписывать его заодно значило бы влезть в чужую правку ради косметики.
// Перейдёт на этот модуль при следующей правке там.

import { h, Icon } from './ui.js';

export function hubGrid(cards) {
    return h('div', {
        style: {
            display: 'grid', gap: '14px', marginTop: '6px',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gridAutoRows: '1fr',
        },
    }, ...cards);
}

export function hubCard({ icon, title, desc, badge = 0, onOpen }) {
    const n = Number(badge) || 0;

    return h('button', {
        type: 'button',
        onclick: () => onOpen && onOpen(),
        style: {
            display: 'flex', alignItems: 'flex-start', gap: '14px', textAlign: 'left',
            padding: '18px 20px', background: 'var(--white, #fff)',
            border: '1px solid var(--ink-100)', borderRadius: '14px',
            boxShadow: 'var(--shadow-xs, 0 1px 2px rgba(11,20,24,0.05))', cursor: 'pointer',
            fontFamily: 'inherit',
            transition: 'border-color .12s, box-shadow .12s, transform .12s',
        },
        onmouseenter: (e) => {
            e.currentTarget.style.borderColor = 'var(--primary-300)';
            e.currentTarget.style.transform = 'translateY(-1px)';
        },
        onmouseleave: (e) => {
            e.currentTarget.style.borderColor = 'var(--ink-100)';
            e.currentTarget.style.transform = 'none';
        },
    },
        h('div', {
            style: {
                width: '40px', height: '40px', borderRadius: '11px', flex: '0 0 auto',
                background: 'var(--primary-50)', color: 'var(--primary-700)',
                display: 'grid', placeItems: 'center',
            },
        }, Icon(icon, { size: 19 })),

        h('div', { style: { minWidth: 0, flex: 1 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('b', { style: { fontSize: '14.5px' } }, title),
                // Счётчик непрочитанного — РЯДОМ С НАЗВАНИЕМ, а не в углу плитки:
                // его роль в том, чтобы его заметили, не читая описания.
                n > 0
                    ? h('span', {
                        style: {
                            background: 'var(--crit-600, #dc2626)', color: '#fff',
                            borderRadius: '999px', padding: '1px 7px',
                            fontSize: '11px', fontWeight: '700', lineHeight: '1.5',
                        },
                    }, n > 99 ? '99+' : String(n))
                    : null),
            h('div', {
                class: 'muted',
                style: { fontSize: '12.5px', marginTop: '4px', lineHeight: '1.45' },
            }, desc)),
    );
}
