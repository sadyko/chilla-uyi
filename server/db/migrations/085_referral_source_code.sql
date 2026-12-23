-- REFERRAL_SOURCE_CODE_V1 — короткий номер источника направления.
--
-- Источников со временем становятся сотни, и в списке «Кто направил» их ищут
-- по ФИО — то есть по строке, которую пишут по-разному («Аҳмедов» / «Ахмедов»),
-- у которой бывают однофамильцы и которую регистратор на слух записывает
-- неточно. Четырёхзначный код решает это: он один, короткий и произносится
-- по телефону без ошибок.
--
-- Код присваивает БАЗА, а не браузер. Вставок в referral_sources несколько
-- (карточка в настройках, импорт из Excel, будущие пути), и считать «MAX + 1»
-- на клиенте значит рано или поздно выдать двум источникам один номер: между
-- чтением максимума и вставкой успевает вклиниться другой регистратор.
-- Триггер выполняется ВНУТРИ инструкции вставки, поэтому гонки здесь нет.
ALTER TABLE referral_sources ADD COLUMN code TEXT;

-- Существующие источники нумеруем по порядку заведения: у кого карточка
-- старше, у того и номер меньше — так он совпадает с ожиданием «первый
-- заведённый = 0001».
UPDATE referral_sources
   SET code = printf('%04d', (SELECT COUNT(*) FROM referral_sources x WHERE x.id <= referral_sources.id))
 WHERE code IS NULL;

-- Номер обязан быть уникальным: искать по коду, который принадлежит двоим,
-- бессмысленно. Частичный индекс — NULL допустим лишь на миг между вставкой
-- строки и срабатыванием триггера.
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_sources_code
    ON referral_sources(code) WHERE code IS NOT NULL;

-- '[0-9]*' в GLOB отсекает коды, набранные руками не цифрами: CAST от них дал
-- бы 0 и следующий номер выдался бы повторно.
CREATE TRIGGER IF NOT EXISTS referral_sources_code_ai
AFTER INSERT ON referral_sources
WHEN NEW.code IS NULL OR TRIM(NEW.code) = ''
BEGIN
  UPDATE referral_sources
     SET code = printf('%04d', 1 + (
           SELECT COALESCE(MAX(CAST(code AS INTEGER)), 0)
             FROM referral_sources
            WHERE code GLOB '[0-9][0-9][0-9][0-9]'))
   WHERE id = NEW.id;
END;
