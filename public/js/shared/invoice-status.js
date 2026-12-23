// INVOICE_OUTSTANDING_V1 — «сколько этот пациент должен», один ответ на всех.
//
// В карточке пациента долг считался ЧЕТЫРЬМЯ разными способами, и три из них
// расходились. На карточке Рустамовой шапка показывала 727 500, а вкладка
// «Счёт» — 1 462 500: вкладка складывала ВСЕ счета подряд, включая два
// отменённых (100 000 + 635 000 = 735 000). Пациенту при этом выставлен один
// счёт. Отдельно «Открытые счета» в отчётах теряли статус 'debt', то есть
// нажатие «Оставить как долг» убирало долг из отчёта.
//
// Правило живёт здесь, а не в каждом месте показа. Серверный
// domain/money.js берёт список отсюда же — иначе браузер и сервер разойдутся
// в том, что считается долгом, и расхождение будет видно только в деньгах.

// Статусы, которые всё ещё означают «клиника этих денег не получила».
//
// 'debt' входит сюда намеренно: mark_invoice_debt затем и существует, чтобы
// записать «заплатит позже». Без него счёт, отложенный кассиром в долг,
// исчезает из всех управленческих цифр, оставаясь долгом по сути.
export const OUTSTANDING_STATUSES = ['unpaid', 'partial', 'debt'];

// Отменённые и возвращённые. Строку в таблице они не теряют — её видно с
// пометкой «Отменено», — но в суммы не входят: отменённый счёт клиника не
// выставляла, и складывать его с живыми значит завышать и выручку, и долг.
export const VOID_STATUSES = ['void', 'refunded'];

export const isOutstanding = (status) => OUTSTANDING_STATUSES.includes(String(status || ''));
export const isVoided = (status) => VOID_STATUSES.includes(String(status || ''));

const num = (v) => Number(v || 0);

// Три числа шапки «Счёт» разом: выставлено / оплачено / долг.
//
// Считаются они по РАЗНЫМ правилам, и это не оплошность: выставлено и
// оплачено — про все живые счета (в том числе полностью оплаченные), долг —
// только про те, что ещё висят. Поэтому одна функция, а не три вызова: три
// вызова дали бы три места, где можно забыть отфильтровать отменённые.
export function invoiceTotals(invoices) {
  let billed = 0, paid = 0, outstanding = 0, voided = 0;
  for (const inv of invoices || []) {
    if (isVoided(inv.status)) { voided += num(inv.total_amount); continue; }
    billed += num(inv.total_amount);
    paid += num(inv.paid_amount);
    if (isOutstanding(inv.status)) outstanding += num(inv.total_amount) - num(inv.paid_amount);
  }
  return {
    billed: Math.round(billed),
    paid: Math.round(paid),
    outstanding: Math.max(0, Math.round(outstanding)),
    voided: Math.round(voided),
  };
}
