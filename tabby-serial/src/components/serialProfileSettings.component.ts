/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, OnDestroy } from '@angular/core'
import { Subscription, debounceTime, distinctUntilChanged, map } from 'rxjs'
import { FullyDefined, HostAppService, Platform, ProfileSettingsComponent } from 'tabby-core'
import { SerialPortInfo, BAUD_RATES, SerialProfile } from '../api'
import { SerialService } from '../services/serial.service'
import { SerialProfilesService } from '../profiles'

/** @hidden */
@Component({
    templateUrl: './serialProfileSettings.component.pug',
    styleUrls: ['./serialProfileSettings.component.scss'],
})
export class SerialProfileSettingsComponent implements ProfileSettingsComponent<SerialProfile, SerialProfilesService>, OnDestroy {
    profile: FullyDefined<SerialProfile>
    foundPorts: SerialPortInfo[] = []
    Platform = Platform
    private watchingPorts: Subscription | null = null

    constructor (
        private serial: SerialService,
        public hostApp: HostAppService,
    ) { }

    portsAutocomplete = text$ => text$.pipe(map(() => {
        return this.foundPorts.map(x => x.name)
    }))

    baudratesAutocomplete = text$ => text$.pipe(
        debounceTime(200),
        distinctUntilChanged(),
        map((q: string) => [
            null,
            ...BAUD_RATES.filter(x => !q || x.toString().startsWith(q)),
        ]),
    )

    portsFormatter = port => {
        const p = this.foundPorts.find(x => x.name === port)
        if (p?.description) {
            return `${port} (${p.description})`
        }
        return port
    }

    ngOnInit (): void {
        // The list under the field follows the ports while the editor is open, as devices are
        // plugged in and out: it is of what there is each time it drops.
        this.watchingPorts = this.serial.watchPorts().subscribe(ports => {
            this.foundPorts = ports
        })
    }

    ngOnDestroy (): void {
        this.watchingPorts?.unsubscribe()
    }
}
