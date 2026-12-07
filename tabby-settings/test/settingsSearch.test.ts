import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    awaitSettingRow,
    displayText,
    findSettingRow,
    indexSettingsPages,
    markWords,
    pageEntry,
    readProfileSettingRows,
    readSettingRows,
    searchText,
    searchSettings,
    searchWords,
    settingRowTitle,
    settingRows,
    SettingsSearchEntry,
    SettingsSearchNode,
    SettingsSearchPage,
} from '../src/components/settingsSearch'

// A page as the reading looks at it, made of what a template tells: a tag, classes, and text or children
interface Spec {
    tag: string
    classes?: string[]
    text?: string
    children?: Spec[]
}

/** What the reading of a page needs of an element, for a page written out as a tree: enough of the page's selectors to be asked of it */
class FakeNode implements SettingsSearchNode {
    private children: FakeNode[]

    constructor (private spec: Spec, private parent: FakeNode | null) {
        this.children = (spec.children ?? []).map(child => new FakeNode(child, this))
    }

    get tagName (): string { return this.spec.tag.toUpperCase() }

    get textContent (): string { return this.spec.text ?? this.children.map(child => child.textContent).join('') }

    // the elements under this one, as they stand in the page
    private * under (): Generator<FakeNode> {
        for (const child of this.children) {
            yield child
            yield* child.under()
        }
    }

    private is (simple: string): boolean {
        return simple.startsWith('.') ? (this.spec.classes ?? []).includes(simple.slice(1)) : this.tagName === simple.toUpperCase()
    }

    // a tag or a class, or one under another, as ".header .title"
    private answers (complex: string): boolean {
        const parts = complex.split(/\s+/)
        // the last of them is what the element itself is
        if (!this.is(parts[parts.length - 1])) {
            return false
        }
        // each one before it is an ancestor of the one after
        let node: FakeNode | null = this.parent
        for (let index = parts.length - 2; index >= 0; index--) {
            while (node && !node.is(parts[index])) {
                node = node.parent
            }
            if (!node) {
                return false
            }
            node = node.parent
        }
        return true
    }

    querySelectorAll (selector: string): FakeNode[] {
        const complexes = selector.split(',').map(complex => complex.trim())
        return Array.from(this.under()).filter(node => complexes.some(complex => node.answers(complex)))
    }

    querySelector (selector: string): FakeNode | null {
        return this.querySelectorAll(selector)[0] ?? null
    }
}

const element = (spec: Spec): FakeNode => new FakeNode(spec, null)
const row = (title: string, description?: string): Spec => ({
    tag: 'div',
    classes: ['form-line'],
    children: [
        {
            tag: 'div',
            classes: ['header'],
            children: [
                { tag: 'div', classes: ['title'], text: title },
                ...(description ? [{ tag: 'div', classes: ['description'], text: description }] : []),
            ],
        },
        { tag: 'input' },
    ],
})

const terminal: SettingsSearchPage = { id: 'terminal', title: 'Terminal', hasRows: true }
const vault: SettingsSearchPage = { id: 'vault', title: 'Vault', hasRows: true }
const hotkeys: SettingsSearchPage = { id: 'hotkeys', title: 'Hotkeys', hasRows: false }
const terminalPageSpec: Spec = {
    tag: 'div',
    children: [
        { tag: 'h3', text: '  Rendering\n  ' },
        row('Frontend', 'Switches terminal frontend implementation (experimental)'),
        row('Scrollback', 'Number of lines kept in the buffer'),
        // a line without a title is no row of settings
        { tag: 'div', classes: ['form-line'], children: [{ tag: 'p', text: 'Something else entirely' }] },
        { tag: 'h3', text: 'Keyboard' },
        row('Use Alt as Meta key'),
        // a heading of any level tells the rows under it where they stand
        { tag: 'h5', text: 'Mouse' },
        // a title need not stand in a header
        { tag: 'div', classes: ['form-line'], children: [{ tag: 'span', classes: ['title'], text: 'Right click' }, { tag: 'select' }] },
    ],
}
const terminalPage = element(terminalPageSpec)
const nothingRendered = { root: element({ tag: 'div' }), destroy: () => undefined }

const setting = (title: string, description = '', section = '', order = 0, pageId = 'terminal', pageTitle = 'Terminal'): SettingsSearchEntry => ({
    kind: 'setting', pageId, pageTitle, title, description, section, order,
})
const titles = (entries: SettingsSearchEntry[]): string[] => entries.map(entry => entry.title)

test('the rows of settings are read off a page as it stands: each with its title, what it says of itself, and the heading before it', () => {
    const rows = readSettingRows(terminal, terminalPage)
    assert.deepEqual(rows, [
        { kind: 'setting', pageId: 'terminal', pageTitle: 'Terminal', title: 'Frontend', description: 'Switches terminal frontend implementation (experimental)', section: 'Rendering', order: 0 },
        { kind: 'setting', pageId: 'terminal', pageTitle: 'Terminal', title: 'Scrollback', description: 'Number of lines kept in the buffer', section: 'Rendering', order: 1 },
        { kind: 'setting', pageId: 'terminal', pageTitle: 'Terminal', title: 'Use Alt as Meta key', description: '', section: 'Keyboard', order: 2 },
        { kind: 'setting', pageId: 'terminal', pageTitle: 'Terminal', title: 'Right click', description: '', section: 'Mouse', order: 3 },
    ])
})

test('text is read with the spacing of its reading, not of the markup, and as one case when compared', () => {
    assert.equal(displayText('  Rendering\n  '), 'Rendering')
    assert.equal(displayText('Number   of\n lines\t kept '), 'Number of lines kept')
    assert.equal(displayText(undefined), '')
    assert.equal(searchText('  Number\n of LINES '), 'number of lines')
})

test('the rows of a page are found again as they were read, in the same order, by which one gone to is told from another', () => {
    const rows = settingRows(terminalPage)
    assert.deepEqual(rows.map(line => settingRowTitle(line)), ['Frontend', 'Scrollback', 'Use Alt as Meta key', 'Right click'])
    // at the places they were read at
    assert.deepEqual(readSettingRows(terminal, terminalPage).map(entry => settingRowTitle(rows[entry.order])), ['Frontend', 'Scrollback', 'Use Alt as Meta key', 'Right click'])
    // a page with nothing in it
    assert.deepEqual(settingRows(element({ tag: 'div' })), [])
    assert.equal(settingRows(element({ tag: 'div', children: [row('Bare')] })).length, 1)
})

test('the pages are read one after another, each rendered for the time it takes and done away with, the app given the time between', async () => {
    const rendered: string[] = []
    const destroyed: string[] = []
    let yields = 0
    const entries = await indexSettingsPages(
        [terminal, hotkeys, vault],
        settingsPage => {
            rendered.push(settingsPage.id)
            const root = settingsPage.id === 'vault'
                ? element({ tag: 'div', children: [{ tag: 'h3', text: 'Vault' }, row('Vault key', 'What unlocks the vault')] })
                : terminalPage
            return { root, destroy: () => { destroyed.push(settingsPage.id) } }
        },
        async () => { yields++ },
    )
    // gone into by its name alone, a page that is a list is not rendered
    assert.deepEqual(rendered, ['terminal', 'vault'])
    assert.deepEqual(destroyed, ['terminal', 'vault'])
    assert.equal(yields, 3)
    assert.deepEqual(entries?.map(entry => [entry.kind, entry.pageId, entry.title]), [
        ['page', 'terminal', 'Terminal'],
        ['setting', 'terminal', 'Frontend'],
        ['setting', 'terminal', 'Scrollback'],
        ['setting', 'terminal', 'Use Alt as Meta key'],
        ['setting', 'terminal', 'Right click'],
        ['page', 'hotkeys', 'Hotkeys'],
        ['page', 'vault', 'Vault'],
        ['setting', 'vault', 'Vault key'],
    ])
})

test('a page rendered in its own time is waited for', async () => {
    const entries = await indexSettingsPages([terminal], async () => ({ root: terminalPage, destroy: () => undefined }))
    assert.equal(entries?.length, 5)
})

test('a page that will not render is gone into by its name alone, the pages after it being read still', async () => {
    const entries = await indexSettingsPages([vault, terminal], settingsPage => {
        if (settingsPage.id === 'vault') {
            throw new Error('no vault today')
        }
        return { root: terminalPage, destroy: () => undefined }
    })
    assert.deepEqual(entries?.map(entry => `${entry.kind}:${entry.pageId}:${entry.title}`), [
        'page:vault:Vault',
        'page:terminal:Terminal',
        'setting:terminal:Frontend',
        'setting:terminal:Scrollback',
        'setting:terminal:Use Alt as Meta key',
        'setting:terminal:Right click',
    ])
})

test('a reading cut short, as by the settings being closed, comes to nothing, what was rendered being done away with', async () => {
    const destroyed: string[] = []
    const entries = await indexSettingsPages([terminal, vault], settingsPage => {
        if (settingsPage.id === 'vault') {
            return null
        }
        return { root: terminalPage, destroy: () => { destroyed.push(settingsPage.id) } }
    })
    assert.equal(entries, null)
    assert.deepEqual(destroyed, ['terminal'])
})

test('the entry of a page in itself: gone into by its name, at no place among rows', () => {
    assert.deepEqual(pageEntry(terminal), { kind: 'page', pageId: 'terminal', pageTitle: 'Terminal', title: 'Terminal', description: '', section: '', order: -1 })
    assert.equal(nothingRendered.root.textContent, '')
})

test('what is looked for is read as words, whatever the spacing and the case', () => {
    assert.deepEqual(searchWords('  Scrollback   LINES '), ['scrollback', 'lines'])
    assert.deepEqual(searchWords('  \n '), [])
    assert.deepEqual(searchWords('回滚'), ['回滚'])
})

test('a setting is listed when it says every word looked for, in its title, under its heading, or in what it says of itself', () => {
    const entries = [
        setting('Scrollback', 'Number of lines kept in the buffer', 'Rendering', 0),
        setting('Frontend', 'Switches terminal frontend implementation', 'Rendering', 1),
        setting('Use Alt as Meta key', '', 'Keyboard', 2),
        pageEntry(hotkeys),
    ]
    // both words: one in the title, one in what the row says of itself
    assert.deepEqual(titles(searchSettings(entries, 'scrollback lines')), ['Scrollback'])
    // one word left out by every setting: nothing
    assert.deepEqual(searchSettings(entries, 'scrollback zzz'), [])
    // one word under the heading
    assert.deepEqual(titles(searchSettings(entries, 'keyboard')), ['Use Alt as Meta key'])
    // the case and the spacing of the query are not its meaning
    assert.deepEqual(titles(searchSettings(entries, '  SCROLLBACK ')), ['Scrollback'])
    assert.deepEqual(searchSettings(entries, ''), [])
    assert.deepEqual(searchSettings(entries, '   '), [])
})

test('the best said comes first: in the title, before under the heading, before in what the row says of itself; as well said, in the order of the settings', () => {
    const entries = [
        // said in what it says of itself alone
        setting('Bells', 'A sound when the terminal or the keyboard wants attention', 'Sound', 0),
        setting('Paste on right click', '', 'Mouse', 1),
        setting('Keyboard shortcuts of the app', '', 'Window', 2),
        setting('Copy on select', 'Goes with the keyboard alone', 'Mouse', 3),
        setting('Input lag', '', 'Keyboard', 4),
        setting('Scroll on input', '', 'Keyboard', 5),
    ]
    assert.deepEqual(titles(searchSettings(entries, 'keyboard')), [
        'Keyboard shortcuts of the app',
        'Input lag',
        'Scroll on input',
        'Bells',
        'Copy on select',
    ])
    // every word has to be said: a title saying one of them is not enough
    assert.deepEqual(titles(searchSettings(entries, 'on input')), ['Scroll on input'])
})

test('a page is listed by its name alone, and before the rows; the page a row stands on says nothing for the row', () => {
    const entries = [
        setting('Keepalive interval', '', 'Connections', 0, 'ssh', 'SSH'),
        setting('Agent forwarding', '', 'Connections', 1, 'ssh', 'SSH'),
        pageEntry({ id: 'ssh', title: 'SSH', hasRows: true }),
        setting('SSH agent', '', 'Integration', 2, 'terminal-shell', 'Shell'),
    ]
    // the page by its name, then the row saying it itself: the other rows of the page say nothing of it
    assert.deepEqual(searchSettings(entries, 'ssh').map(entry => `${entry.kind}:${entry.title}`), ['page:SSH', 'setting:SSH agent'])
    // two words, one of them the page's own name: the row has to say both, and the page, which says but one, is left out
    assert.deepEqual(titles(searchSettings(entries, 'ssh agent')), ['SSH agent'])
    // the page is gone into, at no place among rows
    assert.equal(searchSettings(entries, 'ssh')[0].order, -1)
})

test('no more than fifty settings are listed, the best said of them', () => {
    const entries = Array.from({ length: 80 }, (_value, index) => setting(`Setting ${index}`, '', '', index))
    const hits = searchSettings(entries, 'setting')
    assert.equal(hits.length, 50)
    assert.deepEqual(titles(hits).slice(0, 3), ['Setting 0', 'Setting 1', 'Setting 2'])
})

test('the words looked for are cut out of a title as it is shown, the first to come first and the longer first at one place', () => {
    assert.deepEqual(markWords('Number of lines kept in the buffer', ['lines']), [
        { text: 'Number of ', marked: false },
        { text: 'lines', marked: true },
        { text: ' kept in the buffer', marked: false },
    ])
    // the case shown is kept, whatever the case looked for
    assert.deepEqual(markWords('Scrollback', ['SCROLLBACK']), [{ text: 'Scrollback', marked: true }])
    // both words, each where it comes
    assert.deepEqual(markWords('lines, lines of lines', ['of', 'lines']), [
        { text: 'lines', marked: true },
        { text: ', ', marked: false },
        { text: 'lines', marked: true },
        { text: ' ', marked: false },
        { text: 'of', marked: true },
        { text: ' ', marked: false },
        { text: 'lines', marked: true },
    ])
    // two words starting at one place: the longer is the one cut out
    assert.deepEqual(markWords('a scrollback', ['scroll', 'scrollback']), [
        { text: 'a ', marked: false },
        { text: 'scrollback', marked: true },
    ])
    // nothing looked for, or nothing to cut: the text as it is
    assert.deepEqual(markWords('Nothing here', ['zzz']), [{ text: 'Nothing here', marked: false }])
    assert.deepEqual(markWords('Anything', []), [{ text: 'Anything', marked: false }])
    assert.deepEqual(markWords('', ['zzz']), [])
})

test('the row gone to from the search is the one at its place when that still says the same, else the one saying its title wherever it stands now; nothing when the page has no such row', () => {
    const [frontend, scrollback, alt] = readSettingRows(terminal, terminalPage)
    // off the page as it was read: by place
    assert.equal(settingRowTitle(findSettingRow(terminalPage, frontend)!), 'Frontend')
    assert.equal(settingRowTitle(findSettingRow(terminalPage, alt)!), 'Use Alt as Meta key')
    // a row put in before, as on a page whose rows depend on the platform: found by what it says
    const withOneMore = element({ tag: 'div', children: [{ tag: 'h3', text: 'Rendering' }, row('Bell'), ...terminalPageSpec.children!] })
    assert.equal(settingRowTitle(findSettingRow(withOneMore, scrollback)!), 'Scrollback')
    // its own title cased or spaced otherwise than when read: still the same words
    const respaced = element({ tag: 'div', children: [row('  SCROLLBACK  ')] })
    assert.equal(settingRowTitle(findSettingRow(respaced, scrollback)!), 'SCROLLBACK')
    // gone from the page
    assert.equal(findSettingRow(element({ tag: 'div', children: [row('Other')] }), scrollback), null)
    assert.equal(findSettingRow(element({ tag: 'div' }), scrollback), null)
})

test('the row gone to is waited for as long as its page takes to show it, and no longer than said', async () => {
    // shown the third time it is asked
    let asks = 0
    const shown = await awaitSettingRow(() => (++asks < 3 ? null : terminalPage.querySelector('.form-line')), 1, 50)
    assert.equal(settingRowTitle(shown!), 'Frontend')
    assert.equal(asks, 3)
    // never shown: nothing, asked until the time is up
    asks = 0
    assert.equal(await awaitSettingRow(() => { asks++; return null }, 1, 10), null)
    assert.ok(asks >= 5 && asks <= 16, `asked ${asks} times`)
    // told to wait no more: it waits no more
    asks = 0
    assert.equal(await awaitSettingRow(() => { asks++; return null }, 1, 1000, () => asks > 1), null)
    assert.equal(asks, 2)
})

test('a hit carries its title cut where the words looked for are, for them to be marked; a word said elsewhere than in the title leaves the title whole', () => {
    const entries = [setting('Scrollback', 'Number of lines kept in the buffer', 'Rendering', 0)]
    assert.deepEqual(searchSettings(entries, 'scrollback')[0].titleParts, [{ text: 'Scrollback', marked: true }])
    assert.deepEqual(searchSettings(entries, 'lines')[0].titleParts, [{ text: 'Scrollback', marked: false }])
    // everything else about the setting is carried along
    assert.deepEqual(searchSettings(entries, 'lines')[0], {
        kind: 'setting', pageId: 'terminal', pageTitle: 'Terminal', title: 'Scrollback',
        description: 'Number of lines kept in the buffer', section: 'Rendering', order: 0,
        titleParts: [{ text: 'Scrollback', marked: false }],
    })
})

const profiles: SettingsSearchPage = { id: 'profiles', title: 'Profiles', hasRows: false }
const serialEditor = element({
    tag: 'div',
    children: [
        row('Device', 'The serial port to open'),
        row('Baud rate'),
        // a heading within the editor does not name the kind of connection
        { tag: 'h3', text: 'Advanced' },
        row('Parity'),
    ],
})

test('what a kind of connection has set in it is read off its editor as rows of the page of the profiles, under the kind\'s name, and at no place among that page\'s rows', () => {
    assert.deepEqual(readProfileSettingRows(profiles, 'Serial', serialEditor), [
        { kind: 'setting', pageId: 'profiles', pageTitle: 'Profiles', title: 'Device', description: 'The serial port to open', section: 'Serial', order: -1 },
        { kind: 'setting', pageId: 'profiles', pageTitle: 'Profiles', title: 'Baud rate', description: '', section: 'Serial', order: -1 },
        { kind: 'setting', pageId: 'profiles', pageTitle: 'Profiles', title: 'Parity', description: '', section: 'Serial', order: -1 },
    ])
})

test('looked for, what a kind of connection sets is found by what its rows say, listed under the kind\'s name, and goes to the page of the profiles', () => {
    const entries = [...readProfileSettingRows(profiles, 'Serial', serialEditor), ...readProfileSettingRows(profiles, 'SSH', element({ tag: 'div', children: [row('Jump host')] }))]
    const hits = searchSettings(entries, 'host')
    assert.deepEqual(hits.map(hit => [hit.title, hit.pageId, hit.pageTitle, hit.section]), [['Jump host', 'profiles', 'Profiles', 'SSH']])
    assert.deepEqual(hits[0].titleParts, [{ text: 'Jump ', marked: false }, { text: 'host', marked: true }])
    // a setting of the page itself goes to its row; one set in a profile, said by its place of -1, does not stand in one
    const baud = searchSettings(entries, 'baud')[0]
    assert.equal(baud.pageId, 'profiles')
    assert.equal(baud.order, -1)
    assert.equal(findSettingRow(serialEditor, baud), null)
})
