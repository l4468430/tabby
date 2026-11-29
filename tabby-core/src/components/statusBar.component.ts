import { Component, Inject, Optional } from '@angular/core'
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
    @Optional() @Inject(StatusBarItemProvider) providers: StatusBarItemProvider[],
    ) {
        // entry texts are read from the providers rather than pushed by them, so that nothing
        // has to be wired up for a provider to work; a few times a second is plenty
        const refresh = async () => {
            const lists = await Promise.all(providers.map(provider => Promise.resolve(provider.provide()).catch(() => [])))
            this.items = lists.flat()
                .filter(item => item.text())
                .sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))
        }
        this.itemChange.pipe(debounceTime(150)).subscribe(() => { refresh().catch(() => null) })
        setInterval(() => { refresh().catch(() => null) }, 500)
    }

    /** Makes the texts be read again, e.g. after a click */
    touch (): void {
        this.itemChange.next()
    }
}
