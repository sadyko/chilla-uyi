// LIS_INGEST_V1 — разбор HL7 v2 и сборка ответа. Чистый модуль.
//
// Ни сети, ни базы: на вход текст, на выход разобранное сообщение. Так разбор
// проверяется тестом на любом сообщении, не поднимая порт и не заводя базу, —
// а проверять его надо много, потому что текст приходит от шести разных
// приборов и у каждого свои привычки.
//
// Своими руками, без библиотеки (решение D2 спеки): HL7 v2 — это текст с
// разделителями, и сорок строк, которые можно прочитать, в медицинской системе
// лучше дерева зависимостей, которое нельзя.

// Пределы — не из вкуса, а потому что порт 2575 никем не аутентифицирован.
// Разобрать мусор дешевле, чем принять его в память.
export const MAX_MESSAGE_BYTES = 256 * 1024;

// Сегменты разделяются \r. Приборы встречаются и с \r\n, и с голым \n —
// принимаем все три: отказ по такой мелочи означал бы потерянный результат.
const splitSegments = (text) => String(text || '').split(/\r\n|\r|\n/).filter((s) => s.trim());

// MSH-1 — сам разделитель полей, MSH-2 — остальные символы разметки.
// Читаем ИХ, а не предполагаем '|^~\&': прибор вправе объявить свои.
function encoding(text) {
  const first = splitSegments(text)[0] || '';
  const fieldSep = first.length > 3 ? first[3] : '|';
  const enc = first.slice(4, 8) || '^~\\&';
  return { fieldSep, component: enc[0] || '^', repeat: enc[1] || '~', escape: enc[2] || '\\', sub: enc[3] || '&' };
}

// MSH нумеруется особо: MSH-1 это сам разделитель, поэтому у MSH поле N лежит
// в части N-1 после расщепления, а у всех прочих сегментов — в части N.
// Перепутать это — классическая ошибка разбора HL7, и она сдвигает ВСЕ поля.
function fieldOf(segment, n, sep) {
  const parts = segment.split(sep);
  const isMsh = parts[0] === 'MSH';
  return (isMsh ? parts[n - 1] : parts[n]) || '';
}

const comp = (value, n, enc) => (String(value || '').split(enc.component)[n - 1] || '').trim();

export function parseMessage(text) {
  const raw = String(text || '');
  const enc = encoding(raw);
  const segs = splitSegments(raw);
  const msh = segs.find((s) => s.startsWith('MSH'));
  if (!msh) return { ok: false, reason: 'нет сегмента MSH' };

  const sep = enc.fieldSep;
  const controlId = fieldOf(msh, 10, sep).trim();
  const typeField = fieldOf(msh, 9, sep);
  const type = [comp(typeField, 1, enc), comp(typeField, 2, enc)].filter(Boolean).join('^');

  // Имя прибора: MSH-3 (переадресатор проставляет туда модель, если прибор
  // молчит), иначе MSH-4. Пустое — вызывающий подставит адрес отправителя.
  const device = comp(fieldOf(msh, 3, sep), 1, enc) || comp(fieldOf(msh, 4, sep), 1, enc);

  if (!/^ORU/.test(type)) {
    // QRY^Q02 — прибор спрашивает у нас список назначений. Это не результат, и
    // разбирать его как результат нельзя. Отвечаем внятным отказом, чтобы
    // когда-нибудь этот сценарий можно было включить, а не отлаживать с нуля.
    return { ok: false, reason: `тип сообщения ${type || '—'} не поддерживается`, controlId, type, device };
  }

  // Номер пробы ищем в OBR-3 И в OBR-2.
  //
  // Разные приборы кладут этикетку в разные поля (у BS-200 это OBR-2), и
  // переадресатор это знает, но мы — не обязаны: достаточно взять оба и
  // выбрать то, что похоже на этикетку. Лишнее поле ничему не мешает,
  // пропущенное — теряет результат.
  const candidates = [];
  const observations = [];
  for (const seg of segs) {
    if (seg.startsWith('OBR')) {
      for (const n of [3, 2]) {
        const v = fieldOf(seg, n, sep);
        for (const part of String(v).split(enc.component)) {
          const t = part.trim();
          if (t) candidates.push(t);
        }
      }
    }
    if (!seg.startsWith('OBX')) continue;
    const valueType = fieldOf(seg, 2, sep).trim();
    const code = comp(fieldOf(seg, 3, sep), 1, enc);
    const name = comp(fieldOf(seg, 3, sep), 2, enc);
    const value = fieldOf(seg, 5, sep).trim();
    const unit = comp(fieldOf(seg, 6, sep), 1, enc);
    const range = fieldOf(seg, 7, sep).trim();
    const flag = fieldOf(seg, 8, sep).trim().toUpperCase();
    const status = fieldOf(seg, 11, sep).trim().toUpperCase();
    if (!code) continue;   // строка без кода анализа не говорит ни о чём
    observations.push({ valueType, code, name, value, unit, range, flag, status });
  }

  return { ok: true, type, controlId, device, candidates, observations };
}

// Ответ прибору. 'AA' — принято, 'AE' — ошибка у нас, 'AR' — отказ.
//
// Поле MSH-10 ответа обязано нести ТОТ ЖЕ control id: по нему отправитель
// сличает ответ со своим сообщением. Переадресатор ждёт ровно «MSA|AA».
export function buildAck(controlId, code = 'AA', text = '') {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const id = String(controlId || '').trim() || stamp;
  const msa = text ? `MSA|${code}|${id}|${String(text).replace(/[|\r\n]/g, ' ').slice(0, 80)}` : `MSA|${code}|${id}`;
  return [
    `MSH|^~\\&|EASYMED|CLINIC|||${stamp}||ACK|${id}|P|2.3.1`,
    msa,
  ].join('\r') + '\r';
}
