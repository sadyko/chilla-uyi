# 1.3.2 — «Выдать зарплату» and Банк payouts

> For agentic workers: one implementer per task, in order; spec review then code-quality review after each.
> Work only in this worktree (`.claude/worktrees/salary-132`, branch `salary-132`, from main @ cb7acfd «Release 1.3.1»).

**Goal:** finance and admin pay one or several employees at once from «Финансы → Операции», and every payroll payout may also come from Банк.

**Owner's decisions (2026-12-24, binding):**
- «Выдать зарплату» button in «Операции»: one or several employees; Вид «Заработная плата» / «Аванс»; Способ «Касса, сум» / «Касса, $» / «Карта» / «Банк»; all or nothing.
- Payroll payouts may come from Банк too. Карта and Банк are сум only; dollars only from Касса.
- Премия (bonus) stays in «Зарплата» only.

**Source spec:** `C:\Users\user\Desktop\ailos-agentic system\30_BUILD\STAGES\EASYMED_REVIEW\SPEC_SALARY_DISPENSE.md` (read-only; do not commit there). Decisions below refine it and win where they differ.

**Test command** (SITE_PORT must be unset): `env -u SITE_PORT node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test <files>`; full suite `env -u SITE_PORT npm test` (≈3 min, 4864 tests at the start).

## Task 1 — server: Банк + one shared payout path + batch RPC

Files: `server/services/rpc/payroll.js`, `server/services/rpc/index.js`, `server/services/rpc/payroll.test.js`, `public/js/admin/i18n-strings.js`, `public/js/admin/__tests__/fin-payroll-strings.test.mjs` (and any test that pins the old message).

1. `payrollPayoutCreate` accepts account 'bank'. Message for any other account: «Зарплату выплачивают из Кассы, с Карты или из Банка.» (en "Salary is paid from the Cash desk, the Card or the Bank.", uz "Ish haqi Kassadan, Kartadan yoki Bankdan toʻlanadi."); the old key goes if nothing else uses it. Dollars from Карта/Банк stay refused (insertEntry: «Доллары бывают только в Кассе.»).
2. Move the body of `payrollPayoutCreate` (employee, month, type, account, currency, day, rate rule, insertEntry, payroll_log) into one internal function used by both the single and the batch RPC. No rule is copied.
3. New RPC `payroll_payouts_create` (requireFin, requireStart). Args: `{ type: 'salary'|'advance', account, currency, month, day, rate?, note?, rows: [{ employee_id, amount }], dry_run? }`.
   - 1..200 rows; the same employee twice → 400 naming the employee.
   - All rows in ONE transaction through the shared function; any refusal → nothing written, 400/404 whose message starts with the employee's full name: `«ФИО»: <reason>` (an unknown id: «Сотрудник не найден.» with the row number).
   - `dry_run: true`: run everything, then report like `fin_entry_create`'s dry run (same DryRun mechanism and shape: `negative` = out-accounts that end below zero) and roll back.
   - Result: `{ ids, month, count, total, currency }`.
   - 'bonus' is refused here (Премия only in «Зарплата»).
4. Tests (write them first, watch them fail): bank сум payout posts a Банк out-entry and lowers «Осталось»; bank+$ and card+$ refused; batch of 3 → 3 entries + 3 payroll_log rows; аванс before the month is filled; $ to a сум-оклад employee needs a rate; one bad row rolls back all (no entries, no log); duplicate employee refused; empty rows / >200 refused; bonus refused in batch; cashier and doctor get 403, anonymous 401; dry_run writes nothing and reports a negative Касса.

## Task 2 — client «Зарплата»: Банк + F5

Files: `public/js/admin/views/finance-payroll.js`, its tests, i18n.
1. «Откуда» offers Касса, Карта, Банк; Банк like Карта forces сум. Payouts table «Откуда» and the payroll report show «Банк».
2. F5: the «Курс» column/field shows a rate only when dollars are involved (payout in $ or the employee's salary currency is $); «История» shows deduction/bonus changes with their currency (e.g. «Удержание: 0 → $50» / «50 сум»).
3. en/uz for every new string; cache tags per `import-tags-fin2.test.mjs`.

## Task 3 — client «Операции»: «Выдать зарплату» window

Files: new `public/js/admin/views/finance-dispense.js` (keeps `finance-ops.js` small), `finance-ops.js` (button next to «⇄ Перевод»), tests, i18n.
- Fields: Вид (buttons) «Заработная плата» | «Аванс»; Способ (buttons) «Касса, сум» | «Касса, $» | «Карта» | «Банк»; Месяц (default current); Дата (default today, editable like other forms); Курс only when dollars are involved (prefilled with the day's rate, editable).
- Employee list with checkbox each, «Выбрать всех»; per row name, role, оклад + currency, «Осталось» if the month is filled, amount field. Use the data «Зарплата» already loads (existing RPCs); add a read RPC only if nothing fits.
- «Заработная плата» prefills «Осталось» in the payout currency: same currency as is; converted at the shown rate otherwise; to $ rounded DOWN to whole dollars; ≤ 0 → empty. «Аванс» starts empty; «Всем одинаково» fills every selected row.
- A selected row with an empty/zero amount blocks «Выдать». Footer: count and total in the payout currency.
- «Выдать»: button locked while sending; first `dry_run`; if `negative`, show the same warning text the other «Операции» forms show and ask again; then the real call; on success close, toast, refresh «Операции». Server refusals shown translated (SERVER_TEMPLATES in `i18n.js` if the message has a name in it).
- en/uz for everything; view test for selection, prefill and total.

## Task 4 — F3: no failed request on the first visit to «Операции»

Before a start date exists the view must not call `fin_entries_list` (it knows from `fin_settings_get`); the screen text stays as now. Test.

## Then
Full suite; an independent review of the whole diff against this plan; preview check; release only on the owner's yes.
