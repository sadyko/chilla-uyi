// UNDECLARED_CONSTS_V1 — ловим константу, которую используют, но не объявили.
//
// Живой случай: в окне госпитализации `.limit(ADMIT_SEARCH_LIMIT)` осталось, а
// само объявление стёрла следующая правка того же файла. `node --check` это
// пропускает — синтаксис в порядке, ReferenceError случается только во время
// работы. Тесты не открывают браузер, поэтому не поймали тоже, и ошибку нашёл
// регистратор: поиск пациента молча перестал работать.
//
// Проверка нарочно узкая — только SCREAMING_SNAKE-имена (с подчёркиванием).
// Это модульные константы, объявленные рядом; ловить все свободные переменные
// значило бы писать линтер, а шума было бы больше, чем пользы.

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const admin = join(here, '..');
const ROOTS = [admin, join(admin, 'views'), join(admin, '..', 'shared')];

// Комментарии и строки выкидываем: маркеры вроде PATIENT_FORM_REUSE_V1 живут
// в комментариях, и считать их использованием нельзя.
function stripNonCode(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
        .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
        .replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''")
        .replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""');
}

// (?<![.$\w]) — обращение к свойству не считаем: window.CURRENT_USER и
// NodeFilter.SHOW_ELEMENT объявлены не в этом файле и объявляться не должны.
const USE = /(?<![.$\w])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

function declaredNames(src) {
    const out = new Set();
    // const A = 1, B = 2 — второе имя тоже объявление, а не использование.
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([^;\n=]*(?:=[^;\n]*)?(?:,[^;\n]*)*)/g)) {
        for (const part of m[1].split(',')) {
            const name = part.trim().split(/[=\s]/)[0];
            if (/^[A-Z][A-Z0-9_]*$/.test(name)) out.add(name);
        }
    }
    for (const m of src.matchAll(/\b(?:function|class)\s+([A-Z][A-Z0-9_]*)/g)) out.add(m[1]);
    for (const m of src.matchAll(/import\s+([\s\S]*?)\s+from/g)) {
        for (const part of m[1].replace(/[{}]/g, ' ').split(',')) {
            const name = part.trim().split(/\s+as\s+/).pop().trim();
            if (name) out.add(name);
        }
    }
    return out;
}

function scan(dir) {
    const bad = [];
    for (const file of readdirSync(dir)) {
        if (!file.endsWith('.js')) continue;
        const path = join(dir, file);
        const raw = readFileSync(path, 'utf8');
        const have = declaredNames(raw);
        const missing = new Set();
        for (const m of stripNonCode(raw).matchAll(USE)) if (!have.has(m[0])) missing.add(m[0]);
        if (missing.size) bad.push(`${relative(admin, path)}: ${[...missing].join(', ')}`);
    }
    return bad;
}

test('константы, которые используют, объявлены в том же файле', () => {
    const bad = ROOTS.flatMap(scan);
    assert.deepStrictEqual(bad, [],
        'использование без объявления — ReferenceError у пользователя:\n' + bad.join('\n'));
});
