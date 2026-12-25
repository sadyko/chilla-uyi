// LIS_INGEST_V1 — транспорт. MLLP поверх TCP, порт 2575.
//
// MLLP — это три байта вокруг текста: 0x0B в начале, 0x1C 0x0D в конце. Всё,
// что между, — сообщение HL7. Протокол примитивен ровно до того момента, когда
// выясняется, что TCP не обязан отдавать сообщение одним куском: длинный
// результат приходит двумя-тремя чтениями, а два коротких — одним. Поэтому
// накапливаем байты в буфере и достаём кадры целиком.
//
// Ответ прибору уходит ТОЛЬКО после фиксации транзакции (см. ingest.js).
// Сказать «принято» и потерять результат на записи — худший из возможных
// исходов: прибор считает дело сделанным и второй раз не пришлёт.

import net from 'node:net';
import { buildAck, MAX_MESSAGE_BYTES } from './hl7.js';
import { ingestMessage } from './ingest.js';

const VT = 0x0b;    // начало кадра
const FS = 0x1c;    // конец кадра
const CR = 0x0d;

export const DEFAULT_PORT = 2575;

// Молчащее соединение закрываем: прибор, забывший про нас, иначе держит сокет
// сутками. Через 5 минут он подключится заново сам.
const IDLE_MS = 5 * 60 * 1000;

function frame(text) {
  return Buffer.concat([Buffer.from([VT]), Buffer.from(text, 'utf8'), Buffer.from([FS, CR])]);
}

// Достаёт из буфера все полные кадры. Возвращает [сообщения, остаток].
export function extractFrames(buf) {
  const out = [];
  let rest = buf;
  for (;;) {
    const start = rest.indexOf(VT);
    if (start === -1) {
      // Мусор без начала кадра копить незачем — он никогда не станет кадром.
      return [out, rest.length > MAX_MESSAGE_BYTES ? rest.slice(-1024) : rest];
    }
    const end = rest.indexOf(FS, start + 1);
    // Ждём только пока кадр не дочитан: нет 0x1C, или 0x1C — последний байт и CR
    // ещё в пути.
    if (end === -1 || end + 1 >= rest.length) {
      if (rest.length - start > MAX_MESSAGE_BYTES) return [out, Buffer.alloc(0), 'oversize'];
      return [out, rest.slice(start)];
    }
    out.push(rest.slice(start + 1, end).toString('utf8'));
    // EASYMED_REVIEW lab-diagnostics-9 — после 0x1C не 0x0D (переходник прислал LF
    // вместо CR): кадр всё равно принимаем и идём дальше со следующего байта.
    // Раньше extractFrames ждал CR на этом же 0x1C вечно, и все следующие верные
    // кадры соединения лежали без ответа, пока буфер не дорастал до 256 КБ и не
    // сбрасывался целиком одним AR.
    rest = rest.slice(rest[end + 1] === CR ? end + 2 : end + 1);
  }
}

export function startLisServer(db, {
  port = Number(process.env.LIS_PORT) || DEFAULT_PORT,
  host = '0.0.0.0',
  allowIps = String(process.env.LIS_ALLOW_IPS || '').split(',').map((s) => s.trim()).filter(Boolean),
  log = console.log,
} = {}) {
  const server = net.createServer((socket) => {
    const peer = (socket.remoteAddress || '').replace(/^::ffff:/, '');

    // Список разрешённых адресов — необязательная мера: по умолчанию пуст, и
    // тогда принимаем всех. Порт всё равно не аутентифицирован, см. спеку.
    if (allowIps.length && !allowIps.includes(peer)) {
      log(`[lis] отказано ${peer}: адреса нет в LIS_ALLOW_IPS`);
      return void socket.destroy();
    }

    let buf = Buffer.alloc(0);
    socket.setTimeout(IDLE_MS, () => socket.destroy());

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const [messages, rest, err] = extractFrames(buf);
      buf = rest;
      if (err === 'oversize') {
        log(`[lis] ${peer}: сообщение больше ${MAX_MESSAGE_BYTES} байт — соединение закрыто`);
        socket.end(frame(buildAck('', 'AR', 'message too large')));
        return;
      }
      for (const text of messages) {
        let res;
        try {
          res = ingestMessage(db, { raw: text, peer });
        } catch (e) {
          // Сбой базы — это НАШ отказ: отвечаем AE, прибор пришлёт снова.
          // Переадресатор на той стороне именно это и делает.
          log(`[lis] ${peer}: ошибка приёма — ${(e && e.message) || e}`);
          socket.write(frame(buildAck('', 'AE', (e && e.message) || 'ingest failed')));
          continue;
        }
        const code = res.ok ? 'AA' : 'AE';
        socket.write(frame(buildAck(res.controlId, code, res.ok ? '' : res.detail)));
        log(`[lis] ${peer}: ${res.status} — ${res.detail}`);
      }
    });

    socket.on('error', (e) => log(`[lis] ${peer}: соединение оборвано (${e.code || e.message})`));
  });

  server.on('error', (e) => {
    // Тот же человеческий язык, что у HTTP-порта в server/index.js: оператор,
    // запустивший программу дважды, должен прочитать причину, а не стек.
    if (e.code === 'EADDRINUSE') {
      log(`[lis] порт ${port} уже занят — приём результатов не запущен. `
        + 'Скорее всего EasyMed Light уже работает в другом окне.');
      return;
    }
    log(`[lis] порт ${port}: ${e.message}`);
  });

  server.listen(port, host, () => {
    log(`[lis] приём результатов с анализаторов: ${host}:${port}`);
  });
  return server;
}
