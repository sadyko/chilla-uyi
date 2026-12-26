// PAYROLL_F5, SALARY_DISPENSE_V1 — общее у вкладки «Зарплата» (finance-payroll.js: таблица
// выплат и окно «+ Выплата») и окна «Выдать зарплату» (finance-dispense.js): правило курса
// выплаты, валюта оклада за месяц и подписи типов оплаты. Одно на оба экрана — копии
// однажды разошлись бы. Сервер решает так же (payroll.js payoutPath). Без DOM и сети.

// Тот же набор, что у «Сотрудников» (employees.js) и сервера (salary-terms.js).
export const SALARY_TYPES = [['', '—'], ['fixed', 'Оклад'], ['percentage', 'Процент от выручки'], ['fix_plus_kpi', 'Оклад + KPI']];

// PAYROLL_F5 — валюта оклада за месяц на экране — та же, что возьмёт сервер
// (payroll.js payoutPath): заполненная строка месяца, иначе карточка сотрудника.
// d — ответ payroll_month_get. null — не известна: другой месяц (его строк экран не
// знает — там может быть строка в другой валюте) или сотрудника на экране нет.
export const salaryCurOf = (d, empId, month) => {
    if (month !== d.month) return null;
    const line = d.lines.find((l) => l.employee_id === empId && l.filled);
    if (line) return line.currency;
    const e = d.employees.find((x) => x.id === empId);
    return (e && e.salary_currency) || null;
};

// PAYROLL_F5 — курс нужен и виден, только когда в выплате есть доллары: она в $ или
// оклад в $ (тогда сумы пересчитывают по курсу). Сумы сумовому окладу курс не
// нужен: сервер записывает и им курс дня, но показывать его незачем. Одно правило
// для таблицы выплат, окна «+ Выплата» и окна «Выдать зарплату».
export const rateMatters = (payCur, salaryCur) => payCur === 'USD' || salaryCur === 'USD';
