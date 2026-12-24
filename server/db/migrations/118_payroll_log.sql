-- PAYROLL_LOG_V1 — журнал зарплаты: кто, когда и что поменял в зарплате
-- сотрудника (условия оплаты, строку месяца, выплату), и действия с месяцем
-- («Заполнить», «Подтвердить», «Открыть снова»). Финансист ведёт и свою зарплату
-- тоже — поэтому каждое изменение записано с тем, кто его сделал.
--
-- Только добавления (docs/RELEASING.md §3): 1.2.0 о таблице не знает. Таблица —
-- только для RPC, в schema-registry.js её нет: через /api/db она недоступна.
-- Время — как у fin_entries.created_at (момент UTC, экран показывает местное).

CREATE TABLE payroll_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  user_id     INTEGER REFERENCES users(id),
  employee_id INTEGER REFERENCES users(id),
  month       TEXT,
  action      TEXT NOT NULL CHECK (action IN ('terms','card','line','fill','confirm','reopen','payout','void')),
  before_json TEXT,
  after_json  TEXT
);
CREATE INDEX idx_payroll_log_employee ON payroll_log(employee_id, at);

-- Отмена выплаты: сам отказ — fin_entry_void (ledger.js voidEntries) — общий для
-- всех операций; журнал зарплаты дописывает триггер, в той же транзакции.
CREATE TRIGGER payroll_log_payout_void AFTER UPDATE OF voided_at ON fin_entries
WHEN NEW.kind = 'payout' AND OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
BEGIN
  INSERT INTO payroll_log (user_id, employee_id, month, action, before_json, after_json)
  VALUES (NEW.voided_by, NEW.employee_id, NEW.payroll_month, 'void',
    json_object('id', NEW.id,
                'type', (SELECT CASE system_code WHEN 'payout_advance' THEN 'advance' WHEN 'payout_salary' THEN 'salary'
                                                 WHEN 'payout_bonus' THEN 'bonus' END
                           FROM fin_categories WHERE id = NEW.category_id),
                'amount', NEW.amount, 'currency', NEW.currency, 'account', NEW.account),
    json_object('reason', NEW.void_reason));
END;
