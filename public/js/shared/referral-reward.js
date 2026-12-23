// REFERRAL_DEFAULT_REWARD_V1 / REFERRAL_REWARD_GROUPS_V1 — сколько врач
// получает за направление.
//
// Вынесено из views/consultation.js в shared/ по той же причине, что и расчёт
// оплат: это ДЕНЬГИ, и проверять их глазами нельзя. Кабинет врача тянет за
// собой i18n и supabase, то есть в Node не загружается, — а чистая функция
// загружается и покрывается тестами.
//
// Порядок расчёта, от точного к общему:
//   1. ставка из карточки сотрудника на ЭТУ услугу — главная, всегда сильнее;
//   2. ставка стандарта на ГРУППУ этой услуги (тип каталога);
//   3. общий процент стандарта — для групп, где своя ставка не задана;
//   4. ноль.
//
// Карточка сотрудника остаётся главным местом расчёта. Стандарт нужен потому,
// что заполнить девяносто три услуги каждому врачу руками никто не будет, а
// прежний расчёт при отсутствии ставки возвращал ноль — врач за направление не
// получал ничего, и молча. Группы нужны потому, что за направление в
// лабораторию и за направление на операцию платят разное, и одна ставка на весь
// каталог — это либо переплата за дорогое, либо копейки за дешёвое.

// Ставки по группам приходят из базы JSON-строкой, а из формы — уже объектом.
function groupMap(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
}

/**
 * Процент стандарта для одной услуги: сперва её группа, потом общий.
 * @param standard { percent, group_rates } — правило с галочкой «Стандарт»
 * @param serviceTypeId  services.type_id
 */
export function standardPctFor(standard, serviceTypeId) {
    if (!standard) return 0;
    const groups = groupMap(standard.group_rates);
    const byGroup = serviceTypeId != null ? groups[String(serviceTypeId)] : undefined;
    // Ставка группы 0% — это явный ноль («за эту группу не платим»), а не
    // «не задано»: пустое поле формы в карту вообще не попадает.
    if (byGroup != null && byGroup !== '') {
        // Фикс-ставка группы — не процент: здесь её нет, см. standardFixFor.
        if (typeof byGroup === 'object') return byGroup.k === 'fix' ? 0 : (Number(byGroup.v) || 0);
        return Number(byGroup) || 0;
    }
    return Number(standard.percent) || 0;
}

// REFERRAL_FIXED_RATE_V1 — ставка группы может быть фиксированной суммой
// ({ k: 'fix', v: 70000 }), как в отчётах (reports.js parseGroupRates). Здесь
// её не понимали: Number({…}) — NaN, и направление оплачивалось нулём.
export function standardFixFor(standard, serviceTypeId) {
    if (!standard || serviceTypeId == null) return null;
    const g = groupMap(standard.group_rates)[String(serviceTypeId)];
    if (!g || typeof g !== 'object' || g.k !== 'fix') return null;
    const v = Number(g.v);
    return Number.isFinite(v) ? v : null;
}

/**
 * @param referral   { serviceId, servicePrice, serviceTypeId }
 * @param rules      users.referral_rates: [{ service_id, fixed?, percentage?|pct? }]
 * @param standard   правило-стандарт { percent, group_rates } или null
 */
export function commissionFor(referral, rules, standard = null) {
    const rate = rateFor(referral, rules, standard);
    if (!rate) return 0;
    const price = Number(referral.servicePrice || 0);
    return rate.fixed + Math.round(price * rate.pct / 100);
}

/**
 * INTERNAL_REFERRALS_PRINT_V1 — КАКАЯ ставка применилась к направлению:
 * { pct, fixed, source: 'doctor'|'standard' } или null (направление без услуги).
 * commissionFor считает деньги ровно по ней — ведомость печатает ту же ставку,
 * по которой посчитана сумма.
 */
export function rateFor(referral, rules, standard = null) {
    if (!referral || !referral.serviceId) return null;

    // DOCTOR_PAY_REFERRAL_WIRE_V1 — форма ставки: { service_id, fixed (сумма за
    // направление), percentage (% от цены) }.
    const rule = (rules || []).find((r) => String(r.service_id) === String(referral.serviceId));

    // Ставка врача с процентом 0 — это осознанный ноль («за это не платим»), а
    // не «не заполнено», поэтому стандарт её НЕ перебивает: правило есть —
    // правило и действует.
    if (!rule) {
        const fix = (standard != null && typeof standard === 'object')
            ? standardFixFor(standard, referral.serviceTypeId) : null;
        if (fix != null) return { pct: 0, fixed: fix, source: 'standard' };
        // Число вместо правила — как раньше, когда стандарт был одним процентом.
        const std = (standard != null && typeof standard === 'object')
            ? standardPctFor(standard, referral.serviceTypeId)
            : (Number(standard) || 0);
        return { pct: std > 0 ? std : 0, fixed: 0, source: 'standard' };
    }

    const fixed = Number(rule.fixed || 0);
    // RATES_PCT_ALIAS_V1 — сервер канонизирует percentage -> pct, и чтение
    // одного только .percentage платило НОЛЬ процентов по направлению.
    const pct = Number(rule.percentage != null ? rule.percentage : (rule.pct != null ? rule.pct : 0));
    return { pct: pct || 0, fixed, source: 'doctor' };
}
