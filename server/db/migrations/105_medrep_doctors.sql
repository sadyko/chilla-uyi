-- MEDREPS_V1 — «Медпредставители» (раздел под «Фондами»).
--
-- Закреплённый медпредставитель врача-источника. Отдельная колонка, а не
-- created_by_user_id: тот — след «кто завёл запись» (092), и переписывать его
-- при передаче врача другому представителю значило бы стереть историю.
-- Врача, заведённого представителем через бота, сразу закрепляем за ним.
ALTER TABLE referral_sources ADD COLUMN medrep_user_id INTEGER REFERENCES users(id);

UPDATE referral_sources
   SET medrep_user_id = created_by_user_id
 WHERE created_by_user_id IN (SELECT id FROM users WHERE role = 'medrep');

CREATE INDEX IF NOT EXISTS idx_referral_sources_medrep ON referral_sources(medrep_user_id);
