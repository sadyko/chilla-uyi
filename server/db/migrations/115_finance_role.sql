-- FIN_ROLE_V1 — роль «Финансист» и дашборд только для администратора и финансиста.
--
-- 1. Строка прав новой роли. Роль без строки не видит ни одного раздела, поэтому
--    грант едет вместе с ролью (тот же приём, что 059 и 099). «Отчёты» на
--    просмотр — те отчёты, что финансисту можно открыть. «Финансы» и «Дашборд»
--    здесь не записаны: это не разделы, а постоянное правило (FIN_ROLES).
--    INSERT OR IGNORE — повторный прогон и уже заведённая строка не меняются.
INSERT OR IGNORE INTO role_permissions (role, permissions) VALUES
 ('finance', '{"sections":["reports-hub"],"levels":{"reports-hub":"viewer"}}');

-- 2. 'dashboard' убирается из sections у всех ролей, кроме admin. Массив
--    собирается заново без него, в прежнем порядке (ORDER BY key — индекс
--    элемента); пустой результат — '[]', не NULL. Остальные ключи JSON
--    (levels, patient_tabs, …) json_set не трогает. Битый JSON (json_valid = 0)
--    остаётся как был: сервер и так читает его как «нет доступа».
UPDATE role_permissions
   SET permissions = json_set(permissions, '$.sections', json((
         SELECT json_group_array(e.value ORDER BY e.key)
           FROM json_each(role_permissions.permissions, '$.sections') AS e
          WHERE e.value IS NOT 'dashboard')))
 WHERE role <> 'admin'
   AND json_valid(permissions)
   AND json_type(permissions, '$.sections') = 'array'
   AND EXISTS (SELECT 1 FROM json_each(role_permissions.permissions, '$.sections') AS e
                WHERE e.value = 'dashboard');

-- 3. И уровень доступа к нему.
UPDATE role_permissions
   SET permissions = json_remove(permissions, '$.levels.dashboard')
 WHERE role <> 'admin'
   AND json_valid(permissions)
   AND json_type(permissions, '$.levels.dashboard') IS NOT NULL;
