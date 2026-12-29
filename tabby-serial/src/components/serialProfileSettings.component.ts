/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, OnDestroy } from '@angular/core'
import { Subscription, debounceTime, distinctUntilChanged, map } from 'rxjs'
import { FullyDefined, HostAppService, Platform, ProfileSettingsComponent, keepCaretWhile } from 'tabby-core'
import { SerialPortInfo, BAUD_RATES, SerialProfile } from '../api'
import { SerialService } from '../services/serial.service'
import { SerialProfilesService } from '../profiles'
import { isNetworkPort, networkPortOfParts, networkPortParts } from '../net/networkPort'
import { NETWORK_PORT_EMPTY } from '../serialProfile'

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
    /** The address of the port on another machine while the editor shows a port of this machine: had back on switching */
    private addressPutAside = NETWORK_PORT_EMPTY
    /** Whether the word of the port on another machine is shown as typed; the editor opens with it hidden */
    showWord = false

    /** Shows the word as typed, or hides it again; the caret stays where it was, to type on */
    toggleWord (input: HTMLInputElement): void {
        keepCaretWhile(input, () => {
            this.showWord = !this.showWord
        })
    }

    constructor (
        private serial: SerialService,
        public hostApp: HostAppService,
    ) { }

    /** Whether the profile is for a port on another machine, at a server of RFC 2217 */
    get network (): boolean {
        return isNetworkPort(this.profile.options.port)
    }

    /** The kind of connection the editor shows */
    get connectionKind (): 'local' | 'network' {
        return this.network ? 'network' : 'local'
    }

    set connectionKind (kind: 'local' | 'network') {
        if (kind === this.connectionKind) {
            return
        }
        if (kind === 'network') {
            this.profile.options.port = this.addressPutAside
        } else {
            this.addressPutAside = this.profile.options.port
            // no device: asked for when the connection is opened
            this.profile.options.port = ''
        }
    }

    /** The host of the address as the editor has it; what is typed goes into the port as it is typed */
    get networkHost (): string {
        return networkPortParts(this.profile.options.port)?.host ?? ''
    }

    set networkHost (host: string) {
        this.profile.options.port = networkPortOfParts(host, this.networkPortNumber)
    }

    /** The port of the address as the editor has it */
    get networkPortNumber (): string {
        return networkPortParts(this.profile.options.port)?.port ?? ''
    }

    set networkPortNumber (port: string) {
        this.profile.options.port = networkPortOfParts(this.networkHost, port)
    }

    /**
     * Where the shared port listens, as the list has it. Held while the editor is open, and read
     * off the profile's address as the editor opens: an address of its own is the profile's still,
     * which says nothing of the list having had it chosen, so the list cannot be read back off it.
     */
    private listening: 'loopback' | 'any' | 'other' = 'loopback'

    get shareScope (): 'loopback' | 'any' | 'other' {
        return this.listening
    }

    set shareScope (scope: 'loopback' | 'any' | 'other') {
        const had = this.listeningOf(this.profile.options.share.host)
        this.listening = scope
        if (scope === 'loopback') {
            this.profile.options.share.host = '127.0.0.1'
        } else if (scope === 'any') {
            this.profile.options.share.host = '0.0.0.0'
        } else if (had !== 'other') {
            // an address of its own is to be typed in: the address the list had is no start for it
            this.profile.options.share.host = ''
        }
    }

    /** The choice the list has for the address a profile was saved with */
    private listeningOf (host: string): 'loopback' | 'any' | 'other' {
        return host === '127.0.0.1' ? 'loopback' : host === '0.0.0.0' ? 'any' : 'other'
    }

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
        // The profile here is the core's proxy, which gives a field its default as it is read: one
        // saved before ports could be shared has the usual values shown all the same. Only the
        // fields at the end of it are assigned, never a branch, which has a getter only.
        // The list of where to listen shows the choice the profile's address says.
        this.listening = this.listeningOf(this.profile.options.share.host)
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
