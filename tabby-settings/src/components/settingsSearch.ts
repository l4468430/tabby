/** A settings page as the search sees it */
export interface SettingsSearchPage {
    id: string
    /** Its name as the sidebar shows it */
    title: string
    /**
     * Whether the page is made of rows of settings, which the search reads off it. A page that is a
     * list of its own, of hotkeys or plugins, or one that reaches out to something when it starts,
     * is gone into by its name alone.
     */
    hasRows: boolean
}

/** A row of settings as read off a rendered page, or a page in itself */
export interface SettingsSearchEntry {
    kind: 'setting' | 'page'
    pageId: string
    pageTitle: string
    title: string
    /** What the row says of itself under its title; '' when nothing */
    description: string
    /** The heading the row stands under; '' under none, and for a page */
    section: string
    /** Where the row stands among the page's rows, by which it is found again when gone to; -1 for a page */
    order: number
}

/** What a search lists: an entry, with the words looked for cut out of its title to be marked */
export interface SettingsSearchHit extends SettingsSearchEntry {
    titleParts: { text: string, marked: boolean }[]
}

/** What reading a rendered page needs of the elements it is made of; an element of the page is one */
export interface SettingsSearchNode {
    textContent: string | null
    tagName?: string
    querySelector: (selector: string) => SettingsSearchNode | null
    querySelectorAll: (selector: string) => ArrayLike<SettingsSearchNode>
}

/** A page rendered out of sight to be read, and how to do away with it again once it is */
export interface SettingsSearchRendered {
    root: SettingsSearchNode
    destroy: () => void
}

export const SETTINGS_ROW_SELECTOR = '.form-line'
const TITLE_SELECTOR = '.header .title, .title'
const DESCRIPTION_SELECTOR = '.header .description, .description'
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6'

/** How many settings a search lists at the most */
const HIT_LIMIT = 50

/** Text as the list shows it: with the spacing it is read with, not the spacing of the markup */
export function displayText (text: string | null | undefined): string {
    return (text ?? '').replace(/\s+/g, ' ').trim()
}

/** Text as the search compares it: shown text, in one case */
export function searchText (text: string | null | undefined): string {
    return displayText(text).toLowerCase()
}

/** The words looked for: what the query says once it is read as text */
export function searchWords (query: string): string[] {
    return searchText(query).split(' ').filter(Boolean)
}

const says = (text: string, word: string): boolean => searchText(text).includes(word)

/** The rows of settings of a rendered page: the lines that have a title, in the order they stand */
export function settingRows (root: SettingsSearchNode): SettingsSearchNode[] {
    return Array.from(root.querySelectorAll(SETTINGS_ROW_SELECTOR)).filter(line => line.querySelector(TITLE_SELECTOR))
}

/** The title of a row of settings as it stands on the page */
export function settingRowTitle (row: SettingsSearchNode): string {
    return displayText(row.querySelector(TITLE_SELECTOR)?.textContent)
}

/**
 * The row a hit stands for among the rows of its page as shown: the one at its place when that
 * says the same, else the one saying its title. Null when the page has no such row, and for what
 * stands in no row of a page, as what is set in each profile.
 */
export function findSettingRow (root: SettingsSearchNode, hit: SettingsSearchEntry): SettingsSearchNode | null {
    if (hit.order < 0) {
        return null
    }
    const rows = settingRows(root)
    const title = searchText(hit.title)
    // the page may have fewer rows than when it was read: cast, as the list does not say so
    const atPlace = rows[hit.order] as SettingsSearchNode | undefined
    if (atPlace && searchText(settingRowTitle(atPlace)) === title) {
        return atPlace
    }
    return rows.find(row => searchText(settingRowTitle(row)) === title) ?? null
}

/**
 * Waits for the row gone to from the search to stand on its page, which takes a moment, and
 * sometimes more than one for a page whose rows come in late. Asks `find` every `intervalMs`
 * milliseconds and gives the row once it is there; null when it has not come within `timeoutMs`
 * milliseconds, or when `stopped` says to wait no more.
 */
export async function awaitSettingRow (
    find: () => SettingsSearchNode | null,
    intervalMs: number,
    timeoutMs: number,
    stopped?: () => boolean,
): Promise<SettingsSearchNode | null> {
    for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
        await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
        if (stopped?.()) {
            return null
        }
        const row = find()
        if (row) {
            return row
        }
    }
    return null
}

/** The entry of a page in itself, to be gone into by its name */
export function pageEntry (page: SettingsSearchPage): SettingsSearchEntry {
    return {
        kind: 'page',
        pageId: page.id,
        pageTitle: page.title,
        title: page.title,
        description: '',
        section: '',
        order: -1,
    }
}

/**
 * Reads the rows of settings off a rendered page, each with the heading it stands under. A line
 * without a title is no row of settings, and is passed over.
 */
export function readSettingRows (page: SettingsSearchPage, root: SettingsSearchNode): SettingsSearchEntry[] {
    const rows: SettingsSearchEntry[] = []
    let section = ''
    // the headings and the rows as they come, so that each row is told the heading before it
    for (const node of Array.from(root.querySelectorAll(`${HEADING_SELECTOR}, ${SETTINGS_ROW_SELECTOR}`))) {
        if (/^H[1-6]$/.test(node.tagName ?? '')) {
            section = displayText(node.textContent)
            continue
        }
        const title = node.querySelector(TITLE_SELECTOR)
        if (!title) {
            continue
        }
        rows.push({
            kind: 'setting',
            pageId: page.id,
            pageTitle: page.title,
            title: displayText(title.textContent),
            description: displayText(node.querySelector(DESCRIPTION_SELECTOR)?.textContent),
            section,
            order: rows.length,
        })
    }
    return rows
}

/**
 * Reads the rows of settings of one kind of connection off its editor, rendered out of sight. They
 * are entries of the page of the profiles, said to stand under the kind's name: they are set in each
 * profile of that kind. None is a row of that page, so none is pointed out when gone to.
 */
export function readProfileSettingRows (profilesPage: SettingsSearchPage, kindName: string, root: SettingsSearchNode): SettingsSearchEntry[] {
    return readSettingRows(profilesPage, root).map(entry => ({ ...entry, section: kindName, order: -1 }))
}

/**
 * Reads the pages one after another, each rendered out of sight by `renderPage` for the time it
 * takes and done away with again, giving the app the time between one and the next. A page that
 * cannot be rendered costs its name alone: what fails is passed over.
 *
 * Returns null when the reading is cut short, `renderPage` having nothing left to render with, as
 * when the settings are closed meanwhile.
 */
export async function indexSettingsPages (
    pages: readonly SettingsSearchPage[],
    renderPage: (page: SettingsSearchPage) => SettingsSearchRendered | null | Promise<SettingsSearchRendered | null>,
    yieldToApp: () => Promise<void> = () => new Promise<void>(resolve => setTimeout(resolve, 0)),
): Promise<SettingsSearchEntry[] | null> {
    const entries: SettingsSearchEntry[] = []
    for (const page of pages) {
        await yieldToApp()
        entries.push(pageEntry(page))
        if (!page.hasRows) {
            continue
        }
        let rendered: SettingsSearchRendered | null = null
        try {
            rendered = await renderPage(page)
        } catch {
            // a page that will not render is gone into by its name alone
            continue
        }
        if (!rendered) {
            return null
        }
        entries.push(...readSettingRows(page, rendered.root))
        rendered.destroy()
    }
    return entries
}

/**
 * The text cut where the words looked for are, into what is one of them and what is not. The first
 * word to come is cut out first, the longer one first where two start at one place.
 */
export function markWords (text: string, words: readonly string[]): { text: string, marked: boolean }[] {
    // said as the text is compared, whatever case they were given in
    const lookedFor = words.map(word => searchText(word)).filter(Boolean)
    const parts: { text: string, marked: boolean }[] = []
    let rest = text
    while (rest) {
        // lowered only: cut where the text says a word, the places have to be the text's own, spacing kept
        const lowered = rest.toLowerCase()
        let found: { word: string, at: number } | null = null
        for (const word of lookedFor) {
            const at = lowered.indexOf(word)
            if (at >= 0 && (!found || at < found.at || (at === found.at && word.length > found.word.length))) {
                found = { word, at }
            }
        }
        if (!found) {
            parts.push({ text: rest, marked: false })
            break
        }
        if (found.at > 0) {
            parts.push({ text: rest.slice(0, found.at), marked: false })
        }
        parts.push({ text: rest.slice(found.at, found.at + found.word.length), marked: true })
        rest = rest.slice(found.at + found.word.length)
    }
    return parts
}

/**
 * How well an entry says the words looked for, every one of them; -1 when it leaves any out. A page
 * says them in its name alone. A row says them in its title, under its heading, or in what it says
 * of itself, a word in the title counting the most.
 */
function scoreEntry (entry: SettingsSearchEntry, words: readonly string[]): number {
    if (entry.kind === 'page') {
        return words.every(word => says(entry.title, word)) ? 100 : -1
    }
    let score = 0
    for (const word of words) {
        if (says(entry.title, word)) {
            score += 3
        } else if (says(entry.section, word)) {
            score += 2
        } else if (says(entry.description, word)) {
            score += 1
        } else {
            return -1
        }
    }
    return score
}

/**
 * The settings that say every word looked for, the best said first and, as well said, in the order
 * they stand in the settings.
 */
export function searchSettings (entries: readonly SettingsSearchEntry[], query: string): SettingsSearchHit[] {
    const words = searchWords(query)
    if (!words.length) {
        return []
    }
    const scored: { hit: SettingsSearchHit, score: number, at: number }[] = []
    entries.forEach((entry, at) => {
        const score = scoreEntry(entry, words)
        if (score < 0) {
            return
        }
        scored.push({ hit: { ...entry, titleParts: markWords(entry.title, words) }, score, at })
    })
    return scored.sort((a, b) => b.score - a.score || a.at - b.at).map(x => x.hit).slice(0, HIT_LIMIT)
}
