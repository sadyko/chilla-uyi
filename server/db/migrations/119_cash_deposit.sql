-- CASH_DEPOSIT_V1 — депозит из окна кассы («Внести» → «Депозит пациента»), пациент
-- необязателен. Деньги без пациента лежат в ящике внесением под своей статьёй,
-- пока кассир не прикрепит их к пациенту; прикрепление пишет изъятие той же суммы
-- под второй статьёй, и ящик смены не меняется (rpc/deposits.js).
--
-- Только добавления (docs/RELEASING.md §3). Предыдущая версия (1.2.0) ни статей, ни
-- колонки не знает: она читает cash_movements.article — там имя статьи, — и
-- показывает эти строки обычными «Внесение» / «Изъятие»; её ящик сходится.
--
-- 1. Две системные статьи. report_line 'none' — только в движении денег, не в
--    финансовом результате: выручкой депозит становится оплатой счёта DEP-… в день
--    прикрепления. internal 0: деньги без пациента пришли в Кассу снаружи (Касса
--    растёт в день приёма), а не переложены из Кассы в ящик, как «Инкассация».
--    till_in / till_out 0 — в списке «Статья» кассира их нет, статью ставит RPC.
--    id не задан: программа находит статьи по system_code, а на базе, где финансист
--    уже завёл свои статьи, явный id занял бы чужую строку. Имя тоже уникально: если
--    его уже взяли, системная статья получает своё (имя статьи финансист может
--    поменять — RPC пишет в article то, что стоит у статьи сейчас).
INSERT INTO fin_categories (name, report_line, system_code, internal, till_in, till_out, active)
SELECT CASE WHEN EXISTS (SELECT 1 FROM fin_categories WHERE name = 'Депозит без пациента')
            THEN 'Депозит без пациента (касса)' ELSE 'Депозит без пациента' END,
       'none', 'deposit_unassigned', 0, 0, 0, 1;

INSERT INTO fin_categories (name, report_line, system_code, internal, till_in, till_out, active)
SELECT CASE WHEN EXISTS (SELECT 1 FROM fin_categories WHERE name = 'Депозит прикреплён к пациенту')
            THEN 'Депозит прикреплён к пациенту (касса)' ELSE 'Депозит прикреплён к пациенту' END,
       'none', 'deposit_attached', 0, 0, 0, 1;

-- 2. К какому депозиту прикреплено внесение без пациента (и изъятие при
--    прикреплении). NULL — не прикреплено или обычное движение кассы; предыдущая
--    версия колонку не пишет.
ALTER TABLE cash_movements ADD COLUMN attached_deposit_id INTEGER REFERENCES patient_deposits(id);

-- Список «Депозиты без пациента» (все смены): статья + не прикреплено.
CREATE INDEX idx_cash_movements_deposit ON cash_movements(category_id, attached_deposit_id);
