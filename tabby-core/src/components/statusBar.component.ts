import { Component, Inject, NgZone, Optional } from '@angular/core'
import { Subject } from 'rxjs'
import { debounceTime } from 'rxjs/operators'
import { StatusBarItem, StatusBarItemProvider } from '../api/statusBarProvider'

/** @hidden */
@Component({
    selector: 'status-bar',
    templateUrl: './statusBar.component.pug',
    styleUrls: ['./statusBar.component.scss'],
})
export class StatusBarComponent {
    /** The entries to show, without the ones that have no text right now */
    items: StatusBarItem[] = []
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
            const lists = await Promise.all(providers.map(provider => Promise.resolve(provider.provide()).catch(() => [])))
            const items = lists.flat()
                .filter(item => item.text())
                .sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))
            const signature = JSON.stringify(items.map(item => [item.id, item.text(), item.class?.() ?? '', item.tooltip?.() ?? '']))
            if (signature === shown) {
                return
            }
            shown = signature
            zone.run(() => { this.items = items })
        }
        this.itemChange.pipe(debounceTime(150)).subscribe(() => { refresh().catch(() => null) })
        zone.runOutsideAngular(() => { setInterval(() => { refresh().catch(() => null) }, 500) })
    }

    /** Makes the texts be read again, e.g. after a click */
    touch (): void {
        this.itemChange.next()
    }
}
