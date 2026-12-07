/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import * as yaml from 'js-yaml'
import { debounce } from 'utils-decorators/dist/esm/debounce/debounce'
import { Component, ComponentRef, ChangeDetectorRef, ElementRef, Inject, Input, HostBinding, Injector, ViewChild, ViewContainerRef } from '@angular/core'
import { NgbNav } from '@ng-bootstrap/ng-bootstrap'
import {
    ConfigService,
    BaseTabComponent,
    HostAppService,
    Platform,
    HomeBaseService,
    UpdaterService,
    PlatformService,
    HostWindowService,
    AppService,
    LocaleService,
    TranslateService,
    PartialProfile,
    Profile,
    ProfileProvider,
    ProfileSettingsComponent,
    ProfilesService,
} from 'tabby-core'

import { SettingsTabProvider } from '../api'
import { SettingsSearchService } from '../services/settingsSearch.service'
import { ReleaseNotesComponent } from './releaseNotesTab.component'
import {
    awaitSettingRow,
    findSettingRow,
    indexSettingsPages,
    readProfileSettingRows,
    SettingsSearchEntry,
    SettingsSearchHit,
    SettingsSearchPage,
    SettingsSearchRendered,
} from './settingsSearch'

/** The page whose content stands in the settings tab itself, in no component of its own */
const APPLICATION_PAGE = 'application'
/** The page of the list of the profiles, where the settings of each kind of connection are gone to */
const PROFILES_PAGE = 'profiles'

/**
 * The pages gone into by their name alone, none of their rows being read for the search: those
 * that are a list of their own, and the one that tries its connection when it starts.
 */
const PAGES_BY_NAME_ALONE = new Set(['hotkeys', 'plugins', 'profiles', 'terminal-color-scheme', 'config-sync', 'config-file'])

/** How long the row gone to from the search is waited for to stand on the screen */
const PAGE_RENDER_TIMEOUT = 2000

/** The class that points a row of settings out for a moment, and for how long it does */
const SEARCH_HIT_CLASS = 'settings-search-hit'
const SEARCH_HIT_DURATION = 2500

/** @hidden */
@Component({
    selector: 'settings-tab',
    templateUrl: './settingsTab.component.pug',
    styleUrls: [
        './settingsTab.component.scss',
    ],
})
export class SettingsTabComponent extends BaseTabComponent {
    @Input() activeTab: string
    Platform = Platform
    configDefaults: any
    configFile: string
    isShellIntegrationInstalled = false
    checkingForUpdate = false
    updateAvailable = false
    showConfigDefaults = false
    allLanguages = LocaleService.allLanguages
    @HostBinding('class.pad-window-controls') padWindowControls = false

    /** What is looked for among the settings; while something is, the sidebar lists the settings saying it where it lists the pages */
    searchQuery = ''
    searchHits: SettingsSearchHit[] = []
    selectedSearchHit = 0
    /**
     * Whether the pages are being read for the search, which goes on once the search box is first
     * gone into. The list keeps quiet meanwhile, saying nothing of no matching setting.
     */
    searchIndexing = false

    @ViewChild('nav') nav?: NgbNav
    // The anchor is a template within the host, not the host itself: a page is created at the
    // anchor, beside it were it an element, in the settings and in sight.
    @ViewChild('settingsSearchAnchor', { read: ViewContainerRef }) searchHost?: ViewContainerRef
    @ViewChild('settingsSearchHost') searchHostElement?: ElementRef<HTMLElement>
    @ViewChild('settingsSearchInput') searchInput?: ElementRef<HTMLInputElement>
    @ViewChild('settingsSearchResults') searchResults?: ElementRef<HTMLElement>

    /** Set once the settings are closed, for the reading of the pages to stop where it is */
    private searchClosed = false

    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        public hostWindow: HostWindowService,
        public homeBase: HomeBaseService,
        public platform: PlatformService,
        public locale: LocaleService,
        public updater: UpdaterService,
        private app: AppService,
        @Inject(SettingsTabProvider) public settingsProviders: SettingsTabProvider[],
        @Inject(ProfileProvider) private profileProviders: ProfileProvider<Profile>[],
        private profilesService: ProfilesService,
        private translate: TranslateService,
        injector: Injector,
        private element: ElementRef<HTMLElement>,
        private cdr: ChangeDetectorRef,
        private settingsSearch: SettingsSearchService,
    ) {
        super(injector)
        this.setTitle(translate.instant(_('Settings')))
        this.settingsProviders = config.enabledServices(this.settingsProviders)
        this.settingsProviders = this.settingsProviders.filter(x => !!x.getComponentType())
        this.settingsProviders.sort((a, b) => a.weight - b.weight + a.title.localeCompare(b.title))

        this.configDefaults = yaml.dump(config.getDefaults())

        const onConfigChange = () => {
            this.configFile = config.readRaw()
            this.padWindowControls = hostApp.platform === Platform.macOS
                && config.store.appearance.tabsLocation !== 'top'
        }

        this.subscribeUntilDestroyed(config.changed$, onConfigChange)
        onConfigChange()
    }

    async ngOnInit () {
        this.isShellIntegrationInstalled = await this.platform.isShellIntegrationInstalled()
    }

    async toggleShellIntegration () {
        if (!this.isShellIntegrationInstalled) {
            await this.platform.installShellIntegration()
        } else {
            await this.platform.uninstallShellIntegration()
        }
        this.isShellIntegrationInstalled = await this.platform.isShellIntegrationInstalled()
    }

    ngOnDestroy () {
        this.config.save()
        this.searchClosed = true
    }

    /** The page shown, as the tab bar of the settings tells it */
    private get shownPageId (): string {
        return this.nav?.activeId ?? ''
    }

    /**
     * Whether the settings are closed. Asked through a method: the reading of the pages goes on
     * over several moments, in each of which the settings may be closed since the one before.
     */
    private searchIsClosed (): boolean {
        return this.searchClosed
    }

    /** The pages of the settings as the search sees them, in the order of the sidebar */
    private searchPages (): SettingsSearchPage[] {
        const byNameAlone = PAGES_BY_NAME_ALONE
        const pages = this.settingsProviders.map(page => ({
            id: page.id,
            title: this.translate.instant(page.title),
            hasRows: !byNameAlone.has(page.id),
        }))
        return [
            { id: APPLICATION_PAGE, title: this.translate.instant('Application'), hasRows: true },
            ...pages,
            { id: 'config-file', title: this.translate.instant('Config file'), hasRows: false },
        ]
    }

    /** Reads the pages for the search when they were not read, or a setting or the language changed since; not before the search is gone into */
    private async readPagesForSearch (): Promise<void> {
        if (this.searchIndexing || this.searchIsClosed() || this.settingsSearch.upToDate) {
            return
        }
        this.searchIndexing = true
        try {
            await this.settingsSearch.ensureRead(async () => {
                const pages = await indexSettingsPages(this.searchPages(), page => this.renderPageForSearch(page))
                if (!pages) {
                    return null
                }
                const kinds = await this.readProfileKindsForSearch()
                return kinds ? [...pages, ...kinds] : null
            })
        } catch (error) {
            console.error('The pages could not be read for the search of the settings', error)
        } finally {
            this.searchIndexing = false
            // what was read may say what is looked for
            this.runSearch()
            if (!this.searchIsClosed()) {
                this.cdr.detectChanges()
            }
        }
    }

    /**
     * Renders a page out of sight to be read, and says how to do away with it again. Null once
     * the settings are closed. The page whose content stands in the settings tab itself has no
     * component to render: it is read off what is shown of it, while it is shown.
     */
    private async renderPageForSearch (page: SettingsSearchPage): Promise<SettingsSearchRendered | null> {
        if (this.searchIsClosed() || !this.searchHost || !this.searchHostElement) {
            return null
        }
        // the host itself, with nothing rendered in it, is a page without rows
        const nothing = { root: this.searchHostElement.nativeElement, destroy: () => undefined }
        if (page.id === APPLICATION_PAGE) {
            return { ...nothing, root: this.shownPageRoot(page.id) ?? nothing.root }
        }
        const componentType = this.settingsProviders.find(provider => provider.id === page.id)?.getComponentType()
        if (!componentType) {
            return nothing
        }
        const component = this.searchHost.createComponent(componentType)
        component.changeDetectorRef.detectChanges()
        // what the page starts on its own is given the time to come in
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        if (this.searchIsClosed()) {
            component.destroy()
            return null
        }
        component.changeDetectorRef.detectChanges()
        return { root: component.location.nativeElement, destroy: () => component.destroy() }
    }

    /**
     * Reads what each kind of connection has set in it, off the editor of its profiles rendered out
     * of sight, as the page of the profiles says none of it: the settings of a serial port, of an
     * SSH connection, are those of each profile. A new profile of the kind is the one edited, so
     * what is read is what the kind sets by default. A kind whose editor will not render is passed
     * over. Null once the settings are closed.
     */
    private async readProfileKindsForSearch (): Promise<SettingsSearchEntry[] | null> {
        const page = this.searchPages().find(candidate => candidate.id === PROFILES_PAGE)
        if (!page) {
            return []
        }
        const entries: SettingsSearchEntry[] = []
        for (const provider of this.config.enabledServices(this.profileProviders)) {
            if (!provider.settingsComponent) {
                continue
            }
            await new Promise<void>(resolve => setTimeout(resolve, 0))
            if (this.searchIsClosed() || !this.searchHost) {
                return null
            }
            let component: ComponentRef<ProfileSettingsComponent<Profile, ProfileProvider<Profile>>> | null = null
            try {
                component = this.searchHost.createComponent(provider.settingsComponent)
                component.instance.profile = this.profilesService.getConfigProxyForProfile({ type: provider.id, name: '', options: {} } as PartialProfile<Profile>)
                component.changeDetectorRef.detectChanges()
                // what the editor starts on its own is given the time to come in
                await new Promise<void>(resolve => setTimeout(resolve, 0))
                if (this.searchIsClosed()) {
                    return null
                }
                component.changeDetectorRef.detectChanges()
                entries.push(...readProfileSettingRows(page, this.translate.instant(provider.name), component.location.nativeElement))
            } catch (error) {
                console.warn('The settings of a kind of profile could not be read for the search of the settings', error)
            } finally {
                component?.destroy()
            }
        }
        return entries
    }

    /** Told by the tab bar of the settings which page is shown. The page standing in the settings themselves is read for the search while it is shown */
    onSettingsPageChange (pageId: string): void {
        if (pageId !== APPLICATION_PAGE || this.searchIsClosed()) {
            return
        }
        // the page takes a moment to stand on the screen
        setTimeout(() => {
            if (this.searchIsClosed()) {
                return
            }
            const page = this.searchPages().find(candidate => candidate.id === pageId)
            const root = this.shownPageRoot(pageId)
            if (page && root) {
                this.settingsSearch.rereadPage(page, root)
                this.runSearch()
            }
        }, 60)
    }

    /** The search box is gone into: the pages are read for it if they were not */
    onSearchFocus (): void {
        void this.readPagesForSearch()
    }

    onSearchQueryChange (): void {
        this.selectedSearchHit = 0
        this.runSearch()
    }

    private runSearch (): void {
        this.searchHits = this.settingsSearch.search(this.searchQuery)
        if (this.selectedSearchHit >= this.searchHits.length) {
            this.selectedSearchHit = 0
        }
    }

    clearSearch (): void {
        this.searchQuery = ''
        this.onSearchQueryChange()
    }

    /** The arrows choose among what is listed and Enter goes to the one chosen; Escape empties the box, or leaves it when it is empty */
    onSearchKeydown (event: KeyboardEvent): void {
        if (event.isComposing) {
            return
        }
        const count = this.searchHits.length
        if (event.key === 'Escape') {
            event.preventDefault()
            if (this.searchQuery) {
                this.clearSearch()
            } else {
                this.searchInput?.nativeElement.blur()
            }
        } else if (event.key === 'ArrowDown' && count) {
            event.preventDefault()
            this.selectedSearchHit = (this.selectedSearchHit + 1) % count
            this.keepSelectedHitInView()
        } else if (event.key === 'ArrowUp' && count) {
            event.preventDefault()
            this.selectedSearchHit = (this.selectedSearchHit - 1 + count) % count
            this.keepSelectedHitInView()
        } else if (event.key === 'Enter' && count) {
            event.preventDefault()
            void this.openSearchHit(this.searchHits[this.selectedSearchHit])
        }
    }

    /** Goes from the search to a setting: its page is shown, and its row pointed out once it stands on the screen. What is set in a profile is gone to the page of the profiles, where it is edited in each */
    async openSearchHit (hit: SettingsSearchHit): Promise<void> {
        this.activeTab = hit.pageId
        if (hit.kind === 'page' || hit.order < 0) {
            return
        }
        if (!this.searchPages().some(page => page.id === hit.pageId)) {
            return
        }
        const row = await awaitSettingRow(
            () => {
                const root = this.shownPageRoot(hit.pageId)
                return root ? findSettingRow(root, hit) : null
            },
            40,
            PAGE_RENDER_TIMEOUT,
            () => this.searchIsClosed(),
        )
        if (row) {
            this.pointAt(row as HTMLElement)
        }
    }

    /** The element holding what is shown of the page that is shown, when that is `pageId` */
    private shownPageRoot (pageId: string): HTMLElement | null {
        if (this.shownPageId !== pageId) {
            return null
        }
        return this.element.nativeElement.querySelector<HTMLElement>('.tab-content > .tab-pane.active')
    }

    private keepSelectedHitInView (): void {
        this.searchResults?.nativeElement.children[this.selectedSearchHit]?.scrollIntoView({ block: 'nearest' })
    }

    /** Brings a row of settings into view, points it out for a moment, and puts the keyboard in its first control */
    private pointAt (row: HTMLElement): void {
        row.scrollIntoView({ block: 'center' })
        // taken off and put back, the pointing out starts over when gone to twice running
        row.classList.remove(SEARCH_HIT_CLASS)
        void row.offsetWidth
        row.classList.add(SEARCH_HIT_CLASS)
        setTimeout(() => row.classList.remove(SEARCH_HIT_CLASS), SEARCH_HIT_DURATION)
        row.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea, button, [tabindex]')?.focus({ preventScroll: true })
    }

    restartApp () {
        this.hostApp.relaunch()
    }

    @debounce(500)
    saveConfiguration (requireRestart?: boolean) {
        this.config.save()
        if (requireRestart) {
            this.config.requestRestart()
        }
    }

    saveConfigFile () {
        if (this.isConfigFileValid()) {
            this.config.writeRaw(this.configFile)
        }
    }

    showConfigFile () {
        this.platform.showItemInFolder(this.platform.getConfigPath()!)
    }

    isConfigFileValid () {
        try {
            yaml.load(this.configFile)
            return true
        } catch {
            return false
        }
    }

    async checkForUpdates () {
        this.checkingForUpdate = true
        this.updateAvailable = await this.updater.check()
        this.checkingForUpdate = false
    }

    showReleaseNotes () {
        this.app.openNewTabRaw({
            type: ReleaseNotesComponent,
        })
    }
}
