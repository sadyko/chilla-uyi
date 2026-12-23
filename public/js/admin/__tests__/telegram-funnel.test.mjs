// TELEGRAM_DEEPLINK_FUNNEL_V1 — воронка в карточке рекламной ссылки.
//
// Владелец вписал описание врача в поле «значение» кнопки «Показать другой
// ответ», ожидая, что оно и покажется, а рядом найдётся место под фотографию
// и ещё одну кнопку. Поля не было: значение трактовалось как КЛЮЧ соседней
// ссылки, то есть кнопка вела в никуда.
//
// Тест гоняет НАСТОЯЩИЙ вид, а не его пересказ, и закрепляет три вещи, на
// которых это ломается молча:
//   1. старый текст открывается как СТРАНИЦА шага — не теряется и не
//      продолжает притворяться ключом;
//   2. фото цепляется к самому шагу, а не к ссылке целиком;
//   3. кнопки шага сохраняются внутри кнопки — ровно в той форме, которую
//      читает бот (server/services/telegram/deeplinks.js).

import { test } from 'node:test';
import assert from 'node:assert';
import { parseButtons, hasStep } from '../../shared/deeplink.js';

class F{constructor(t){this.tagName=String(t).toUpperCase();this.style={};this.children=[];this.attrs={};this.className='';this._t='';this._l={};this.dataset={};this.value='';this.scrollHeight=20;}
 appendChild(c){this.children.push(c);return c;} removeChild(c){const i=this.children.indexOf(c);if(i>-1)this.children.splice(i,1);return c;}
 get firstChild(){return this.children[0]||null;} replaceChildren(){this.children.length=0;}
 setAttribute(k,v){this.attrs[k]=String(v);} getAttribute(k){return this.attrs[k]??null;} hasAttribute(k){return k in this.attrs;}
 addEventListener(t,fn){(this._l[t]||(this._l[t]=[])).push(fn);} removeEventListener(){}
 dispatchEvent(e){for(const fn of this._l[e.type]||[])fn(e);return true;}
 click(){this.dispatchEvent({type:'click',currentTarget:this,preventDefault(){},stopPropagation(){}});}
 change(){this.dispatchEvent({type:'change',currentTarget:this,target:this});}
 focus(){} blur(){} select(){} scrollTo(){} scrollIntoView(){} remove(){}
 type(v){this.value=v;this.dispatchEvent({type:'input',currentTarget:this,target:this});}
 querySelector(){return null;} querySelectorAll(){return [];}
 get textContent(){return this._t;} set textContent(v){this._t=String(v);this.children.length=0;}
 get classList(){const s=this;return{contains:c=>String(s.className).split(/\s+/).includes(c),add(c){s.className=(s.className+' '+c).trim();},remove(c){s.className=String(s.className).split(/\s+/).filter(x=>x!==c).join(' ');},toggle(){}};}
 get isConnected(){return true;} get options(){return this.children.filter(c=>c.tagName==='OPTION');}
 get label(){return this.attrs.label!==undefined?this.attrs.label:this._t;}}
class TX extends F{constructor(t){super('#text');this.nodeType=3;this._t=String(t);}}
const mk=t=>{const e=new F(t);if(e.tagName==='TEMPLATE'){e.content={firstChild:null};Object.defineProperty(e,'innerHTML',{set(v){const s=new F('svg');s._t=String(v);e.content.firstChild=s;},get(){return '';}});}return e;};
globalThis.Node=F; globalThis.Event=class{constructor(t,o){this.type=t;Object.assign(this,o||{});}};
globalThis.document={createElement:mk,createElementNS:(_n,t)=>mk(t),createTextNode:t=>new TX(t),head:mk('head'),body:mk('body'),documentElement:mk('html'),addEventListener(){},removeEventListener(){},getElementById(){return null;}};
globalThis.window={location:{hostname:'localhost'},localStorage:{getItem:()=>null,setItem(){}},addEventListener(){},confirm:()=>true};
globalThis.MutationObserver=class{observe(){}disconnect(){}};
globalThis.requestAnimationFrame=(fn)=>fn();

// Так это устроено в боевой базе: описание врача вписано в значение кнопки.
// Сам врач здесь выдуман.
const DOCTOR = 'Врачев Доктор Докторович — эндокринолог, терапевт, стаж 10 лет.';
const saved = [];
const uploads = [];

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const ok = (data) => ({ ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } });

  if (u.startsWith('/api/storage/')) {
    uploads.push(u);
    return ok({ path: 'deeplinks/1761-abc-doctor.jpg', size: 1024 });
  }
  const name = u.split('/api/rpc/')[1] || '';
  if (name === 'telegram_deeplinks_list') {
    return ok({ bot_username: 'Novomedicsbot', rows: [{
      id: 2, key: 'Endokrin', title: 'Endokrin', url: 'https://t.me/Novomedicsbot?start=Endokrin',
      request_type: 'callback', answer_ru: 'Приём эндокринолога', answer_uz: '', answer_en: '',
      buttons: [
        { text: 'Запись', kind: 'lead', value: '' },
        { text: 'Подробно о враче', kind: 'answer', value: DOCTOR },
      ],
      file_path: '', file_name: '', active: true, starts: 9, requests: 1,
    }] });
  }
  if (name === 'telegram_deeplink_save') { saved.push(JSON.parse(opts.body)); return ok({ id: 2, key: 'Endokrin' }); }
  return ok({});
};

const walk = (e, o = []) => { o.push(e); for (const c of e.children || []) walk(c, o); return o; };
const txt = (n) => walk(n).map((x) => x._t || '').join(' ');
const tick = () => new Promise((r) => setTimeout(r, 30));
const cls = (root, c) => walk(root).filter((n) => String(n.className).split(/\s+/).includes(c));

test('кнопка «подробнее» получает страницу: текст, фото и свои кнопки', async () => {
  const view = await import(new URL('../views/telegram-deeplinks.js', import.meta.url).href);
  const root = mk('div');
  await view.renderTelegramDeeplinks(root);
  await tick();

  walk(root).find((n) => n.tagName === 'BUTTON' && txt(n).includes('Изменить')).click();
  await tick();

  // 1. Текст, который владелец вписал как «значение», открылся страницей шага:
  //    он на месте, и рядом с ним есть куда положить фотографию.
  const step = cls(root, 'tgfn-step')[0];
  assert.ok(step, 'у кнопки «Показать подробности» должна раскрыться своя страница');
  const area = walk(step).find((n) => n.tagName === 'TEXTAREA' && n.value === DOCTOR);
  assert.ok(area, 'описание врача обязано оказаться в тексте шага, а не потеряться');

  // 2. Фото цепляется к ШАГУ. Это и просили: место под фото рядом с подробностями.
  const file = walk(step).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'file');
  assert.ok(file, 'на странице шага должен быть выбор файла');
  file.files = [{ name: 'doctor.jpg', size: 120000, type: 'image/jpeg' }];
  file.change();
  await tick();
  assert.equal(uploads.length, 1, 'файл ушёл в хранилище бота');
  assert.ok(txt(step).includes('doctor.jpg'), 'выбранное видно до сохранения: ' + txt(step));

  // 3. Воронка продолжается: внутри шага добавляем кнопку на сайт.
  walk(step).find((n) => n.tagName === 'BUTTON' && txt(n).includes('Добавить кнопку')).click();
  await tick();

  const nested = cls(step, 'tgfn-row').slice(-1)[0];
  assert.ok(nested, 'кнопка шага должна появиться в его собственном списке');
  walk(nested).find((n) => n.tagName === 'INPUT' && !n.attrs.type).type('Открыть сайт');
  const kind = walk(nested).find((n) => n.tagName === 'SELECT');
  kind.value = 'link';
  kind.change();
  walk(nested).find((n) => n.tagName === 'INPUT' && /novomedics/.test(n.attrs.placeholder || ''))
    .type('https://novomedics.uz/doctors');

  // 4. Сохранение отдаёт ровно ту форму, которую читает бот.
  walk(root).find((n) => n.tagName === 'BUTTON' && txt(n).includes('Сохранить')).click();
  await tick();

  assert.equal(saved.length, 1, 'сохранение должно было уйти');
  const btns = parseButtons(saved[0].buttons);
  const more = btns.find((b) => b.text === 'Подробно о враче');
  assert.ok(hasStep(more), 'кнопка обязана нести страницу, а не ключ: ' + JSON.stringify(more));
  assert.equal(more.value, '', 'старое «значение» больше не притворяется ключом ссылки');
  assert.equal(more.step.answer_ru, DOCTOR);
  // Имя файла в хранилище собирает uploadFile (время + случайный хвост), поэтому
  // проверяем корзину и папку, а не конкретную строку.
  assert.match(more.step.file_path, /^telegram-media\/deeplinks\/.+doctor\.jpg$/);
  assert.equal(more.step.file_name, 'doctor.jpg');
  assert.deepEqual(more.step.buttons.map((b) => [b.text, b.kind, b.value]),
    [['Открыть сайт', 'link', 'https://novomedics.uz/doctors']]);

  // Кнопка заявки рядом не пострадала.
  assert.ok(btns.some((b) => b.text === 'Запись' && b.kind === 'lead'));
});
