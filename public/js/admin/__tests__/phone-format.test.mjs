// PHONE_INPUT_V1 — the rules every phone field in the app now shares.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as phoneFormat from '../phone-format.js';

const {
    DEFAULT_COUNTRY, detectCountry, phoneDigits, isCodeOnly, formatPhone, fmtPhone, countryByIso,
} = phoneFormat;
// EASYMED_REVIEW client-shell-6 — read through the namespace so the older tests
// above still run (and the new ones fail on their assertion) before it exists.
const phoneDigitsIntl = (v) => {
    assert.equal(typeof phoneFormat.phoneDigitsIntl, 'function', 'phone-format.js exports phoneDigitsIntl');
    return phoneFormat.phoneDigitsIntl(v);
};

test('the default country is Uzbekistan', () => {
    assert.equal(DEFAULT_COUNTRY.iso, 'UZ');
    assert.equal(DEFAULT_COUNTRY.code, '998');
});

test('detectCountry prefers the longest matching dialling code', () => {
    // '998…' must not resolve to KZ/RU '+7' or anything else short.
    assert.equal(detectCountry('998900000040').iso, 'UZ');
    assert.equal(detectCountry('79161234567').iso, 'KZ');   // first '7' entry wins
    assert.equal(detectCountry('996700123456').iso, 'KG');
    assert.equal(detectCountry('93701234567').iso, 'AF');
    assert.equal(detectCountry('12125550123').iso, 'US');
    assert.equal(detectCountry('44207123456'), null);       // unlisted country
});

test('phoneDigits strips everything but digits', () => {
    assert.equal(phoneDigits('+998 90 000-00-40'), '998900000040');
    assert.equal(phoneDigits(null), '');
    assert.equal(phoneDigits(undefined), '');
});

test('formatPhone groups the national part per country', () => {
    assert.equal(formatPhone('998900000040'), '+998 90 000 00 40');   // UZ 2-3-2-2
    assert.equal(formatPhone('+998900000040'), '+998 90 000 00 40');  // already formatted input
    assert.equal(formatPhone('996700123456'), '+996 700 123 456');    // KG 3-3-3
    assert.equal(formatPhone('12125550123'), '+1 212 555 0123');      // US 3-3-4
});

test('formatPhone keeps overflow digits rather than dropping them', () => {
    // A number longer than the grouping pattern still round-trips in full.
    assert.equal(phoneDigits(formatPhone('9989000000401234')), '9989000000401234');
});

test('formatPhone returns empty for blank and for a bare dialling code', () => {
    assert.equal(formatPhone(''), '');
    assert.equal(formatPhone('+998'), '');
    assert.equal(formatPhone('998'), '');
});

test('formatPhone falls back to a plain +digits for unlisted countries', () => {
    assert.equal(formatPhone('44207123456'), '+44207123456');
});

// This is the rule that stops a pre-filled «+998» from being saved as a real
// phone number on every patient, employee and supplier record.
test('isCodeOnly: an untouched field is blank, one real digit is not', () => {
    assert.equal(isCodeOnly(''), true);
    assert.equal(isCodeOnly('+998'), true);
    assert.equal(isCodeOnly('+998 '), true);
    assert.equal(isCodeOnly('+7'), true);
    assert.equal(isCodeOnly('+998 9'), false);
    assert.equal(isCodeOnly('+998 90 000 00 40'), false);
});

test('isCodeOnly does not blank a short number from an unlisted country', () => {
    // No country matches, so there is no code to mistake the digits for.
    assert.equal(isCodeOnly('+44'), false);
});

test('fmtPhone renders the code alone when there is no national part', () => {
    assert.equal(fmtPhone(countryByIso('UZ'), ''), '+998');
    assert.equal(fmtPhone(countryByIso('UZ'), '90'), '+998 90');
});

// EASYMED_REVIEW client-shell-6 — a card saved with the local form «900000011»
// (nine digits, no «+») used to come back as a Turkish number «+90 000 001 1»,
// 93… as Afghanistan, 97… as the UAE, 77… as Kazakhstan: the longest code at the
// start of the digits won. Nine digits without «+» are an Uzbek national number.
test('formatPhone reads nine digits without «+» as a local Uzbek number', () => {
    assert.equal(formatPhone('900000011'), '+998 90 000 00 11');
    assert.equal(formatPhone('930000022'), '+998 93 000 00 22');
    assert.equal(formatPhone('971000033'), '+998 97 100 00 33');
    assert.equal(formatPhone('771000044'), '+998 77 100 00 44');
    assert.equal(formatPhone('880000055'), '+998 88 000 00 55');
    assert.equal(formatPhone('330000066'), '+998 33 000 00 66');
    assert.equal(formatPhone('90 000 00 11'), '+998 90 000 00 11');   // typed with spaces
    assert.equal(formatPhone('90-000-00-11'), '+998 90 000 00 11');
});

test('phoneDigitsIntl adds the Uzbek code only to a nine-digit local number', () => {
    assert.equal(phoneDigitsIntl('900000011'), '998900000011');
    assert.equal(phoneDigitsIntl('90 000 00 11'), '998900000011');
    assert.equal(phoneDigitsIntl('+998 90 000 00 11'), '998900000011');   // already international
    assert.equal(phoneDigitsIntl('998900000011'), '998900000011');        // code already there
    assert.equal(phoneDigitsIntl('+90 000 001 1'), '900000011');          // «+» means: as typed
    assert.equal(phoneDigitsIntl(''), '');
    assert.equal(phoneDigitsIntl(null), '');
});

test('a number written with «+» or with its country code is left as it is', () => {
    assert.equal(formatPhone('+998 90 000 00 11'), '+998 90 000 00 11');
    assert.equal(formatPhone('998900000011'), '+998 90 000 00 11');
    assert.equal(formatPhone('+900000011'), '+90 000 001 1');         // «+» typed: Turkey, as asked
    assert.equal(formatPhone('+77100004455'), '+7 710 000 44 55');     // Kazakhstan with «+»
    assert.equal(formatPhone('79161234567'), '+7 916 123 45 67');     // 11 digits: not local
    assert.equal(formatPhone('90000001'), '+90 000 001');             // 8 digits: not a local number
});
