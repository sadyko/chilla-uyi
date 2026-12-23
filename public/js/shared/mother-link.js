// MOTHER_LINK_V1 — правила блока «Мать» в карточке койки (ward-beds.js).
//
// Младенец лежит в стационаре как отдельный пациент, а всё, что о нём нужно
// знать помимо карты, — у матери: её телефон, её история, её счёт. Блок даёт
// привязать мать и перейти в её профиль. Связь хранится в общей таблице
// родственников (patient_relationships), а не в отдельном поле: тогда мать,
// привязанная с другой стороны (из её собственной карточки), видна и здесь.
//
// Здесь только чистые правила, без сети и без DOM — их проверяет Node.

// Младше одного года — та же граница, по которой регистратура ставит категорию
// «Новорождённый» (registration.js, categoryFromAge). Считаем по календарю, а
// не через new Date(dob): дата без времени читается как полночь UTC, и в поясе
// западнее Гринвича день рождения съехал бы на сутки.
export function isBaby(dob, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob || ''));
  if (!m) return false;
  const born = Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
  const today = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  return born <= today && today < born + 10000;
}

const INVERSE = { parent: 'child', child: 'parent' };

// id в этой базе — целые числа. Сравнение текстом ставило 10 раньше 9, и одна
// и та же пара могла лечь в таблицу дважды, в двух порядках: уникальный индекс
// стоит на (a, b) и перевёрнутую пару не ловит.
function idBefore(x, y) {
  const nx = Number(x), ny = Number(y);
  if (Number.isFinite(nx) && Number.isFinite(ny)) return nx < ny;
  return String(x).toLowerCase() < String(y).toLowerCase();
}

/**
 * Строка для patient_relationships. `relation` — кем `otherId` приходится
 * `currentId` («other — это {relation} для current»). В таблице пара лежит
 * меньшим id в patient_id_a, а relation_type читается «a — это … для b».
 */
export function relationshipRow(currentId, otherId, relation = 'other') {
  const empty = (v) => v == null || v === '';
  if (empty(currentId) || empty(otherId) || String(currentId) === String(otherId)) {
    throw new Error('Bad relationship pair.');
  }
  return idBefore(currentId, otherId)
    ? { patient_id_a: currentId, patient_id_b: otherId, relation_type: INVERSE[relation] || relation }
    : { patient_id_a: otherId, patient_id_b: currentId, relation_type: relation };
}

// Родители пациента среди строк patient_relationships: [{ relId, id }].
export function parentLinksOf(rows, patientId) {
  const me = String(patientId);
  const out = [];
  for (const r of rows || []) {
    if (String(r.patient_id_a) === me && r.relation_type === 'child') out.push({ relId: r.id, id: r.patient_id_b });
    else if (String(r.patient_id_b) === me && r.relation_type === 'parent') out.push({ relId: r.id, id: r.patient_id_a });
  }
  return out;
}

// CHILD_LINK_V1 — дети пациента: та же таблица, с другой стороны.
export function childLinksOf(rows, patientId) {
  const me = String(patientId);
  const out = [];
  for (const r of rows || []) {
    if (String(r.patient_id_a) === me && r.relation_type === 'parent') out.push({ relId: r.id, id: r.patient_id_b });
    else if (String(r.patient_id_b) === me && r.relation_type === 'child') out.push({ relId: r.id, id: r.patient_id_a });
  }
  return out;
}

// В таблице есть «родитель», но нет «матери». Если родителей несколько —
// показываем женщину; единственного показываем как есть: пол в карте бывает не
// указан или указан с ошибкой, и прятать из-за этого привязанную мать нельзя.
export function pickMother(parents) {
  const list = parents || [];
  return list.find((p) => p.gender === 'female') || list[0] || null;
}
