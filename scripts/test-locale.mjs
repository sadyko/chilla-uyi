// TEST_LOCALE_V1 — preloaded by npm test (package.json) into every test file.
//
// With nothing stored, the screens take their language from navigator.language
// (public/js/admin/i18n.js detect()), and Node fills that from the operating
// system: Russian on the owner's Windows, English on GitHub's runner, where 30
// screen tests then read English labels and failed. The clinic works in
// Russian, so the tests see Russian on every machine. A test that wants another
// language still sets it itself (the properties stay configurable).
if (globalThis.navigator) {
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ru-RU', configurable: true });
  Object.defineProperty(globalThis.navigator, 'languages', { value: Object.freeze(['ru-RU', 'ru']), configurable: true });
}
