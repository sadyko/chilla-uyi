// DEPOSIT_VISIBLE_V1 — что показывает чип «ДЕПОЗИТЫ» в окне кассы.
//
// Чип считал ТОЛЬКО ждущие приёма депозиты. Это выглядело разумно — это работа
// кассира, — но давало обратный эффект: в ту секунду, когда касса брала деньги,
// депозит уходил в статус received и счётчик возвращался к нулю. Кассир вносил
// предоплату и тут же видел «0»: принятые деньги выглядели так, будто их не было.
//
// Правило: пока кто-то ждёт приёма — показываем очередь (это то, что надо
// сделать). Очередь пуста — показываем принятое СЕГОДНЯ (это то, что сделано).
// Подпись под числом всегда называет, что именно посчитано, поэтому «5» без
// подписи прочитать неправильно нельзя.
//
// Всё остальное (возвраты, депозиты прошлых дней) живёт в списке под чипом:
// чип — не отчёт, а два ответа кассиру про сегодня.

// «Сегодня» глазами кассы: браузер стоит в клинике, его местный день и есть
// день клиники. В строках время в UTC, поэтому сравниваем через Date, а не
// срезом строки — иначе вечерний депозит попадал бы в завтра.
export function sameLocalDay(iso, now = new Date()) {
    if (!iso) return false;
    const t = new Date(iso);
    if (isNaN(t.getTime())) return false;
    return t.getFullYear() === now.getFullYear()
        && t.getMonth() === now.getMonth()
        && t.getDate() === now.getDate();
}

export const CHIP_NOTE = { pending: 'ждут приёма', today: 'принято сегодня' };

export function depositChipAgg(deposits, now = new Date()) {
    const list = Array.isArray(deposits) ? deposits : [];
    const sum = (l) => l.reduce((n, d) => n + Number(d.amount || 0), 0);
    const pending = list.filter((d) => d && d.status === 'pending');
    if (pending.length) return { kind: 'pending', n: pending.length, sum: sum(pending) };
    // received_at ставит касса в момент приёма; у старых строк его нет — тогда
    // судим по дате заведения, это ближайшее, что у нас есть.
    const today = list.filter((d) => d && d.status === 'received'
        && sameLocalDay(d.received_at || d.created_at, now));
    return { kind: 'today', n: today.length, sum: sum(today) };
}
