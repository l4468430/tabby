import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pageEntry, readSettingRows, SettingsSearchEntry, SettingsSearchPage } from '../src/components/settingsSearch'
// The service is an Angular one; its decorator is the framework's own, which loads here as it is.
// What the service is given, the configuration and the locale, are stood in for by hand.
import { SettingsSearchService } from '../src/services/settingsSearch.service'

/** A page as a tree, for a page read anew: a tag, classes, and text or children */
interface Spec {
    tag: string
    classes?: string[]
    text?: string
    children?: Spec[]
}

/** What the reading of a page needs of an element, for a page written out as a tree */
class FakeNode {
    private children: FakeNode[]

    constructor (private spec: Spec, private parent: FakeNode | null) {
        this.children = (spec.children ?? []).map(child => new FakeNode(child, this))
    }

    get tagName (): string { return this.spec.tag.toUpperCase() }

    get textContent (): string { return this.spec.text ?? this.children.map(child => child.textContent).join('') }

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

const row = (title: string): Spec => ({ tag: 'div', classes: ['form-line'], children: [{ tag: 'div', classes: ['header'], children: [{ tag: 'div', classes: ['title'], text: title }] }] })

/** What a change of a setting, or of the language, comes through */
class Changes {
    private handlers: (() => void)[] = []
    readonly $ = {
        subscribe: (handler: () => void) => {
            this.handlers.push(handler)
            return { unsubscribe: () => undefined }
        },
    }
    fire (): void {
        for (const handler of this.handlers) {
            handler()
        }
    }
}

/** A reading that is answered when the test says so */
function reading () {
    let resolve!: (entries: SettingsSearchEntry[] | null) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<SettingsSearchEntry[] | null>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

async function serviceWith (): Promise<{ service: SettingsSearchService, settings: Changes, language: Changes }> {
    const settings = new Changes()
    const language = new Changes()
    const service = new SettingsSearchService({ changed$: settings.$ } as never, { localeChanged$: language.$ } as never)
    return { service, settings, language }
}

const terminal: SettingsSearchPage = { id: 'terminal', title: 'Terminal', hasRows: true }
const readOnce = (titles: string[]): SettingsSearchEntry[] => [pageEntry(terminal), ...readSettingRows(terminal, new FakeNode({ tag: 'div', children: titles.map(row) }, null) as never)]

test('nothing is read until the search asks: the pages are not up to date, and nothing is found', async () => {
    const { service } = await serviceWith()
    let reads = 0
    assert.equal(service.upToDate, false)
    await service.ensureRead(async () => { reads++; return null })
    assert.equal(reads, 1)
})

test('the asking reads the pages once, however many ask at once, and from then on they are up to date and serve', async () => {
    const { service } = await serviceWith()
    const pending = reading()
    let reads = 0
    const read = async () => { reads++; return pending.promise }
    const asked = [service.ensureRead(read), service.ensureRead(read)]
    // while being read, what was asked is not answered yet
    assert.deepEqual(service.search('scrollback'), [])
    pending.resolve(readOnce(['Scrollback', 'Frontend']))
    await Promise.all(asked)
    assert.equal(reads, 1)
    assert.equal(service.upToDate, true)
    assert.deepEqual(service.search('scrollback').map(hit => hit.title), ['Scrollback'])
    // asked again, nothing is read
    await service.ensureRead(read)
    assert.equal(reads, 1)
})

test('once a setting changed, the pages are read anew at the next asking; what was read serves until then', async () => {
    const { service, settings } = await serviceWith()
    let reads = 0
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback']) })
    settings.fire()
    assert.equal(service.upToDate, false)
    // still found meanwhile
    assert.deepEqual(service.search('scrollback').map(hit => hit.title), ['Scrollback'])
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback', 'Frontend']) })
    assert.equal(reads, 2)
    assert.equal(service.upToDate, true)
    assert.deepEqual(service.search('frontend').map(hit => hit.title), ['Frontend'])
})

test('a change of the language goes the same way', async () => {
    const { service, language } = await serviceWith()
    let reads = 0
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback']) })
    language.fire()
    assert.equal(service.upToDate, false)
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback']) })
    assert.equal(reads, 2)
    assert.equal(service.upToDate, true)
})

test('a reading cut short, as by the settings being closed, leaves what was read to serve, to be read anew the next time', async () => {
    const { service, settings } = await serviceWith()
    let reads = 0
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback']) })
    settings.fire()
    await service.ensureRead(async () => { reads++; return null })
    assert.equal(reads, 2)
    assert.equal(service.upToDate, false)
    assert.deepEqual(service.search('scrollback').map(hit => hit.title), ['Scrollback'])
    await service.ensureRead(async () => { reads++; return readOnce(['Scrollback', 'Frontend']) })
    assert.equal(reads, 3)
    assert.equal(service.upToDate, true)
})

test('cut short before anything was read, nothing is kept and nothing is found', async () => {
    const { service } = await serviceWith()
    await service.ensureRead(async () => null)
    assert.equal(service.upToDate, false)
    assert.deepEqual(service.search('scrollback'), [])
})

test('a change that comes while the pages are being read is not in what they said: they are read anew the next time', async () => {
    const { service, settings } = await serviceWith()
    const pending = reading()
    const asking = service.ensureRead(async () => pending.promise)
    settings.fire()
    pending.resolve(readOnce(['Scrollback']))
    await asking
    assert.equal(service.upToDate, false)
})

test('a reading that fails is asked of again the next time, and is not asked of twice at once meanwhile', async () => {
    const { service } = await serviceWith()
    const failing = reading()
    let reads = 0
    const read = async () => { reads++; return reads === 1 ? failing.promise : readOnce(['Scrollback']) }
    const asking = service.ensureRead(read)
    failing.reject(new Error('a page would not render'))
    await assert.rejects(asking)
    assert.equal(service.upToDate, false)
    await service.ensureRead(read)
    assert.equal(reads, 2)
    assert.equal(service.upToDate, true)
})

test('a page is read anew off what is shown of it, its rows where they stood', async () => {
    const { service } = await serviceWith()
    const vault: SettingsSearchPage = { id: 'vault', title: 'Vault', hasRows: true }
    const shown = (titles: string[]) => new FakeNode({ tag: 'div', children: titles.map(row) }, null)
    await service.ensureRead(async () => [
        pageEntry(terminal), ...readSettingRows(terminal, shown(['Scrollback']) as never),
        pageEntry(vault),
        ...readSettingRows(vault, shown(['Vault key']) as never),
    ])
    service.rereadPage(vault, shown(['Vault key', 'Passphrase']) as never)
    // the rows of a page say nothing of its name: each is found by what it says itself
    assert.deepEqual(service.search('vault').map(hit => hit.title), ['Vault', 'Vault key'])
    assert.deepEqual(service.search('passphrase').map(hit => hit.title), ['Passphrase'])
    // a row gone from what is shown is gone from what was read
    service.rereadPage(vault, shown(['Passphrase']) as never)
    assert.deepEqual(service.search('vault').map(hit => hit.title), ['Vault'])
    assert.deepEqual(service.search('passphrase').map(hit => hit.title), ['Passphrase'])
    // the other pages are left as they were read
    assert.deepEqual(service.search('scrollback').map(hit => hit.title), ['Scrollback'])
})

test('a page is not read anew before anything was read, nor when it is none of the pages', async () => {
    const { service } = await serviceWith()
    const vault: SettingsSearchPage = { id: 'vault', title: 'Vault', hasRows: true }
    service.rereadPage(terminal, new FakeNode({ tag: 'div', children: [row('Scrollback')] }, null) as never)
    assert.deepEqual(service.search('scrollback'), [])
    await service.ensureRead(async () => [pageEntry(terminal)])
    service.rereadPage(vault, new FakeNode({ tag: 'div', children: [row('Vault key')] }, null) as never)
    assert.deepEqual(service.search('vault'), [])
})
