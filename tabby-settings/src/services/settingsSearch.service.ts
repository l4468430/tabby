import { Injectable } from '@angular/core'
import { ConfigService, LocaleService } from 'tabby-core'

import {
    readSettingRows,
    searchSettings,
    SettingsSearchEntry,
    SettingsSearchHit,
    SettingsSearchNode,
    SettingsSearchPage,
} from '../components/settingsSearch'

/**
 * What the search of the settings knows of its pages: the rows of settings of each, read off it
 * once rendered. Nothing is read until the search is first gone into. What was read is kept, and
 * goes on serving while being read anew, until a setting or the language has changed.
 */
@Injectable({ providedIn: 'root' })
export class SettingsSearchService {
    private entries: SettingsSearchEntry[] | null = null
    /** Whether a setting or the language changed since the pages were read, so that they may no longer say what was read */
    private stale = false
    private changes = 0
    private reading: Promise<void> | null = null

    constructor (config: ConfigService, locale: LocaleService) {
        config.changed$.subscribe(() => {
            this.changes++
            this.stale = true
        })
        locale.localeChanged$.subscribe(() => {
            this.changes++
            this.stale = true
        })
    }

    /** Whether the pages were read, and what was read may still be what they say */
    get upToDate (): boolean {
        return !!this.entries && !this.stale
    }

    /** The settings that say what is looked for; none before the pages were read */
    search (query: string): SettingsSearchHit[] {
        return this.entries ? searchSettings(this.entries, query) : []
    }

    /**
     * Has the pages read through `read` when they are not up to date, once at a time however many
     * ask at once. A reading that is cut short, as by the settings being closed, leaves what was
     * read before as it is, to be read anew the next time.
     */
    async ensureRead (read: () => Promise<SettingsSearchEntry[] | null>): Promise<void> {
        if (this.upToDate) {
            return
        }
        if (!this.reading) {
            const changes = this.changes
            this.reading = read()
                .then(entries => {
                    if (entries) {
                        this.entries = entries
                        // what changed while the pages were being read is not in what they said then
                        this.stale = this.changes !== changes
                    }
                })
                .finally(() => {
                    this.reading = null
                })
        }
        await this.reading
    }

    /**
     * Reads the rows of one page anew, off what is shown of it. For a page whose rows stand in the
     * settings themselves rather than in a component of their own, which has them only while shown.
     */
    rereadPage (page: SettingsSearchPage, root: SettingsSearchNode): void {
        if (!this.entries) {
            return
        }
        const at = this.entries.findIndex(entry => entry.pageId === page.id)
        if (at < 0) {
            return
        }
        // its name goes on heading what was read, where it stood
        this.entries = [
            ...this.entries.slice(0, at + 1),
            ...readSettingRows(page, root),
            ...this.entries.filter((entry, index) => index > at && entry.pageId !== page.id),
        ]
    }
}
