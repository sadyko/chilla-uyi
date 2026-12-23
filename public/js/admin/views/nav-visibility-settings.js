// NAV_VISIBILITY_V1 — экран «Разделы меню»: что клиника показывает у себя.
//
// Это НЕ права доступа, и экран обязан говорить об этом прямо: иначе его
// примут за вторые права и будут искать здесь, почему кассир не видит кассу.
// Права отвечают «кому можно», здесь — «нужен ли раздел клинике вообще».
//
// Список строится ПО ЖИВОМУ МЕНЮ (navCatalog), а не по зашитому перечню:
// раздел, добавленный в следующей версии, появится здесь сам. Второй список
// пришлось бы править вручную, и он бы разошёлся с первым — у нас это уже
// случалось с формой пациента и с карточкой врача.
import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast } from '../ui.js';
import { navCatalog, hiddenNavIds, alwaysVisibleNavIds, setNavHidden } from '../nav-visibility.js?v=navvis1';
// Полный доступ (_effective === null) есть только у администратора — тот же
// признак, которым пользуется остальная админка.
import { hasRestriction } from '../permissions.js';

const SECTION_RU = {
    Clinical: 'Клиника',
    Operations: 'Операции',
    Commerce: 'Коммерция',
    Analytics: 'Аналитика',
};

export function renderNavVisibility(root, { onNavigate } = {}) {
    clear(root);
    const groups = navCatalog();
    const locked = new Set(alwaysVisibleNavIds());
    // Рабочая копия: отменённое закрытием окно не должно ничего менять.
    const hidden = new Set(hiddenNavIds());
    const canEdit = !hasRestriction();

    // NAV_VIS_COLUMNS_V1 — потолок шире: группы стоят в ряд, и 860px резали бы
    // их до двух колонок на любом мониторе.
    const page = h('div', { class: 'fade-in', style: { maxWidth: '1280px' } });
    root.appendChild(page);

    page.appendChild(PageHead({
        title: 'Разделы меню',
        subtitle: 'Что показывать в боковом меню клиники',
        right: onNavigate
            ? [h('button', { class: 'btn btn-ghost', onclick: () => onNavigate('settings') }, 'К настройкам')]
            : [],
    }));

    page.appendChild(h('div', {
        class: 'hint',
        style: { margin: '0 0 16px', padding: '10px 14px', borderRadius: '10px',
                 background: 'var(--info-50, #eff6ff)', border: '1px solid var(--info-200, #bfdbfe)',
                 fontSize: '12.5px', lineHeight: '1.5' },
    },
        h('b', null, 'Это не права доступа. '),
        'Снятая галочка убирает раздел у всей клиники — у тех, кому он и так разрешён. ',
        'Кому какой раздел можно, задаётся в «Сотрудники и доступ».'));

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' },
        Icon('Check', { size: 14 }), ' ', 'Сохранить');

    function row(item) {
        const isLocked = locked.has(item.id);
        const box = h('input', {
            type: 'checkbox', checked: !hidden.has(item.id) || isLocked,
            disabled: isLocked || !canEdit ? true : null,
            onchange: (e) => {
                if (e.currentTarget.checked) hidden.delete(item.id); else hidden.add(item.id);
            },
        });
        return h('label', {
            class: 'row',
            style: {
                display: 'flex', alignItems: 'center', gap: '10px',
                padding: '9px 12px', borderTop: '1px solid var(--ink-50, #f1f4f5)',
                cursor: isLocked || !canEdit ? 'default' : 'pointer',
                opacity: isLocked ? '0.7' : '1',
            },
        },
            box,
            h('span', { style: { display: 'flex', color: 'var(--ink-400)' } }, Icon(item.icon || 'Doc', { size: 15 })),
            h('span', { style: { flex: 1, minWidth: 0, fontSize: '13px' } }, item.label),
            // «Настройки» — единственный раздел, который выключить нельзя:
            // иначе выключивший его администратор остаётся без двери обратно.
            isLocked
                ? h('span', { class: 'muted', style: { fontSize: '11.5px' } }, 'всегда виден')
                : null);
    }

    const grid = h('div', { class: 'navvis-grid' });
    page.appendChild(grid);
    for (const g of groups) {
        grid.appendChild(h('div', { class: 'card', style: { overflow: 'hidden' } },
            h('div', {
                style: { padding: '10px 12px', fontSize: '11.5px', fontWeight: '700',
                         letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--ink-500)' },
            }, SECTION_RU[g.section] || g.section || 'Прочее'),
            ...g.items.map(row)));
    }

    if (!canEdit) {
        page.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } },
            'Менять видимость разделов может только администратор.'));
        return;
    }

    saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        const prev = saveBtn.textContent;
        saveBtn.textContent = 'Сохранение…';
        try {
            const { data, error } = await supabase.rpc('nav_visibility_save', { hidden: [...hidden] });
            if (error) throw new Error(error.message || String(error));
            // Берём то, что вернул СЕРВЕР, а не то, что отправили: он вычищает
            // «Настройки» и может отличаться от нашей копии. Показывать своё —
            // значит обещать пользователю не то, что сохранено.
            setNavHidden((data && data.hidden) || []);
            toast('Сохранено. Меню обновлено.', 'ok');
            // Сайдбар рисуется из того же состояния — перерисовываем сразу,
            // иначе изменение увидят только после перезагрузки страницы.
            if (typeof window.easymed?.renderSidebar === 'function') window.easymed.renderSidebar();
        } catch (e) {
            toast('Не удалось сохранить: ' + ((e && e.message) || e), 'fail');
        }
        saveBtn.disabled = false;
        saveBtn.textContent = prev;
    });

    page.appendChild(h('div', { style: { display: 'flex', gap: '10px', marginTop: '14px' } }, saveBtn));
}
