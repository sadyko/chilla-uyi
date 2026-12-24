// APP_VERSION_V1 — «Версия X»: which version of the program is running. The owner asked
// how to tell that Chilla Uyi has updated. Every logged-in user sees the line at the
// bottom of the user menu (admin.js renderAccountControls); an admin also sees it at
// the top of «Настройки» (views/settings-hub.js).
//
// The number comes from the server (RPC app_version, server/services/rpc/app-version.js:
// the code folder's package.json). It is asked once per page load and kept: the menu
// repaints the line on every language change from the same answer. A refusal or an
// odd answer is not kept, so the next paint asks again and shows no line meanwhile.
import { supabase } from '../supabase.js';
import { h } from './ui.js';
import { tr } from './i18n.js';

let asked = null;

/** The running version ('1.3.0'), or null when the server did not say. */
export function getAppVersion() {
    if (!asked) {
        asked = supabase.rpc('app_version')
            .then((res) => {
                const data = res && !res.error ? res.data : null;
                const v = data && typeof data === 'object' && typeof data.version === 'string' ? data.version.trim() : '';
                return v || null;
            }, () => null)
            .then((v) => { if (!v) asked = null; return v; });
    }
    return asked;
}

const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));

/** «Версия 1.3.0» in the current language; '' when the version is unknown. */
export function versionText(v) {
    return v ? fmt('Версия {v}', { v }) : '';
}

/** Writes the line into `el` (hidden while the version is unknown); returns the text. */
export async function paintVersion(el) {
    if (el && !el.textContent) el.hidden = true;
    const text = versionText(await getAppVersion());
    if (el) { el.textContent = text; el.hidden = !text; }
    return text;
}

/** A new element that shows «Версия X» once the server answers. */
export function versionLine(tag = 'div', attrs = null) {
    const el = h(tag, attrs);
    paintVersion(el);
    return el;
}
