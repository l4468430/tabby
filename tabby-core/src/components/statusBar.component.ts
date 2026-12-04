import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Inject, NgZone, OnDestroy, Optional } from '@angular/core'
import { Subject } from 'rxjs'
import { debounceTime } from 'rxjs/operators'
import { StatusBarItem, StatusBarItemProvider } from '../api/statusBarProvider'

/**
 * A status bar entry as it is shown. Its provider is read once per refresh; from then on these are
 * plain values, so that the view goes through no function of a provider each time it is checked.
 */
export interface StatusBarItemView {
    /** Tells entries apart from one refresh to the next, so that each keeps its element */
    key: string
    text: string
    tooltip: string
    classes: string[]
    click?: () => void
}

/** @hidden */
@Component({
    selector: 'status-bar',
    templateUrl: './statusBar.component.pug',
    styleUrls: ['./statusBar.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusBarComponent implements OnDestroy {
    /** The entries to show, without the ones that have no text right now */
    items: StatusBarItemView[] = []
    /** Changes whenever the entries need to be re-read */
    readonly itemChange = new Subject<void>()
    private readonly timer: ReturnType<typeof setInterval>

    constructor (
        zone: NgZone,
        private changeDetector: ChangeDetectorRef,
        @Optional() @Inject(StatusBarItemProvider) providers: StatusBarItemProvider[],
    ) {
        // entry texts are read from the providers rather than pushed by them, so that nothing
        // has to be wired up for a provider to work; a few times a second is plenty.
        // The reading happens outside Angular's zone, and the app is only told when something
        // to display actually changed, so that the bar costs nothing while it stands still.
        let shown = ''
        const refresh = async () => {
            const lists = await Promise.all(providers.map(provider => Promise.resolve(provider.provide()).catch((): StatusBarItem[] => [])))
            // the provider's place in the list is part of each entry's key: ids are unique per provider only
            const entries: { view: StatusBarItemView, weight: number }[] = []
            lists.forEach((provided, providerIndex) => {
                for (const item of provided) {
                    const text = item.text()
                    if (!text) {
                        continue
                    }
                    entries.push({
                        weight: item.weight ?? 0,
                        view: {
                            key: `${providerIndex}:${item.id}`,
                            text,
                            tooltip: item.tooltip?.() ?? '',
                            classes: (item.class?.() ?? '').split(/\s+/).filter(Boolean),
                            click: item.click,
                        },
                    })
                }
            })
            entries.sort((a, b) => a.weight - b.weight)
            const items = entries.map(entry => entry.view)
            const signature = JSON.stringify(items.map(item => [item.key, item.text, item.classes.join(' '), item.tooltip]))
            if (signature === shown) {
                return
            }
            shown = signature
            zone.run(() => {
                this.items = items
                // the bar is checked only when marked: a refresh is no event of the view's
                this.changeDetector.markForCheck()
            })
        }
        this.itemChange.pipe(debounceTime(150)).subscribe(() => { refresh().catch(() => null) })
        // The readings are made outside Angular's zone, and the bar is shown or hidden by a
        // setting: the timer is kept, and stopped when the bar goes, or the readings would go on
        this.timer = zone.runOutsideAngular(() => setInterval(() => { refresh().catch(() => null) }, 500))
    }

    ngOnDestroy (): void {
        clearInterval(this.timer)
    }

    /**
     * The identity of an entry between refreshes, so that its element is updated in place.
     * Without it every refresh would destroy and recreate all the entries, which replaces the
     * element under the mouse: a click whose press and release straddle a refresh is then lost,
     * and the tooltip under a resting pointer starts over. Ids are unique per provider only,
     * so the index of the provider is part of the key.
     */
    trackByKey (_index: number, item: StatusBarItemView): string {
        return item.key
    }

    /** Makes the entries be read again, e.g. after a click */
    touch (): void {
        this.itemChange.next()
    }
}
