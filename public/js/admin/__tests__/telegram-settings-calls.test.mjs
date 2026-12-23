// TG_API_SECTION_RESTORE_V1 — paint() не имеет права звать функции, которых в
// файле нет.
//
// Живой случай: при разбиении экрана на разделы (8175fe1) тела tokenCard() и
// modeCard() исчезли, а вызовы в paint() остались. Раздел «Настройка Telegram
// API» с тех пор открывался пустым — кнопка «← Все разделы» и белый экран:
// ReferenceError обрывал отрисовку молча. Ни линтера, ни тестов на вьюхи в
// проекте нет, поэтому поломка жила в проде две недели.
//
// Проверяется РОВНО диспетчер paint(): он решает, из чего состоит каждый
// раздел, и именно его вызовы ломаются при перекройке экрана. Полный разбор
// файла был бы честнее, но без настоящего парсера он врёт: строка вида
// 'image/*,application/pdf' (есть в этом файле) открывает «комментарий»,
// который съедает полэкрана кода. Узкая проверка, которая работает, лучше
// широкой, которая шумит.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(HERE, '..', 'views', 'telegram-settings.js');

// Тело функции по балансу скобок — от её `{` до парной `}`.
function functionBody(src, name) {
    const start = src.indexOf('function ' + name);
    if (start < 0) return null;
    let i = src.indexOf('{', start);
    if (i < 0) return null;
    let depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) return src.slice(i + 1, j);
    }
    return null;
}

const DECLARED = (src) => {
    const out = new Set();
    for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
    for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) out.add(m[1]);
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
        for (const part of m[1].split(',')) {
            const nm = part.trim().split(/\s+as\s+/).pop().trim();
            if (nm) out.add(nm);
        }
    }
    return out;
};

// Имена, вызываемые в теле: без обращений к свойствам (x.foo()) и без ключевых
// слов языка.
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await',
    'new', 'function', 'else', 'do', 'void', 'delete', 'throw', 'async']);
export function calledNames(body) {
    const out = new Set();
    for (const m of body.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (!KEYWORDS.has(m[2])) out.add(m[2]);
    }
    return [...out].sort();
}

test('paint(): каждая вызванная функция объявлена в файле', () => {
    const src = fs.readFileSync(FILE, 'utf8');
    const body = functionBody(src, 'paint');
    assert.ok(body, 'paint() должна существовать — на ней держится весь экран');
    const declared = DECLARED(src);
    const missing = calledNames(body).filter((n) => !declared.has(n));
    assert.deepEqual(missing, [], 'paint() зовёт несуществующее: ' + JSON.stringify(missing));
});

// Сторож обязан ловить именно ту поломку, ради которой написан, иначе он просто
// зелёный шум: вырезаем тела функций на копии исходника и ждём, что он их
// назовёт поимённо.
test('сторож видит пропажу tokenCard/modeCard', () => {
    const src = fs.readFileSync(FILE, 'utf8');
    const broken = src
        .replace(/\nfunction tokenCard\(\)[\s\S]*?\n\}\n/, '\n')
        .replace(/\nfunction modeCard\(\)[\s\S]*?\n\}\n/, '\n');
    const declared = DECLARED(broken);
    const missing = calledNames(functionBody(broken, 'paint')).filter((n) => !declared.has(n));
    assert.deepEqual(missing, ['modeCard', 'tokenCard']);
});

// Разделы из плитки и разделы, которые умеет рисовать paint(), — один и тот же
// список. Плитка с id, который paint() не знает, даёт ровно тот же белый экран,
// только без всякой ошибки в консоли (ветка if/else просто не совпадает).
test('каждая плитка раздела либо ведёт на свой экран, либо умеет рисоваться', () => {
    const src = fs.readFileSync(FILE, 'utf8');
    const sections = [...src.matchAll(/\{\s*id:\s*'([a-z-]+)'[^}]*?\}/g)].map((m) => ({
        id: m[1], nav: /nav:\s*'/.test(m[0]),
    }));
    assert.ok(sections.length >= 2, 'разделы должны читаться из SECTIONS');
    const body = functionBody(src, 'paint');
    for (const sec of sections) {
        if (sec.nav) continue;   // плитка-ссылка уходит на отдельный маршрут
        assert.ok(body.includes("'" + sec.id + "'"),
            `раздел «${sec.id}» есть в плитке, но paint() его не рисует — откроется пустой экран`);
    }
});
