// The languages the app has, as tabby-core lists them, and the one it takes for the language of
// this system when none is chosen.
export const LANGS = ['af-ZA', 'id-ID', 'cs-CZ', 'da-DK', 'de-DE', 'en-GB', 'en-US', 'es-ES', 'fr-FR', 'hr-HR', 'it-IT', 'pl-PL', 'pt-PT', 'pt-BR', 'sv-SE', 'tr-TR', 'bg-BG', 'ru-RU', 'sr-SP', 'uk-UA', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW']

/**
 * The one of the app's languages for the language of this system, as the app takes it: the tag as it
 * comes, else its language in the app's spelling of it (`zh-Hans-CN` is its `zh-CN`, `en-AU` its
 * `en-GB`). Null when none comes near, and which one it takes then is not told here.
 * TABBY_SYSTEM_LANG gives the language instead of what Node reads off the system.
 */
export function systemLanguage () {
    const tag = (process.env.TABBY_SYSTEM_LANG || Intl.DateTimeFormat().resolvedOptions().locale || '').trim()
    const exact = LANGS.find(code => code.toLowerCase() === tag.toLowerCase())
    if (exact) {
        return exact
    }
    const bits = tag.split('.')[0].split(/[-_]/).map(bit => bit.trim().toLowerCase())
    const script = bits.slice(1).find(bit => bit.length === 4) ?? ''
    const region = bits.slice(1).find(bit => bit !== script && /^[a-z]{2}$/.test(bit)) ?? ''
    const kindOfTag = {
        zh: `zh-${script === 'hant' || ['tw', 'hk', 'mo'].includes(region) ? 'tw' : 'cn'}`,
        en: `en-${!region || region === 'us' ? 'us' : 'gb'}`,
        pt: `pt-${region === 'br' ? 'br' : 'pt'}`,
    }[bits[0]]
    if (!kindOfTag) {
        return LANGS.find(code => code.slice(0, 2).toLowerCase() === bits[0]) ?? null
    }
    return LANGS.find(code => code.toLowerCase() === kindOfTag) ?? null
}
