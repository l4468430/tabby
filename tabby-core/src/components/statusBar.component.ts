import { Component, Inject, NgZone, Optional } from '@angular/core'
import { Subject } from 'rxjs'
import { debounceTime } from 'rxjs/operators'
import { StatusBarItem, StatusBarItemProvider } from '../api/statusBarProvider'

/** A status bar entry as the bar keeps it: with a key that stays the same across refreshes */
export interface TrackedStatusBarItem extends StatusBarItem {
    key: string
}

/** @hidden */
@Component({
    selector: 'status-bar',
    templateUrl: './statusBar.component.pug',
    styleUrls: ['./statusBar.component.scss'],
})
export class StatusBarComponent {
    /** The entries to show, without the ones that have no text right now */
    items: TrackedStatusBarItem[] = []
    /** Changes whenever an item needs to be re-read */
    readonly itemChange = new Subject<void>()

    constructor (
        zone: NgZone,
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
            const items: TrackedStatusBarItem[] = lists.flatMap((provided, providerIndex): TrackedStatusBarItem[] => provided
                .filter(item => item.text())
                .map(item => ({ ...item, key: `${providerIndex}:${item.id}` })))
            items.sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))
            const signature = JSON.stringify(items.map(item => [item.key, item.text(), item.class?.() ?? '', item.tooltip?.() ?? '']))
            if (signature === shown) {
                return
            }
            shown = signature
            zone.run(() => { this.items = items })
        }
        this.itemChange.pipe(debounceTime(150)).subscribe(() => { refresh().catch(() => null) })
        zone.runOutsideAngular(() => { setInterval(() => { refresh().catch(() => null) }, 500) })
    }

    /**
     * The identity of an entry between refreshes, so that its element is updated in place.
     * Without it every refresh would destroy and recreate all the entries, which replaces the
     * element under the mouse: a click whose press and release straddle a refresh is then lost,
     * and the tooltip under a resting pointer starts over. Ids are unique per provider only,
     * so the index of the provider is part of the key.
     */
    trackByKey (_index: number, item: TrackedStatusBarItem): string {
        return item.key
    }

    /** Makes the texts be read again, e.g. after a click */
    touch (): void {
        this.itemChange.next()
    }
}
