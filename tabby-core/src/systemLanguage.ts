/** A tag's language, script and region, in small letters, however the system spells the tag: `zh-Hans-CN`, `zh_TW`, `zh_CN.UTF-8` */
function partsOf (tag: string): [language: string, script: string, region: string] {
    const bits = tag.split('.')[0].split(/[-_]/).map(bit => bit.trim().toLowerCase())
    const script = bits.find(bit => bit.length === 4) ?? ''
    const region = bits.find(bit => bit !== bits[0] && bit !== script && /^[a-z]{2,3}$|^\d{3}$/.test(bit)) ?? ''
    return [bits[0] ?? '', script, region]
}

/**
 * What a tag asks for, past how it is spelled: its language, and where the list of languages has
 * that language in more than one kind, the kind. Chinese comes in two scripts here, and English
 * and Portuguese in two regions. Serbian is in the list in Cyrillic only, which is not given to a
 * system asking in Latin letters: that is null, and the next tag is looked at.
 */
function kindOf (tag: string): string | null {
    const [language, script, region] = partsOf(tag)
    switch (language) {
        case 'zh': return `zh-${script === 'hant' || ['tw', 'hk', 'mo'].includes(region) ? 'hant' : 'hans'}`
        case 'en': return `en-${region && region !== 'us' ? 'gb' : 'us'}`
        case 'pt': return `pt-${region === 'br' ? 'br' : 'pt'}`
        case 'sr': return script === 'latn' ? null : 'sr-cyrl'
        default: return language
    }
}

/**
 * The one of `available` languages for a system that wants `wanted`, the most preferred first.
 * A tag is taken as it comes, then as the language it names in other words: `zh-Hans-CN` is the
 * list's `zh-CN`, `en-AU` its `en-GB`, `fr-CA` its `fr-FR`. A tag naming nothing on the list
 * passes to the next one. Null when none of them comes near.
 */
export function languageForSystem (wanted: readonly string[], available: readonly string[]): string | null {
    const exact = new Map(available.map(code => [code.toLowerCase(), code]))
    const kinds = available.map(code => ({ kind: kindOf(code), code }))
    for (const tag of wanted) {
        const found = exact.get(tag.trim().toLowerCase())
        if (found) {
            return found
        }
        const kind = kindOf(tag)
        const near = kind ? kinds.find(entry => entry.kind === kind) : undefined
        if (near) {
            return near.code
        }
    }
    return null
}
