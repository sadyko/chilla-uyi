// MODAL_SHELL_V1 — каркас модального окна по настоящему контракту CSS.
//
// Контракт admin.css такой:
//
//   .modal           — фиксированная подложка на весь экран (position:fixed,
//                      inset:0, flex по центру). Это НЕ карточка.
//   .modal-backdrop  — затемнение, по щелчку закрывает.
//   .modal-card      — собственно окно: белое, с рамкой, шириной и тенью.
//   .modal-head / .modal-body — шапка и прокручиваемое тело.
//
// Ошибиться здесь легко и незаметно: класса `.modal-overlay` в CSS НЕТ, и окно,
// собранное из `.modal-overlay > .modal`, выводится без карточки — содержимое
// повисает поверх страницы прозрачным слоем, налезая на меню. Экран выглядит
// «зеркалом»: видно и окно, и то, что под ним. Ровно это и случилось с
// «Анализаторами».
//
// Поэтому каркас один на всех, а не повторяется в каждом экране заново.

import { h, Icon, clear } from './ui.js';

// Кнопку закрытия НЕ подписываем: `.modal-close::after` подставляет «Закрыть»
// сам и переводит его по языку страницы. Свой текст даёт «× Закрыть Закрыть».
// `compact` — РАЗМЕР ПО СОДЕРЖИМОМУ, и это по умолчанию.
//
// admin.css (MODAL_FULLSCREEN_V1) раскрывает КАЖДОЕ окно почти во весь экран:
// width/height calc(100vw-24px) с !important. Это сделано по просьбе владельца
// для больших диалогов вроде записи на приём. Но короткому окну такой размер
// даёт полтора экрана белого поля вокруг трёх строк — его уже прошли с
// диалогом импорта (IMPORTER_UI_V2) и вышли тем же способом: класс
// `.modal-compact` — документированный отказ от раскрытия.
//
// Здесь он стоит по умолчанию: окно, собранное этим каркасом, знает свою
// ширину и должно быть ростом со своё содержимое. Кому нужен полный экран —
// передаёт compact: false.
export function openModal({ title, icon = null, width = null, compact = true, onClose = null } = {}) {
  const overlay = h('div', { class: 'modal' });
  const body = h('div', { class: 'modal-body' });

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };

  overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

  const card = h('div', { class: 'modal-card' + (compact ? ' modal-compact' : '') },
    h('div', { class: 'modal-head' },
      h('h2', null, icon ? Icon(icon, { size: 15 }) : null, icon ? ' ' : '', title || ''),
      h('button', { class: 'modal-close', type: 'button', onclick: close })),
    body);
  if (width) card.style.width = width;

  overlay.appendChild(card);
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey);

  return { overlay, card, body, close, clearBody: () => clear(body) };
}
