import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

// tabby-core cannot be imported here. systemLanguage.ts is plain functions, so it is transpiled and run as it is.
const exported = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/systemLanguage.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText)(exported)
const { languageForSystem } = exported

function loadMethod (file, className, name, bindings = {}) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const cls = ast.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === className)
    const method = cls.members.find(n => n.name?.getText(ast) === name)
    const code = ts.transpileModule(`class Probe { ${method.getText(ast)} }; return Probe`, {
        compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText
    return new Function(...Object.keys(bindings), code)(...Object.values(bindings))
}

/** The languages the settings offer, as `LocaleService.allLanguages` lists them */
const AVAILABLE = [
    'af-ZA', 'id-ID', 'cs-CZ', 'da-DK', 'de-DE', 'en-GB', 'en-US', 'es-ES', 'fr-FR', 'hr-HR', 'it-IT', 'pl-PL',
    'pt-PT', 'pt-BR', 'sv-SE', 'tr-TR', 'bg-BG', 'ru-RU', 'sr-SP', 'uk-UA', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW',
]

test('a language is taken as the system names it, the most preferred first', () => {
    assert.equal(languageForSystem(['en-GB', 'fr-FR'], AVAILABLE), 'en-GB')
    assert.equal(languageForSystem(['de-DE', 'en-US'], AVAILABLE), 'de-DE')
    assert.equal(languageForSystem([' ZH-cn '], AVAILABLE), 'zh-CN')
})

test('in the app, English being forced on its browser, Chinese comes by its script and is not passed over for the English after it', () => {
    // what app.getPreferredSystemLanguages() and app.getSystemLocale() say on a Chinese Windows, then navigator.languages
    const wanted = ['zh-Hans-CN', 'en-US', 'zh-CN', 'en-US', 'zh-Hans-CN']
    assert.equal(languageForSystem(wanted, AVAILABLE), 'zh-CN')
})

test('Chinese is told by its script, or by its region where no script is given', () => {
    for (const tag of ['zh-Hans-CN', 'zh-Hans', 'zh-SG', 'zh', 'zh_CN.UTF-8']) {
        assert.equal(languageForSystem([tag], AVAILABLE), 'zh-CN', tag)
    }
    for (const tag of ['zh-Hant-TW', 'zh-Hant', 'zh-HK', 'zh-MO', 'zh_TW', 'zh-TW']) {
        assert.equal(languageForSystem([tag], AVAILABLE), 'zh-TW', tag)
    }
})

test('English and Portuguese are told by their region; other languages by the one of theirs on the list', () => {
    assert.equal(languageForSystem(['en-AU'], AVAILABLE), 'en-GB')
    assert.equal(languageForSystem(['en'], AVAILABLE), 'en-US')
    assert.equal(languageForSystem(['pt-AO'], AVAILABLE), 'pt-PT')
    assert.equal(languageForSystem(['pt-BR'], AVAILABLE), 'pt-BR')
    assert.equal(languageForSystem(['fr-CA'], AVAILABLE), 'fr-FR')
    assert.equal(languageForSystem(['es-MX', 'en-US'], AVAILABLE), 'es-ES')
})

test('a tag naming nothing on the list passes to the next one, and Serbian in Latin letters is not given the Cyrillic one', () => {
    assert.equal(languageForSystem(['sr-Latn-RS', 'en-US'], AVAILABLE), 'en-US')
    assert.equal(languageForSystem(['sr-RS'], AVAILABLE), 'sr-SP')
    assert.equal(languageForSystem(['vi-VN', 'ja-JP'], AVAILABLE), 'ja-JP')
    assert.equal(languageForSystem(['vi-VN', 'th'], AVAILABLE), null)
    assert.equal(languageForSystem([], AVAILABLE), null)
})

// --- choosing the language ------------------------------------------------------------------------------------

const LANGUAGES = [
    { code: 'zh-CN' }, { code: 'en-US' }, { code: 'de-DE' },
]

/** A locale service reduced to `refresh`, told of `host` languages by its host and of `browser` ones by the browser */
function refreshing (host, browser, store = {}) {
    const Probe = loadMethod('../src/services/locale.service.ts', 'LocaleService', 'refresh', {
        languageForSystem,
        LocaleService: { allLanguages: LANGUAGES },
        navigator: { languages: browser },
    })
    const chosen = []
    const service = Object.assign(new Probe(), {
        config: { store },
        hostApp: { getSystemLanguages: () => host },
        setLocale: lang => chosen.push(lang),
    })
    service.refresh()
    return chosen
}

test('left to itself, the language is chosen from those the host tells of before those the browser reports', () => {
    // the browser's list begins with the English forced on it; the host knows the system's own
    assert.deepEqual(refreshing(['zh-Hans-CN', 'en-US', 'zh-CN'], ['en-US', 'zh-Hans-CN']), ['zh-CN'])
    assert.deepEqual(refreshing([], ['de-DE', 'en-US']), ['de-DE'])
})

test('a language chosen by hand is kept, whatever the system says', () => {
    assert.deepEqual(refreshing(['zh-Hans-CN'], ['en-US'], { language: 'en-US' }), ['en-US'])
    assert.deepEqual(refreshing(['zh-Hans-CN'], ['en-US'], { language: 'zh-TW' }), ['zh-TW'])
})

test('with nothing to go by, the language is English (US)', () => {
    assert.deepEqual(refreshing([], ['vi-VN']), ['en-US'])
    assert.deepEqual(refreshing([], []), ['en-US'])
})
