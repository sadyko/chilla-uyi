-- FUND_INPATIENT_V1 — «Госпитализация» и «Выписан» ставит стационар.
--
-- Случай фонда запоминает поступление, которое перевело его в «Госпитализация»:
-- по нему выписка находит ровно свои случаи, а не все случаи пациента. NULL —
-- случай в стационар (ещё) не поступал. Ссылка на admissions: поступление,
-- которого нет, к случаю не привязать.
ALTER TABLE fund_cases ADD COLUMN admission_id INTEGER REFERENCES admissions(id);
CREATE INDEX idx_fund_cases_admission ON fund_cases(admission_id);
