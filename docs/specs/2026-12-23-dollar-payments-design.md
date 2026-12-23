# Dollar payments, the bank rate and the monthly cashier report — design

**Date:** 2026-12-23
**Status:** direction approved by the owner on 2026-12-23. This spec is waiting for the owner's review.
**Tags:** `FX_RATE_V1` (the rate), `USD_PAY_V1` (paying in dollars), `CASHIER_MONTHLY_V1` (the monthly report)

## What the owner asked for

- A «Доллары» way to pay. The cashier types the dollars, for example $100, and the
  rate, which is filled in with today's bank rate and can be changed. EasyMed works
  out the сум value. If the dollars are worth more than the bill, the cashier
  chooses whether the extra is given back as change in сум or goes onto the
  patient's deposit.
- Dollars stay in the till as dollars and are kept apart from сум.
- Reports show сум and $. A new monthly cashier report shows money in (приход)
  and money out (расход) for each day.
- The rate is the dollar **buy** rate of Orient Finans Bank (ofb.uz), read once a
  day. On weekends and holidays the last known rate carries forward, as in the
  owner's spreadsheet «Курс OFB».

## What the cashier will see

1. In the pay window, a new button: **Доллары**. The cashier types `100` in
   «Сумма, $». «Курс» already shows `12 000`, with the hint «OFB на 23.12.2026».
   The window shows «= 1 200 000 сум».
2. If the bill is 1 100 000 сум, the window shows «Лишние 100 000 сум:» and two
   buttons, **Сдача сумами** and **На депозит пациента**. The cashier can't pay
   until one is chosen.
3. The receipt shows the сум paid, plus one line: «Получено $100 по курсу
   12 000 = 1 200 000 сум, сдача 100 000 сум» (or «… на депозит 100 000 сум»).
4. The shift bar shows what should be in the till: «В кассе: 3 400 000 сум · $300».
   «Изъять» and «Внести» have a сум | $ switch, so dollars taken out of the till
   are recorded as dollars.
5. In Reports, the cashier report has «$» and «Курс» columns. A new report,
   **Касса за месяц**, has one line per day.
6. In Settings, **Курс доллара** shows today's rate, the last 31 days, a button
   to fetch the rate now, and a way to enter a rate by hand.

## How it works today

The 2026-12-23 code survey found:

- Money is whole сум. Payment methods are cash, card, transfer, acquiring and
  wallet (`billing.js` `PAYMENT_METHODS`, `public/js/shared/payment-methods.js`).
- Overpaying is refused by the window and by the server. «Сдача» is only shown on
  screen and never stored.
- Shifts open by themselves and close by themselves at local midnight, with
  counted = expected (`SHIFT_AUTO_V2`, `cashier.js` `autoCloseStaleShifts`).
  **Nobody counts the till today, for сум either.**
- The cashier report (`cashier-report.js`) counts payments as income (all methods
  but wallet) and `cash_movements` of kind `out` as expense.
- No code knows about currencies.

## Decisions

### 1. The rate (FX_RATE_V1)

**Storage.** The table `fx_rates` holds one row per day and currency. Each row has
the bank's buy rate, its sell rate, and its source: `ofb` or `manual`.

**Which rate a day uses.** The rate for day D is the row with the latest day on
or before D, so weekends carry Friday's rate forward. If there is no row at all,
there is no rate and reports show «—».

**Reading the bank's page** (`server/services/fx/ofb.js`):
- One `GET https://ofb.uz/en/foreign-exchange-operations`.
- Timeout 15 s. It stops reading after 3 MB.
- No cookies, User-Agent `EasyMed`. It sends nothing about the clinic.

**Parsing** (`parseOfbPage(html)`, a pure function):
- The date comes from the text «Exchange rate DD.MM.YYYY».
- Buy and Sell come from the table row whose flag image has `alt="USD flag"`.
- On 23.12.2026 the page said: 23.12.2026, buy 12000, sell 12110.

**Checks before saving.** If any check fails, nothing is saved and only the
reason is written to `fx_settings.last_error`:
- 1 000 ≤ buy ≤ 100 000;
- sell ≥ buy, when sell is present;
- the page's date is not in the future and not more than 10 days old;
- if an earlier rate exists, the new buy is within ±15 % of it.

**Each rate is saved under the page's own date, not under today.** A rate
entered by hand for a day is never overwritten by the bank's page.

**When EasyMed reads the page** (`server/services/fx/rate-job.js`, built like
`telegram/daily-report-job.js`):
- `shouldTry` is a pure function, and the job checks it every 30 minutes.
- It tries when automatic fetching is on, the local time is 08:00–20:00, there is
  no rate for today yet, and the last try was at least 60 minutes ago.
- It also checks once, 10 s after the server starts.
- At most 12 requests a day. On a weekend the page still shows Friday, so the job
  keeps trying hourly. That costs little.

**Settings → «Курс доллара»** is for admins only. It has:
- today's rate, its source, and the last error;
- «Обновить сейчас»;
- the last 31 days;
- «Указать курс вручную» (a date and a buy rate);
- the switch «Получать курс с ofb.uz автоматически», on by default.

**RPCs** (`server/services/rpc/fx-rates.js`):

| RPC | Who may call it | What it does |
|---|---|---|
| `fx_rate_for {day?}` | admin, cashier, and anyone who sees reports | Returns `{day, buy, source, stale}`. `stale` = the rate is from an earlier day. |
| `fx_rates_list` | admin | The last 31 days of rates |
| `fx_rate_set {day, buy}` | admin | Enters a rate by hand |
| `fx_fetch_now` | admin | Reads the bank's page now |
| `fx_settings_save {auto_fetch}` | admin | Turns automatic fetching on or off |

**Network rule.** `CLAUDE.md` says no network except the updater. This adds one
more exception, approved by the owner on 2026-12-23: `server/services/fx/` reads
one public page of ofb.uz and sends nothing. The Settings switch turns it off.

### 2. Paying in dollars (USD_PAY_V1)

**The new method.** `usd` is shown as «Доллары» (en «Dollars», uz «Dollar»). It
counts as money in, like cash. It is added to:
- `billing.js` `PAYMENT_METHODS`;
- `payment-methods.js` `METHOD_RU`;
- the local lists in `cashier-desk.js`, `cashier-report.js` and `cashier.js`
  `paymentTotals`.

**Inputs:**
- Dollars are whole numbers only, because cash dollars come as notes; at most 100 000.
- The rate allows up to 2 decimals, with «,» or «.».
- value = `Math.round(usd × rate)`, in whole сум.

**Extra money** (the excess):
- excess = the tendered value − what's left to pay.
- Only dollars can create an excess, so the excess must be ≤ the dollar tender's
  value. Card + $100 on one bill works.
- At most one dollar tender per payment.

**The server never trusts a сум figure for dollars.** The dollar tender is
`{method:'usd', usd, rate, leftover}`, where `leftover` is `'change'` or
`'deposit'`, sent to `record_payment` or `record_payment_split`. The server works
out the value, the credited amount and the excess itself. It refuses (with a
Russian message):
- a bad dollar amount or rate;
- an excess with no `leftover`;
- `leftover:'deposit'` when the bill has no patient.

**Rows written,** in one transaction:

*Change in сум*
- One `payments` row: method `usd`, `amount` = сум credited to the bill,
  `usd_amount` = 100, `fx_rate` = 12000, `change_uzs` = the excess.

*Onto the deposit*
- One `payments` row on the bill: method `usd`, `amount` = credited,
  `usd_amount` = round2(credited ÷ rate), `fx_rate`.
- One deposit received for the excess. It goes through the same code as
  `acceptDeposit`: its DEP invoice, and a payment of method `usd`,
  `usd_amount` = the rest of the dollars, and `fx_rate`.
- The deposit note: «Остаток оплаты в $ по счёту №…».
- The part of `acceptDeposit` that writes the invoice, item and payment moves into
  one helper that both callers use.

*These always hold:*
- the `usd_amount` of the rows adds up exactly to the dollars received;
- credited + excess = value;
- the sum of payments = `invoices.paid_amount`, as it must already.

**Receipt.** `printFiscalCheck` gets the one extra line shown above. It is a
browser print, not a fiscal device.

### 3. The till

**Counting.** Shifts still open and close by themselves. This version adds no
counting at close: the till isn't counted today, in сум or $. The shift shows
what should be in the till in each currency.

**Сум in the till** = today's formula − the `change_uzs` of the shift's dollar
payments. Today `cashier.js` repeats that formula in 5 places. They become one
helper, so the change is subtracted everywhere at once.

**$ in the till** = the shift's `usd_amount` of method `usd` + `in` movements in
USD − `out` movements in USD.

**Where it shows:**
- the shift bar, the X-report and «Внутренний отчёт»: «В кассе: … сум · $…»;
- the head cashier's view: a $ column.

**Movements.** `cash_movements.currency` is `UZS` (the default) or `USD`. For USD
the amount is in dollars. «Изъять $» can't take more dollars than the till holds,
the same rule as for сум.

**At auto-close** the shift also stores `cash_shifts.expected_usd`.

### 4. Refunds

- Money that came in as dollars goes back in **сум** from the till. The refund
  row's method is `cash`, tagged `REFUND#id` as today.
- How much can be refunded doesn't change: the сум credited.
- The same holds for refunding a deposit that was paid in dollars.
- Why: you can't hand back cents, and after change was given, a refund in dollars
  is unclear.

### 5. Cashier report

**Income rows.** Dollar payments show «Доллары» as the method and fill two new
columns, «$» and «Курс». Rows in сум leave them empty.

**Expense rows.** $ movements show «$». Their сум value uses that day's bank rate,
which goes in «Курс». With no rate known, the сум value is 0 and «Курс» says
«нет курса».

**Tiles:**
- Приход, сум
- в т.ч. $
- Расход, сум
- в т.ч. $
- Итого, сум

The Excel download includes the new columns.

### 6. Monthly report «Касса за месяц» (CASHIER_MONTHLY_V1)

**Where it lives.** It is a new `REPORT_DEFS` entry, `cashier_month`, using the
RPC `cashier_monthly {month:'YYYY-MM', branch_ids}` under `reportGuard`. The
month defaults to the current one. The branch filter works as in other reports.

**Rows.** One line per day of the month, up to today for the current month,
then «Итого»:

| Дата | Курс | Приход, сум | в т.ч. $ | Расход, сум | в т.ч. $ | Итог, сум | Итог в $ |
|---|---|---|---|---|---|---|---|
| 01.12 | 12 000 | 24 300 000 | $300 | 1 200 000 | — | 23 100 000 | $1 925.00 |

**What the columns mean:**
- **Курс** is that day's bank buy rate, carried forward. It is marked «вручную»
  when entered by hand, and shows «—» when there is none.
- **Приход, Расход and Итог in сум** are exactly what the cashier report gives for
  that one day. They come from the same queries, grouped by local day.
- **в т.ч. $** is the dollars.
- **Итог в $** = Итог сум ÷ Курс, with 2 decimals. It shows «—» with no rate.

**The «Итого» row** adds up every column. «Итог в $» is the sum of the days, each
converted at its own rate. «Курс» is left empty.

**A test checks the totals.** For any month, the days add up to `cashierReport`
for the same dates.

The report can be downloaded as Excel.

### 7. Telegram daily report

The methods list gets «Доллары: 1 200 000 сум ($100)».

## Data changes: migration `114_usd_payments.sql`

```sql
ALTER TABLE payments ADD COLUMN usd_amount REAL;                 -- dollars, method 'usd' only
ALTER TABLE payments ADD COLUMN fx_rate REAL;                    -- сум per $1 used for this payment
ALTER TABLE payments ADD COLUMN change_uzs REAL NOT NULL DEFAULT 0;
ALTER TABLE cash_movements ADD COLUMN currency TEXT NOT NULL DEFAULT 'UZS';
ALTER TABLE cash_shifts ADD COLUMN expected_usd REAL;
CREATE TABLE fx_rates (
  day      TEXT NOT NULL,                  -- 'YYYY-MM-DD', the date the bank's page states
  currency TEXT NOT NULL DEFAULT 'USD',
  buy      REAL NOT NULL,
  sell     REAL,
  source   TEXT NOT NULL CHECK (source IN ('ofb','manual')),
  saved_at TEXT NOT NULL DEFAULT (datetime('now')),
  saved_by INTEGER,
  PRIMARY KEY (day, currency)
);
CREATE TABLE fx_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  auto_fetch  INTEGER NOT NULL DEFAULT 1,
  last_try_at TEXT,
  last_error  TEXT NOT NULL DEFAULT ''
);
INSERT INTO fx_settings (id) VALUES (1);
```

These follow the rules in `docs/RELEASING.md`: only additions, and every new
column allows NULL or has a default.

The registry (`schema-registry.js`) can read the new columns. `fx_rates` and
`fx_settings` are NOT in the registry. They are read only through their RPCs
(`fx_rate_for` for any logged-in user, `fx_rates_list` for admins only) and
change only through the RPCs.

## Files

**New**
- `public/js/shared/fx.js`: pure helpers used by both the server and the screens.
  - `parseRate`
  - `usdValue`
  - `splitDollarTender({usd, rate, due})` → `{value, credited, excess, usdToBill, usdToDeposit}`
  - `formatUsd`
- `server/services/fx/ofb.js`: reads the bank's page (`parseOfbPage`) and fetches
  it (`fetchOfbRate`, with `fetchImpl` swappable for tests).
- `server/services/fx/rate-job.js`: the timer and `shouldTry`.
- `server/services/rpc/fx-rates.js`
- `server/services/rpc/cashier-monthly.js`
- `server/db/migrations/114_usd_payments.sql` and `114.test.js`
- `public/js/admin/views/fx-settings.js`: the Settings page.

**Changed**
- `billing.js`, `deposits.js` (the shared deposit helper, сум refunds), `cashier.js`
  (one сум till formula, $ totals, movement currency, `expected_usd`) and
  `cashier-report.js`
- `rpc/index.js`, `schema-registry.js`, and `server/index.js` (start and stop the job)
- `payment-methods.js`, `cashier-desk.js` (pay window, shift bar, X-report,
  movements, receipt line), `reports-hub.js` (cashier columns, the monthly
  report), the settings hub entry, `i18n-strings.js` (ru/en/uz) and
  `telegram/daily-report.js`
- `CLAUDE.md` (the network exception)

## When something goes wrong

- **The bank's page is down or has changed.** No rate is saved, and Settings shows
  why. The cashier sees «Курс неизвестен — впишите курс» and types the rate. The
  monthly report shows «—» for those days until an admin enters the rate.
- **An old rate is filled in.** The hint says «курс от 21.12 — сегодняшнего ещё
  нет», so the cashier sees how old it is before paying.
- **The server refuses a bad dollar payment.** It explains in Russian, and nothing
  is written. The payment is one transaction.

## Tests

Tests are written before the code.

- **`fx.js`:** rounding; credited and excess; the dollar shares add up exactly to
  the dollars received.
- **`ofb.js`:**
  - the parser, against a cut-down copy of the real page with the currency table
    only;
  - a changed layout, no USD row, garbage, a date in the future, a jump of more
    than 15 %;
  - fetching with a fake `fetchImpl`: timeout, a page too big, HTTP 500.
  - No real network in tests.
- **`rate-job`:** `shouldTry` with the time window, a hand-entered rate present,
  the 60-minute gap, and automatic fetching off.
- **Billing:**
  - dollars with change, dollars onto the deposit, dollars plus card;
  - every refusal;
  - the sum of payments = `paid_amount`;
  - refunding a dollar payment writes a `cash` row.
- **Cashier:** both till formulas; $ movements; refusing to take out more $ than
  the till holds; auto-close stores `expected_usd`.
- **Cashier report:** the $ columns and tiles.
- **Monthly report:**
  - every day of the month is listed, and the rate carries forward;
  - the days add up to `cashierReport`;
  - «Итог в $».
- **Migration 114.**
- **Screen tests** (FakeNode): the dollar flow in the pay window, the movement
  currency switch, the report definition, and the ru/en/uz strings.
- **The whole suite:** `npm test`, 0 failures. Also run the way GitHub runs it
  (UTC, English OS, short temp path).

## Not in this version

- Counting the till at close, in сум or $. Shifts still close by themselves.
- Accepting a pending deposit in dollars from the deposit window. Today dollars
  reach the deposit only as the extra from a payment.
- Refunds handed back in dollars.
- Other currencies. `fx_rates.currency` leaves room for them.
- Prices in dollars.

## Build order

1. Migration 114, `fx.js`, the bank rate (parser, job, RPCs, Settings page).
2. Dollar payments on the server, and the till formulas.
3. The pay window, the shift bar, movements and the receipt line.
4. Cashier report $ columns and «Касса за месяц».
5. The Telegram line, `CLAUDE.md`, then a release such as 1.1.0, with the owner's yes.
