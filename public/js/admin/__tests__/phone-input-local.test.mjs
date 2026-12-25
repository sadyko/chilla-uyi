// EASYMED_REVIEW client-shell-6 — the phone field (phone-input.js) with a local number.
//
// A card stored with the local form «900000011» (nine digits, no «+») opened in
// «Изменить» as «+90 000 001 1» with the Turkish flag, and saving the card wrote
// the Turkish number back. The same happened to a pasted local number. The
// setter and the input handler now read nine digits without «+» as Uzbek.
// The country button's hint goes through tr() like the rest of the control.
// DOM stub as in app-version.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  focus() {}
  setSelectionRange() {}
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
  }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
  const el = new FakeNode(tag);
  if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', {
      set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
      get() { return ''; },
    });
  }
  return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
  head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
  addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
  querySelectorAll() { return []; },
};
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

// The same copy of i18n.js that ui.js (and so h()) uses.
const { setLang } = await import('../i18n.js');
const { phoneInput } = await import('../phone-input.js?v=fin2');

const typeInto = (w, raw) => {
  w.input.value = raw;
  for (const fn of w.input._l.input || []) fn({ target: w.input });
};
const trigger = (w) => w.children.find((c) => c.className === 'ph-trigger');

test('a card stored with a local number opens and saves as Uzbek', () => {
  const cases = {
    '900000011': '+998 90 000 00 11',
    '930000022': '+998 93 000 00 22',
    '971000033': '+998 97 100 00 33',
    '771000044': '+998 77 100 00 44',
    '880000055': '+998 88 000 00 55',
    '330000066': '+998 33 000 00 66',
  };
  for (const [stored, shown] of Object.entries(cases)) {
    const w = phoneInput('phone');
    w.value = stored;                       // patient-card.js «Изменить» seeds the stored phone
    assert.equal(w.input.value, shown, 'shown for ' + stored);
    assert.equal(w.value, shown, 'saved for ' + stored);
  }
});

test('the initial value (opts.value) is read the same way', () => {
  assert.equal(phoneInput('phone', null, { value: '900000011' }).value, '+998 90 000 00 11');
  assert.equal(phoneInput('phone', null, { blank: true, value: '771000044' }).value, '+998 77 100 00 44');
});

test('a pasted local number becomes Uzbek too', () => {
  const w = phoneInput('phone');
  typeInto(w, '90 000 00 11');              // select-all, paste without «+»
  assert.equal(w.input.value, '+998 90 000 00 11');
  assert.equal(w.value, '+998 90 000 00 11');
});

test('numbers with «+» or a country code are left as typed', () => {
  const w = phoneInput('phone');
  w.value = '+998 90 000 00 11';
  assert.equal(w.value, '+998 90 000 00 11');
  w.value = '+90 532 000 00 11';            // a real Turkish number, written with «+»
  assert.equal(w.value, '+90 532 000 00 11');
  typeInto(w, '+93 70 123 4567');
  assert.equal(w.value, '+93 70 123 4567');
  w.value = '998930000022';
  assert.equal(w.value, '+998 93 000 00 22');
  w.value = '';
  assert.equal(w.value, '', 'an untouched field is still empty');
});

test('the country button is named in the screen language', () => {
  setLang('en');
  try {
    const w = phoneInput('phone');
    w.value = '900000011';
    assert.equal(trigger(w).title, 'Uzbekistan');
    const blank = phoneInput('phone', null, { blank: true });
    assert.equal(trigger(blank).title, 'Choose a country');
    assert.equal(trigger(blank).getAttribute('aria-label'), 'Choose a country');
  } finally { setLang('en'); }
  setLang('uz');
  try {
    const w = phoneInput('phone');
    assert.equal(trigger(w).title, 'Oʻzbekiston');
  } finally { setLang('en'); }
});
