# Finance module «Финансы»: money places, expenses, shift reconciliation, salaries, finance reports — design

**Date:** 2026-12-24 (revised the same day after an independent review)
**Status:** direction approved by the owner on 2026-12-24 (chat). Built in three steps; each step
is released on its own, after the owner's yes.
**Tags:** `FIN_ROLE_V1` (role, access, dashboard), `FX_DESK_V1` (rate window in the cashier
screen), `FIN_LEDGER_V1` (money places, статьи, operations, balances), `PAYROLL_V1`
(salaries), `FIN_SHIFT_V1` (shift reconciliation), `FIN_REPORTS_V1` (finance reports)

## What the owner asked for

The clinic keeps its money in a Google Sheet with three ledgers (Cash with сум and $, Card,
Bank), a list of about 40 статьи, salaries per employee paid in сум and $, and three reports
(Приход, Расход, ОФР). EasyMed already records every patient payment. The owner wants the rest
in EasyMed:

- Expenses and other income paid from **Касса, Карта or Банк**, in сум or $ (dollars only in
  Касса).
- Employees paid from **Касса or Карта**, in сум or $.
- A new menu for these operations, for a new **finance manager** role and for admin.
- The finance manager **closes the cashiers' shifts** and records the differences
  (недостача / излишек).
- The **статьи**, the **employees' pay** and the **expenses** are edited in the finance window.
- **Finance reports**, for admin and the finance manager.
- The **dashboard** is closed for every role except admin and the finance manager.
- The **dollar rate** moves from Settings into the cashier window, with its history paged by
  month.

Owner's answers (2026-12-24):

| Question | Answer |
|---|---|
| Salary currency | сум or $, chosen per employee |
| Salary owed for a month | filled in by EasyMed; the finance manager adds a bonus or deduction and confirms the month |
| НДС in the financial report | what was actually paid (an expense under «НДС») |
| Rent | counted when paid, both ways: rent paid is an expense, rent received is income |

## How it works today (facts this design builds on)

- **Roles** live in `server/services/roles.js` `VALID_ROLES`, mirrored in
  `public/js/admin/views/employees.js` `ROLES`, `settings-hub.js` `ROLE_LIST` (Settings → Роли)
  and `section-import-export.js` `VALID_ROLE_KEYS`. `users.role` has no CHECK constraint. Sidebar
  access per role is the JSON `{sections, levels, …}` in `role_permissions` (one row per role;
  other keys such as `patient_tabs` exist). The Roles editor rebuilds `sections` from
  `NAV_MODULES` on save. RPC guards use `hasAnyRole` (counts extra roles); the client's
  `is_admin` counts the primary role only (`server/routes/auth.js`).
- **Dashboard**: one RPC, `dashboard_summary` → `dashboardForUser`
  (`server/services/rpc/report-access.js`): refused unless admin or the role holds the
  `dashboard` section; money tiles only with `reports-hub`. Seeded `dashboard` today: admin,
  registrar, doctor, cashier, lab, nurse, inventory, callcenter. Doctors with no row get a
  client fallback that includes it (`admin.js` `applyActorPermissions`).
- **Staff reads** through `/api/db` follow `server/db/schema-registry.js`. `ALL_STAFF` reaches
  patient tables (patients, visits, lab_results, vitals, prescriptions, patient_conditions).
  The `users` projection for all staff includes `salary_type`, `salary_fixed`,
  `salary_percent` (the doctor's cabinet in `consultation.js` reads them).
- **Shifts** (`server/services/rpc/cashier.js`): every cashier gets a shift automatically
  (`ensureOpenShift`, float 0); opening the cashier screen is enough (`cashShiftSummary`).
  `autoCloseStaleShifts` runs 3 s after start and then hourly (`server/index.js`) and closes
  shifts left open from an earlier day with `counted_amount = expected_amount`,
  `over_short = 0`. The RPC `close_cash_shift` exists (cashier or admin, primary role) but no
  screen calls it. `cash_move` and `shift_report` work only on the caller's open shift and
  refuse with «Нет открытой смены» when there is none; `cash_move` does not run the auto-close
  first. `drawerFor` gives the drawer: сум = float + cash payments − сум change for dollars +
  «Внести» − «Изъять»; $ = dollars received + $ in − $ out. Card, acquiring and transfer never
  enter the drawer.
- **Payments** carry `shift_id` (always the recorder's open shift) and `cashier_id`. Refunds are
  negative payment rows (dollar refunds are paid as cash). Methods: cash, card, transfer,
  acquiring, wallet (spending a deposit, not new money), usd. A dollar leftover put on deposit
  is split between the service invoice and the deposit invoice (`billing.js`).
- **Deposits** are booked as a paid deposit invoice (`invoice_number` = the deposit number,
  `DEP-…`) plus a payment in the acceptor's shift (`patient_deposits.invoice_id`). Refunds are
  negative payments on that invoice. Old deposits without an invoice were refunded with a
  `cash_movements` 'out' row («Возврат депозита …»).
- **Revenue rule today** (`DEPOSIT_REVENUE_V1`, `shared/payment-methods.js`, the dashboard's
  `inflowSql`, the reports): money counts when it is taken — every payment except wallet,
  deposit invoices included, refunds negative.
- **Till movements** (`cash_movements`): `kind` in/out, `amount`, `currency`, free-text
  `article`, `note`. The статья lists are hard-coded in `cashier-desk.js`.
- **«Отчёт кассира»** counts every «Изъять» as an expense, including «Инкассация» and
  «Трансфер в казначейство», which only hand money over.
- **Employees** are `users`, saved by the admin-only REST route `/api/users`
  (`server/routes/users.js`). Salary fields: `salary_type` (fixed / percentage / fix_plus_kpi),
  `salary_fixed` (labelled «Оклад (сум)»), `salary_percent`, `kpi_links` (sent by the editor
  but dropped by the route).
- **Pay rules today**:
  - The doctor's cabinet (`consultation.js`, DOCTOR_PAY_KPI_WIRE_V1): fixed → оклад;
    fix_plus_kpi → оклад + service fees when a service KPI is ticked in `kpi_links`;
    percentage or unset → service fees.
  - Service fees for one month: `doctorSalaryDetail(db, {doctor_id, from, to}).total`
    (`server/services/rpc/reports.js`, billed lines, the basis «Зарплата врачей» pays by).
  - Sales KPI: `salesKpiReport` (`sales-kpi.js`) pays `salary_percent` % of their patients'
    money to staff whose type is percentage or fix_plus_kpi (`kpi_amount`).
- **Rate**: `fx_rates` (one row per day, OFB or manual; `rateFor(db, day)` returns the buy rate
  and carries the last rate forward). `fx_rate_set` overwrites a day without history. The
  Settings window «Курс доллара» (`fx-settings.js`) is admin-only and shows 31 rows.

## Decisions

### 1. Role and access (FIN_ROLE_V1) — step 1

- New role **`finance`**, label **«Финансист»**, added to every role list above.
- **Not** added to `ALL_STAFF`: the finance role reads no patient tables. It is added only to
  the read lists of `users` and `role_permissions` (what the shell reads at start) and to any
  reference table a Финансы screen proves to need (a test logs in as finance, opens every
  Финансы tab and the reports hub, and expects no 403; another test expects 403 on patients,
  visits, lab_results, vitals, prescriptions, patient_conditions). The reports it gets
  («Отчёты») show patient name, card number (MRN) and phone where the cashier sees them:
  invoices and debts, the «Зарплата врачей» detail (`doctor_salary_detail`), the referral detail
  (`referral_detail`) and the revenue lines (`total_revenue`) (owner's decision, 2026-12-24).
  Medical data and the patient and visit listings stay closed: the old table-listing kinds of
  `run_report` (`visits`, `patients`, `payments`, `invoices`, `services`, `stock_movements`)
  answer only a caller who can read every table they list through `/api/db`.
- Migration seeds its `role_permissions` row with `INSERT OR IGNORE`: sections `reports-hub`,
  levels `reports-hub: viewer` (the reports it may open). «Финансы» and «Дашборд» are not
  sections (below).
- `FIN_ROLES = ['admin', 'finance']`. Every finance RPC checks `hasAnyRole(user, FIN_ROLES)`.
- **«Финансы» and «Дашборд» are fixed role rules**, the same on server and client, counting
  primary **and** extra roles:
  - Server: `dashboardForUser` refuses (403, «Раздел «Дашборд» вам не выдан.») unless
    `hasAnyRole(user, FIN_ROLES)`. The money tiles stay tied to `reports-hub`.
  - Client: one helper `hasFinRole(user)` (role or extra_roles in admin/finance).
    `isModuleAllowed('dashboard')` and `isModuleAllowed('finance')` use it and nothing else.
    The doctor fallback no longer lists `dashboard`. Everyone else lands on their first allowed
    page (`firstAllowedView`, unchanged). The registrar's «Мой дашборд» tab follows the rule.
  - Neither is in `NAV_MODULES`, so Settings → Роли offers neither (055.test.js gets explicit
    exceptions for both NAV ids).
  - Migration removes `dashboard` from `sections` and from `levels` of every role row except
    admin, guarded by `json_valid(permissions)`, with `json_set` on `$.sections` /
    `json_remove` on `$.levels.dashboard` so other keys (`patient_tabs`, …) are kept. A row
    whose JSON is not valid is left as it is (the server already treats it as no access).
- A new sidebar module **«Финансы»** (NAV id `finance`, section Analytics). In step 1 it holds
  only «Курс доллара»; step 2 adds the money tabs, step 3 the reports.

### 2. The rate in the cashier window (FX_DESK_V1) — step 1

- A **«Курс доллара»** button in the cashier banner (next to «X-отчёт»), and the same window as
  a tab of «Финансы».
- The window: today's rate (as now) and a **month table**: every day of the month up to today,
  newest first. Columns «Дата», «Покупка», «Продажа», «Источник». A day without its own row
  shows the carried rate in grey with «перенесён с DD.MM». Arrows ‹ › page by month; › stops at
  the current month; ‹ stops at the month of the first rate.
- New RPC `fx_rates_month({month:'YYYY-MM'})` for admin, finance and cashier (`hasAnyRole`).
  Returns `{month, days:[{day, buy, sell, source, carried_from|null, saved_by_name|null}], prev_month|null,
  next_month|null, today, settings:{auto_fetch,last_try_at,last_error}}`. A month after the
  current one, or not `YYYY-MM`, is refused (400). Days come from `server/services/domain/day.js`.
- Editing (date + «Курс покупки» + «Сохранить курс», «Обновить сейчас», the OFB checkbox) is
  shown only to admin and finance. `fx_rate_set`, `fx_fetch_now`, `fx_settings_save`,
  `fx_rates_list` allow `hasAnyRole(user, FIN_ROLES)` (today: admin only). `fx_rate_for` stays
  open to any logged-in user.
- The Settings item «Курс доллара» is removed. `fx-settings.js` becomes `fx-window.js`
  (shared by the cashier banner and «Финансы»).
- Money never depends on a rate that can be edited later: every entry, payout and confirmed
  payroll month **stores the rate it used** (§6, §7). Editing a past rate changes only
  converted views.

### 3. Money places and статьи (FIN_LEDGER_V1) — step 2

**Places** are fixed: `cash` «Касса», `card` «Карта», `bank` «Банк». Касса is all the clinic's
cash, the cashiers' tills included; it holds сум and $. Карта and Банк hold сум only. Balance of
a place = sum of its live entries (in − out) per currency.

**Start:** the finance manager sets a **start date** and the opening balances (Касса сум,
Касса $, Карта, Банк) on «Остатки», as at the start of that day. The cashiers' tills must be
empty on the start date: choose a start date after a day when the tills were handed over, and
do not count till cash in the openings. Money still in a till comes in as surplus (излишек) at
that shift's first reconciliation (§5), so counting it in the openings too would count it twice.
The screen says the same under the start date.
Each opening is an entry `kind='opening'` dated the start date. Saving openings again voids the
previous ones. The start date can be changed only while there are no entries other than
openings and no confirmed shifts. No entry may be dated before the start date or after today.
«Остатки» always shows next to the balances how many shifts are not yet reconciled and their
expected amounts, because their money is not in the balances yet.

**Статьи** (`fin_categories`): one editable list. Each статья has a name, a **report line**,
an active flag and two ticks «в кассе: внести» / «в кассе: изъять» (shown in the cashier's
«Статья» list). A статья has no direction: an «in» on an expense line reduces that expense (a
refund); an «out» on an income line reduces that income.

Report lines: `other_income` (Прочие операционные доходы), `vat` (НДС), `cost`
(Себестоимость), `admin` (Административные расходы), `finance` (Финансовые расходы),
`profit_tax` (Налог на прибыль), `none` (only in cash flow: capital, dividends, deposits,
transfers).

Seeded from the owner's sheet:

| Статья | Line | Till |
|---|---|---|
| Пополнение уставного фонда, Дивиденды к выплате | none | — |
| Аренда помещения (фотограф), Аренда помещения (косметолог), Спонсорская помощь, Продажа ТМЦ / имущества, Поступление от партнёра, Прочие поступления | other_income | in: all six |
| Торговая выручка, Перечисление (приход) — seeded **inactive**, with the note «Оплаты пациентов EasyMed записывает сам — не вводите их здесь» | other_income | — |
| НДС | vat | — |
| Расходные материалы (специалисты) | cost | — |
| НДФЛ, ЕСП, ИНПС, Коммунальные услуги, Аренда, Услуги связи, Питание, Благоустройство здания, Хозяйственные товары, Услуги кассовых аппаратов, Отдел продаж, Канцтовары, Реклама, Прочие расходы, Медицинские расходники, Ремонт техники, Услуги косметолога, Анализ лабораторный, Бухгалтерские услуги, Транспорт | admin | out: Хозяйственные товары, Медицинские расходники, Коммунальные услуги, Аренда, Транспорт, Канцтовары, Прочие расходы |
| Услуги банка, Услуги Click, Налог на дивиденды | finance | — |

The sheet's «Возврат аванса пациента» is not seeded: deposits are refunded in «Депозиты», which
returns the money and lowers the patient's wallet together, and those refunds post by themselves
(§5). A manual статья would pay the money out but leave the wallet spendable.

System статьи (`system_code`, cannot be deleted or deactivated; name editable):

| Code | Name | Line | Use |
|---|---|---|---|
| patient_payments | Оплаты пациентов | none | shift postings (revenue itself is computed from payments, §8) |
| patient_deposits | Депозиты пациентов | none | shift postings |
| cash_over_short | Недостача / излишек кассы | admin | shift reconciliation |
| noncash_diff | Расхождение по безналу | finance | shift reconciliation |
| payout_advance | Аванс | admin | salary payouts |
| payout_salary | Заработная плата | admin | salary payouts |
| payout_bonus | Поощрение | admin | salary payouts |
| till_collection | Инкассация | none, **internal** | till «Изъять» |
| till_treasury | Трансфер в казначейство | none, **internal** | till «Изъять» |
| till_change | Размен из казначейства | none, **internal** | till «Внести» |
| till_return | Возврат подотчётных средств | none | till «Внести» |

**Internal** статьи move cash between a till and the rest of Касса. They never become entries,
are never expenses or income, and are shown in «Отчёт кассира» on their own row (§9). Cash taken
by «Инкассация» reaches Банк when the bank credits it: the finance manager enters a transfer
Касса → Банк (§4).

**Till статьи:** `cash_move` takes `category_id` (active, ticked for that side). The server also
stores `article` = its name (the previous version reads `article`). A cached old screen that
sends only `article` is accepted: the text is mapped as below. The legacy deposit refund in
`refundDeposit` writes `category_id` = Депозиты пациентов.

One shared function, `tillCategoryFor(article, kind)` (`server/services/finance/till-map.js`),
maps an old article text to a статья. The migration backfills `cash_movements.category_id`
with the same mapping written as SQL, and every reader resolves a row whose `category_id` is
NULL (a row written by the previous version after a rollback) through the function. A test
checks that the SQL and the function agree on every listed text.

| Old article | Статья |
|---|---|
| Хозяйственные расходы | Хозяйственные товары |
| Закуп медикаментов | Медицинские расходники |
| Коммунальные платежи | Коммунальные услуги |
| Канцелярия | Канцтовары |
| Зарплата / аванс | Заработная плата (no employee) |
| Аренда помещений (in) | Прочие поступления |
| starts with «Возврат депозита» or «Депозит» | Депозиты пациентов |
| the same name as a статья (Аренда, Транспорт, Инкассация, Трансфер в казначейство, Спонсорская помощь, Продажа ТМЦ / имущества, Поступление от партнёра, Возврат подотчётных средств) | that статья |
| Прочее, and anything else | Прочие расходы (out) / Прочие поступления (in) |

«Зарплата / аванс» leaves the till list: salaries are paid in «Финансы».

### 4. Operations (FIN_LEDGER_V1) — step 2

Every money event is a row in **`fin_entries`**; nothing is ever deleted. A mistake is
**voided** («Отменить», with a reason) and entered again. Fields: `day`, `account`,
`currency`, `direction` (in/out), `amount` (> 0; сум up to 2 decimals, $ whole), `rate`, `kind`,
`category_id`, counterparty (`employee_id`, `supplier_id` or free text), `note`,
`transfer_id`, `shift_id`, `payroll_month`, `created_by`, `created_at`, `voided_at`,
`voided_by`, `void_reason`.

`rate` = the сум per $ used for this entry: filled from `rateFor(day)` when the entry is made
(the form shows it and allows a change). It is **required** for $ entries, сум ↔ $ transfers
and payouts in a currency other than the employee's salary currency; elsewhere it is stored
when a rate exists.

| Kind | Made by | Rules |
|---|---|---|
| opening | «Остатки» | §3 |
| income / expense | «+ Приход» / «+ Расход» | any non-system, active статья; $ only with Касса |
| transfer | «⇄ Перевод» | two entries sharing `transfer_id`, voided together. Between any two places in сум (Касса → Банк for инкассация, Карта → Касса for обналичка, Банк ↔ Карта): one amount. Сум ↔ $ inside Касса (Обмен валют): both amounts typed; the exchange difference is in §6 |
| payout | «Зарплата» | §7; статья one of the payout_* system статьи; Касса or Карта |
| shift | reconciliation | §5; voided only by reconciling the shift again |

A place may go negative; the window warns before saving («Остаток станет отрицательным»), the
server does not refuse (entries can be typed out of order).

### 5. Shift reconciliation (FIN_SHIFT_V1) — step 2

**Business day** of a shift = the local day of `opened_at` (`localDate`, `domain/day.js`).
Each cashier has their own till (one shift at a time per cashier, as today).

**Closing.**
- Every close path writes `recon_status = 'pending'`: the midnight auto-close, `close_cash_shift`
  and the finance close below. Auto-close still writes `counted_amount = expected_amount`
  (the previous version reads it).
- A closed shift whose `recon_status` is NULL (closed by the previous version, e.g. after a
  rollback) counts as pending.
- `cash_move` and `shift_report` first run the stale-shift auto-close for the caller, then use
  the caller's open shift, opening one (`ensureOpenShift`) if there is none. They no longer
  refuse with «Нет открытой смены». The payment paths do the same.

**«Финансы → Сверка смен»** lists every shift of business day ≥ the start date: cashier, day,
expected сум / $ / card / acquiring / transfer, status («Открыта», «Ожидает сверки»,
«Сверена», «Пустая»), who confirmed. A closed shift with no payments and no movements is
confirmed automatically: counted = opening float, nothing posted, its float carried on
(«Пустая»).

**The count is done with the cashier present, at the end of their day.**
- On an open shift: **«Закрыть и сверить»** closes it and reconciles it in one step (one
  transaction). The cashier's next action opens a new shift.
- On a pending shift (auto-closed at midnight): **«Сверить»**. If that cashier already has
  cash in a newer shift, the window shows it in red («В новой смене уже принято наличными: …
  — посчитайте кассу без этих денег») because it is in the same till.
- The window shows the expected amounts (`drawerFor` and the payment totals by method) and
  fields: **counted** сум and $, **confirmed** card, acquiring and transfer (pre-filled with
  expected; the gross amounts patients paid, bank fees are entered as an expense under «Услуги
  банка» / «Услуги Click»), **«Оставить в кассе на размен»** (сум, default 0) and a note.
  Differences show live. Dollars are always handed over: no $ is left in the till.
- **Confirm** (one transaction): saves `counted_amount`, `counted_usd`, `over_short`,
  `over_short_usd`, `card_amount`, `acquiring_amount`, `transfer_amount`, `carry_uzs`,
  `reconciled_by`, `reconciled_at`, `recon_note`, `recon_status='confirmed'`; voids the shift's
  earlier entries (a second confirm corrects the first) and posts, all dated the business day:

| Entries | Place, currency | Статья |
|---|---|---|
| cash payments − сум change for dollars, on service invoices (net; negative → out) | Касса сум | Оплаты пациентов |
| dollars received on service invoices | Касса $ | Оплаты пациентов |
| card / acquiring + transfer payments on service invoices | Карта / Банк | Оплаты пациентов |
| the same four for deposit invoices (`patient_deposits.invoice_id`, or `invoice_number` of a deposit) | as above | Депозиты пациентов |
| each non-internal till movement | Касса, its currency | its статья (NULL `category_id`: `tillCategoryFor`) |
| counted − expected, сум and $ | Касса | Недостача / излишек кассы (in = surplus) |
| confirmed − expected for card, acquiring, transfer | Карта / Банк | Расхождение по безналу |

  Wallet payments post nothing (no new money). Every $ entry stores the rate of the business day.
- **Leftover in the till:** `carry_uzs` becomes the `opening_float` of the same cashier's next
  shift: set at once if that shift is already open and not confirmed, otherwise set by
  `ensureOpenShift` when it opens (it takes `carry_uzs` of the cashier's latest confirmed shift
  not yet carried, and records `carried_to_shift_id`). A re-confirm that changes the leftover
  is refused when the next shift is already confirmed («Следующая смена уже сверена: остаток
  менять нельзя.»).
- **Identity (tested):** the posted Касса сум of a shift = counted сум − opening float +
  internal «Изъять» сум − internal «Внести» сум; the same for $ (no float). The posted Карта =
  confirmed card; Банк = confirmed acquiring + transfer. Over consecutive shifts of a cashier
  that keep money in the till, Касса grows by exactly the money taken (no double counting).
- A closed shift never changes afterwards: new payments, refunds and movements always go to the
  recorder's open shift.

### 6. Rates and conversions

- The rate everywhere is the OFB **buy** rate of `fx_rates` (`rateFor(day)`), as for dollar
  payments.
- Money uses **stored** rates: an entry's `rate`, a payment's `fx_rate` for usd payments, a
  confirmed payroll month's `rate`. Only items with no stored rate (сум payments, сум entries
  made without a rate) convert at `rateFor(day)` in a $ view. A missing rate leaves the item out
  of the converted total and the report says so («Без курса: …»), as «Касса за месяц» does.
- **Курсовые разницы** (computed, never typed), for each live сум ↔ $ transfer with its stored
  rate: buying $ (сум out, $ in): `сум out − $ in × rate`; selling $ ($ out, сум in):
  `$ out × rate − сум in`. Positive = loss. Shown under «Финансовые расходы» (a gain lowers
  them). In a $ view the same amount ÷ rate.
- A dollar payment taken at the cashier's rate is revenue at its сум value; its difference to
  the OFB rate is not shown separately. Revaluation of balances when the rate moves is not in
  this version.

### 7. Salaries (PAYROLL_V1) — step 2

- **Terms** of an employee: `salary_type`, `salary_fixed`, new `salary_currency` ('UZS'|'USD',
  default 'UZS'), `salary_percent`, `kpi_links`. Edited in two places:
  - the employee card («Сотрудники», admin): new select **«Валюта оклада»** next to
    «Оклад» (the label loses «(сум)»); `/api/users` validates `salary_currency` and starts
    accepting `kpi_links`;
  - «Финансы → Зарплата → Условия» (admin, finance): the same five fields only, through the RPC
    `payroll_terms_set` (the rest of the employee card stays admin-only).
  - `salary_currency` joins the `users` projection next to `salary_fixed`; the doctor's cabinet
    shows the оклад in that currency.
- **«Финансы → Зарплата»**, one month at a time (‹ ›):
  - **«Заполнить»** creates or refreshes the month's draft lines for every active employee with
    a `salary_type`, and for anyone (active or not) with fees, KPI or payouts that month. Each
    automatic part is shown in its own column:
    - **Оклад**: `salary_fixed` (salary currency) when the type is fixed or fix_plus_kpi;
    - **Услуги**: `doctorSalaryDetail(id, month).total` (сум), by the cabinet's rule:
      percentage or unset → always; fix_plus_kpi → when a service KPI is ticked; fixed → never;
    - **KPI продаж**: `kpi_amount` from `salesKpiReport` for the month (сум);
    - **Премия**, **Удержание**, note: typed by the finance manager; kept on refresh.
  - **Начислено** (salary currency) = Оклад + Услуги + KPI продаж (for a $ salary: ÷ the month's
    rate = `rateFor` of the last day of the month, or today for the current month) + Премия −
    Удержание. A $ salary with сум parts and no rate shows «нет курса» instead of a number.
  - **Выплачено** = payouts with that `payroll_month`, in the salary currency; a payout in the
    other currency converts at its stored `rate`. **Осталось** = Начислено − Выплачено.
  - **«Подтвердить месяц»** (admin, finance) stores each line's amounts and the month's rate and
    locks the lines; refused while any line shows «нет курса». **«Открыть снова»** unlocks.
    Payouts are allowed in either state. «Заполнить» on a confirmed month is refused.
  - **«+ Выплата»**: employee, month (default current), type Аванс / Заработная плата /
    Поощрение, from Касса or Карта, сум or $ (Касса only), amount, rate (shown when needed),
    date, note → a `payout` entry.
- In the financial result, salaries are what was **paid** in the period (cash basis), under the
  payout статья's report line.

### 8. Finance reports (FIN_REPORTS_V1) — step 3

In «Финансы → Отчёты», for admin and finance, period picker and сум | $ switch, the same table
and Excel export as «Отчёты». One RPC `fin_report({kind, from, to, unit})` returning
`{columns, rows, total, notes}`.

| Kind | Rows × columns |
|---|---|
| cashflow «Движение денег» | статья × (Касса сум, Касса $, Карта, Банк) × (приход, расход); transfers as their own rows |
| balances «Остатки» | place-currency × (на начало, приход, расход, на конец); total in сум and $ at the closing day's rate |
| expenses «Затраты» | report line → статья × (Касса, Карта, Банк, итого) |
| pnl «Финансовый результат» | below |
| payroll «Зарплата» | employee × (валюта, начислено, выплачено, осталось) for one month |
| shifts «Сверка смен» | shift × (кассир, день, ожидалось / посчитано сум и $, разница, безнал, статус, кто сверил) |

**Финансовый результат** (period, сум or $):

```
Поступления от пациентов    = the revenue rule of today (DEPOSIT_REVENUE_V1): every payment
                              except wallet, deposit invoices included, refunds negative,
                              by the local day of paid_at — one shared SQL rule, the same
                              number as the dashboard and «Отчёты» for the same days
Прочие операционные доходы  = other_income статьи (in − out)
НДС                         = vat статьи (out − in)
Чистая выручка              = Поступления от пациентов + Прочие доходы − НДС
Себестоимость               = cost статьи
Валовая прибыль             = Чистая выручка − Себестоимость
Административные расходы    = admin статьи (salaries, payroll taxes, rent, over/short, …)
Прибыль от основной деят.   = Валовая прибыль − Административные
Финансовые расходы          = finance статьи + Курсовые разницы
Прибыль до налогообложения  = Прибыль от основной − Финансовые
Налог на прибыль            = profit_tax статьи
Чистая прибыль              = Прибыль до налогообложения − Налог на прибыль
```

Expense lines are out − in. Patient money comes from payments and is always complete; till
expenses, till income and over/short enter only when a shift is confirmed. The report names
the shifts of the period that are not confirmed yet.

### 9. «Отчёт кассира» and «Касса за месяц» — step 2

«Расход» no longer includes internal «Изъять» (Инкассация, Трансфер в казначейство). They get
their own row «Сдано (инкассация, казначейство)», and internal «Внести» (Размен из
казначейства) its own row «Получено на размен». The «итого в кассе» row keeps its meaning (what
is left in the till): приход − расход − сдано + получено на размен.

## Data changes

- `115_finance_role.sql` (step 1): `INSERT OR IGNORE` the finance `role_permissions` row;
  remove `dashboard` from every other role row (§1).
- `116_finance_ledger.sql` (step 2): tables `fin_settings` (id=1, start_day), `fin_categories`
  (+ seed), `fin_entries` (CHECKs on account, currency, `currency='UZS' OR account='cash'`,
  direction, `amount > 0`, kind; indexes on day, (account,currency,day), shift_id,
  (employee_id,payroll_month), transfer_id), `payroll_months` (month PK, status, rate,
  filled_at, confirmed_by, confirmed_at), `payroll_lines` (month, employee_id, currency,
  fixed_amount, service_fees_uzs, sales_kpi_uzs, bonus, deduction, owed, note;
  UNIQUE(month, employee_id)); `cash_movements.category_id` (+ backfill §3);
  `users.salary_currency TEXT NOT NULL DEFAULT 'UZS'`.
- `117_shift_recon.sql` (step 2): `cash_shifts` gains `recon_status`, `counted_usd`,
  `over_short_usd`, `card_amount`, `acquiring_amount`, `transfer_amount`, `carry_uzs REAL NOT
  NULL DEFAULT 0`, `carried_to_shift_id`, `reconciled_by`, `reconciled_at`, `recon_note TEXT
  NOT NULL DEFAULT ''`. Existing closed shifts keep `recon_status` NULL (listed only from the
  start date on, which is after them).

All additive: the previous version keeps working on the database (docs/RELEASING.md §3). It
reads `opening_float` (a carried leftover is an ordinary float to it), `counted_amount` and
`article`, which stay filled. The new tables are RPC-only and are **not** registered in
`schema-registry.js` (like `fx_rates`), so `/api/db` cannot reach them.

## Files (main ones)

- Server: `server/services/roles.js`, `server/db/schema-registry.js`,
  `server/services/rpc/report-access.js`, `rpc/fx-rates.js`, new `rpc/finance.js` (places,
  статьи, entries, balances), new `services/finance/till-map.js`, new `rpc/payroll.js`, new
  `rpc/finance-shifts.js`, new `rpc/finance-reports.js`, `rpc/cashier.js` (close status,
  carry-over, `cash_move` статья, open-shift helper), `rpc/cashier-report.js` and
  `rpc/cashier-monthly.js` (internal статьи), `rpc/deposits.js` (legacy refund статья),
  `rpc/index.js`, `server/routes/users.js`.
- Browser: `public/js/admin.js` (NAV, CRUMBS, routing, doctor fallback),
  `public/js/admin/permissions.js`, `views/employees.js`, `views/consultation.js` (оклад
  currency), `views/settings-hub.js`, `views/section-import-export.js`, `views/dashboard.js`,
  `views/cashier-desk.js`, new `views/fx-window.js` (replaces `fx-settings.js`), new
  `views/finance.js` (hub) and `finance-ops.js`, `finance-payroll.js`, `finance-shifts.js`,
  `finance-reports.js`, `public/js/admin/i18n-strings.js`, `public/js/admin/i18n.js`.

## When something goes wrong

| Case | Behaviour |
|---|---|
| A role without admin/finance calls a finance RPC | 403 «Раздел «Финансы» вам не выдан.» |
| Entry before the start date, in the future, $ outside Касса, fractional $, amount ≤ 0, inactive or system статья, required rate missing | 400 with the reason in Russian |
| Any ledger or reconciliation action before a start date is set | 400 «Сначала задайте дату начала на вкладке «Остатки».» |
| Void of a shift entry | 400 «Исправьте сверку смены.» |
| «Сверить» on an open shift | 400 «Сначала закройте смену.» (the window offers «Закрыть и сверить») |
| Second confirm of a shift | earlier entries voided, new ones posted, in one transaction |
| Re-confirm changing the leftover after the next shift is confirmed | 400 «Следующая смена уже сверена: остаток менять нельзя.» |
| No rate for a day | converted totals leave the item out and the report names it |
| Payroll «Заполнить» on a confirmed month | 400 «Месяц подтверждён — откройте его снова.» |
| Payroll confirm with «нет курса» | 400 «Нет курса доллара за месяц.» |
| Malformed `permissions` JSON in a role row (migration 115) | row left unchanged; migration does not fail |

## Tests

Every rule above has a server test (RPC called directly with an in-memory migrated DB), written
first and seen failing. In particular:

- **Role and access:**
  - finance in every role list (pattern `fund-role.test.js`);
  - dashboard 403 for every other seeded role, allowed for admin and finance as primary and as
    extra role;
  - client rule counts extra roles;
  - finance gets 403 from `/api/db` on the patient tables and on every fin table;
  - migration 115 on a fresh DB and on an upgraded DB with custom rows, malformed JSON and
    `patient_tabs` kept;
  - NAV/permission tests (055) updated.
- **Rate:** `fx_rates_month` days, carried days, paging bounds, role matrix.
- **Ledger:**
  - every validation; balances; transfer pair voided together;
  - exchange difference both ways, with the stored rate unaffected by a later rate edit;
  - till статья mapping: SQL backfill = `tillCategoryFor` on every text;
  - a NULL-category legacy «Инкассация» row is not an expense;
  - `cash_move` with a bare `article`;
  - cashier report and «Касса за месяц» rows for internal статьи.
- **Payroll:**
  - fill for each salary type: fixed, percentage, fix_plus_kpi with and without a service KPI;
  - fees via `doctorSalaryDetail`, sales KPI via `salesKpiReport`;
  - an employee deactivated mid-month with fees; bonus and deduction kept on refresh;
  - owed, paid and left with mixed currencies; «нет курса»; confirm stores the rate;
  - a rate edit after confirm changes nothing; reopen; payouts;
  - `payroll_terms_set` limited to the five fields.
- **Reconciliation:**
  - the identity in §5 on shifts mixing cash, dollars with change, a dollar leftover on deposit
    in the same shift as dollar change, refunds (also of a dollar deposit invoice), deposits,
    card, acquiring, transfer, wallet, internal and normal movements;
  - a till leftover carried over several shifts, with no double counting;
  - re-confirm voids and reposts; closed-shift immutability; empty shifts;
  - shifts closed by `close_cash_shift`, by the auto-close, and by the previous version (NULL
    status) all listed;
  - after «Закрыть и сверить», `cash_move`, `shift_report` and a payment open a new shift;
  - a `cash_move` after midnight lands in a new shift.
- **Previous version on the migrated DB:** its auto-close, `cash_move` (article only), user
  save and shift report still work.
- **Reports:** each kind on a small known dataset, сум and $, missing-rate notes, Excel columns;
  «Поступления от пациентов» equals the dashboard and «Отчёты» revenue for the same days.
- **Client:** source tests for wiring and role gates; i18n tests (en + uz for every new string);
  import-tag test updated for `fx-window.js`.
- After each step: full `npm test`, the CI-like run (UTC, English locale), and a browser check
  on a scratch server with fake data.

## Fixes included

- «Отчёт кассира» / «Касса за месяц» stop counting «Инкассация» and «Трансфер в
  казначейство» as expenses (step 2).
- Shifts are really counted, with a till leftover carried to the next shift, instead of
  `counted = expected` (step 2).
- `cash_move` / `shift_report` no longer fail with «Нет открытой смены», and a movement after
  midnight no longer lands in yesterday's shift (step 2).
- `/api/users` accepts `kpi_links` (step 2).
- Settings «Зарплата врачей» → «Все врачи» cannot save: `services.default_doctor_percent` does
  not exist on the server (step 2: investigate, then fix with a test).

## Found, not changed in this version

- Every staff member can read every employee's `salary_*` fields through `/api/db users`
  (the doctor's cabinet reads them). Closing it needs a per-row rule in the registry: to be
  decided with the owner separately.

## Not in this version

- Revaluation of balances when the rate moves (only exchange differences, §6).
- Supplier debts and linking purchases («Закупки») to expenses.
- Fixed monthly accruals (rent, salaries by accrual).
- Locking past periods.
- Several bank or card accounts; shared tills between cashiers.

## Build order

1. FIN_ROLE_V1 + FX_DESK_V1 → release 1.2.0.
2. FIN_LEDGER_V1 + PAYROLL_V1 + FIN_SHIFT_V1 → 1.3.0 (together: the balances are right only
   once shifts post, and no shift from the start date on may be missed).
3. FIN_REPORTS_V1 → 1.4.0.

The user guide «EasyMed Chilla: dollar payments — how to use» is updated after steps 1 and 2
(the rate's new place; the end of the day).

## Review log

An independent review (2026-12-24) found, and this revision fixes:
- shifts closed between the start date and reconciliation never posted;
- cash left in a till overnight counted twice;
- revenue defined against the system's existing rule;
- legacy movement rows posted as «Прочие»;
- an undefined counting procedure;
- ambiguous gating of «Финансы» and «Дашборд»;
- finance reaching clinical tables;
- pay rules that differed from the doctor's cabinet;
- money depending on editable rates;
- seeded статьи inviting double entry of patient revenue;
- smaller factual slips.
