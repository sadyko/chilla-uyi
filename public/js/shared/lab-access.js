// LAB_ACCESS_V1 — кто работает с лотком «Необработанные» и с «Анализаторами».
//
// Один список на сервер (server/services/rpc/lab-inbox.js, lab-devices.js) и на
// экран (views/laboratory.js). Пока списки жили порознь, экран показывал кнопки
// всем, кому открыта «Лаборатория» (медсестре, врачу), а сервер им отказывал:
// 403 в консоли на каждом входе и пустое окно по нажатию.
//
// Роли считаются вместе с дополнительными (Сотрудники → «Дополнительные роли»),
// как в server/services/roles.js effectiveRoles: раньше сервер смотрел только
// на основную роль, и лаборант-совместитель лотка не видел.

// Лоток ведёт лаборатория; регистратура привязывает пробу к заказу с этикеткой.
export const LAB_INBOX_ROLES = Object.freeze(['admin', 'lab', 'registrar']);
// Связь с приборами — дело лаборатории.
export const LAB_DEVICE_ROLES = Object.freeze(['admin', 'lab']);

export function holdsAnyRole(user, allowed) {
  if (!user || typeof user.role !== 'string' || !user.role) return false;
  const extra = Array.isArray(user.extra_roles) ? user.extra_roles : [];
  return [user.role, ...extra].some((r) => typeof r === 'string' && allowed.includes(r));
}
