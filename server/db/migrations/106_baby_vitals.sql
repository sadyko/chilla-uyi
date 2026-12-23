-- BABY_VITALS_V1 — лист наблюдения ребёнка в карточке его койки.
--
-- Младенец лежит в стационаре как отдельный пациент (см. MOTHER_LINK_V1), и
-- сестра ведёт по нему бумажный лист «Bemorning 7 kunlik kuzatuvi»: семь дней,
-- в каждом дневная и ночная смена. Клетка листа — строка patient_vitals этого
-- пациента с днём (obs_date) и сменой (shift): одна запись на день и смену.
--
-- obs_date — календарный день клиники (YYYY-MM-DD), а не момент записи: ночную
-- смену часто вносят утром, и recorded_at увёл бы её в чужую клетку.
-- У обычных замеров (карточка «Витальные показатели», полоса в кабинете врача)
-- obs_date и shift остаются NULL — для них ничего не меняется.
ALTER TABLE patient_vitals ADD COLUMN pain_score INTEGER
  CHECK (pain_score IS NULL OR pain_score BETWEEN 0 AND 10);
ALTER TABLE patient_vitals ADD COLUMN obs_date TEXT;
ALTER TABLE patient_vitals ADD COLUMN shift TEXT
  CHECK (shift IS NULL OR shift IN ('day','night'));

CREATE UNIQUE INDEX idx_patient_vitals_cell
  ON patient_vitals(patient_id, obs_date, shift) WHERE obs_date IS NOT NULL;
