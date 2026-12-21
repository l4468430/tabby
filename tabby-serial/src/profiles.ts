import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import slugify from 'slugify'
import deepClone from 'clone-deep'
import { Injectable } from '@angular/core'
import { Observable, skip } from 'rxjs'
import { NewTabParameters, PartialProfile, SelectorOption, SelectorService, HostAppService, Platform, TranslateService, QuickConnectProfileProvider, NotificationsService } from 'tabby-core'
import { SerialProfileSettingsComponent } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'
import { SerialService } from './services/serial.service'
import { SerialPortInfo, SerialProfile, SHARE_DEFAULTS } from './api'
import { pickBaudRate } from './baudRate'
import { loadLastBaudRates, rememberBaudRate } from './lastBaudRates'
import { serialPortTitle } from './portTitle'
import { isWholeNetworkPort } from './net/networkPort'
import { PORTS_KNOWN_LIFETIME } from './portsWatch'
import {
    NETWORK_PORT_EMPTY, NETWORK_TEMPLATE_ID, networkProfileFor, networkQuickConnectString, profileIsNetwork,
} from './serialProfile'

/** What choosing the address of a port on another machine gives: the port as it is written in a profile, and the rate to open it with */
interface AddressChosen {
    port: string
    baudrate: number
}

@Injectable({ providedIn: 'root' })
export class SerialProfilesService extends QuickConnectProfileProvider<SerialProfile> {
    id = 'serial'
    name = _('Serial')
    settingsComponent = SerialProfileSettingsComponent
    configDefaults = {
        options: {
            port: null,
            baudrate: null,
            databits: 8,
            stopbits: 1,
            parity: 'none',
            rtscts: false,
            xon: false,
            xoff: false,
            xany: false,
            inputMode: null,
            outputMode: null,
            inputNewlines: null,
            outputNewlines: null,
            scripts: [],
            slowSend: false,
            input: { backspace: 'backspace' },
            password: '',
            share: { ...SHARE_DEFAULTS },
        },
        clearServiceMessagesOnConnect: false,
    }

    /**
     * Says when the ports have changed, for what lists the built-in profiles: there is one of them
     * for each port. Nothing is said where the ports are not listed, as on the web.
     */
    readonly builtinProfilesChanged$?: Observable<unknown>

    constructor (
        private selector: SelectorService,
        private serial: SerialService,
        private hostApp: HostAppService,
        private translate: TranslateService,
        private notifications: NotificationsService,
    ) {
        super()
        if (this.hostApp.platform !== Platform.Web) {
            // what any look finds that is a change is said, from whoever asked for the ports; the list
            // as it is comes at once from watchPorts, and is no change. Whoever listens is looking out
            // for the ports while they do, as the lists that stay open are to follow the devices
            this.builtinProfilesChanged$ = new Observable(subscriber => {
                subscriber.add(this.serial.watchPorts().subscribe())
                return this.serial.portsChanged$.subscribe(subscriber)
            })
            // the ports are looked for once as the app comes up: the profiles are asked for whenever a
            // menu opens, and the first asking is not to wait for the listing
            this.serial.listPorts()
        }
    }

    async getBuiltinProfiles (): Promise<SerialProfile[]> {
        if (this.hostApp.platform === Platform.Web) {
            return [
                {
                    id: `serial:web`,
                    type: 'serial',
                    name: this.translate.instant('Serial connection'),
                    icon: 'fas fa-microchip',
                    isBuiltin: true,
                } as SerialProfile,
            ]
        }

        // A port that was opened before reconnects at the rate it was last opened with
        const lastBaudRates = loadLastBaudRates(window.localStorage)
        // The ports as last found, not waited for: listing them takes half a second on a machine with
        // many tty devices, and the profiles are asked for whenever a menu opens. Where what was
        // found is old, a look is made meanwhile, and what it finds that is a change is said through
        // builtinProfilesChanged$, for the lists that stay open.
        const ports = await this.serial.portsKnown(PORTS_KNOWN_LIFETIME)
        return [
            {
                id: `serial:template`,
                type: 'serial',
                name: this.translate.instant('Serial connection'),
                icon: 'fas fa-microchip',
                isBuiltin: true,
                isTemplate: true,
            } as SerialProfile,
            // The one a profile for a port on another machine is made from: its editor has the
            // address asked for from the start, where the other template has the device
            {
                id: NETWORK_TEMPLATE_ID,
                type: 'serial',
                name: this.translate.instant('Network serial'),
                icon: 'fas fa-ethernet',
                isBuiltin: true,
                isTemplate: true,
                options: { port: NETWORK_PORT_EMPTY },
            } as SerialProfile,
            // Named after the port itself: the driver's description (manufacturer and device
            // instance path) does not say which plug to look at
            ...ports.map(p => ({
                id: `serial:port-${slugify(p.name).replace('.', '-')}`,
                type: 'serial',
                name: p.description ? `${p.name} — ${p.description}` : p.name,
                icon: 'fas fa-microchip',
                isBuiltin: true,
                options: {
                    port: p.name,
                    baudrate: lastBaudRates[p.name] ?? null,
                },
            } as SerialProfile)),
        ]
    }

    /** Null when the user backs out of the port, the address or the rate asked for: nothing is opened then */
    async getNewTabParameters (profile: SerialProfile): Promise<NewTabParameters<SerialTabComponent>|null> {
        if (profileIsNetwork(profile.id, profile.options.port)) {
            return this.newNetworkTab(profile)
        }

        // No device set: ask. The web build picks its own port when the session starts.
        const askForPort = !profile.options.port && this.hostApp.platform !== Platform.Web
        if (askForPort || !profile.options.baudrate) {
            profile = deepClone({ ...profile })
        }

        if (askForPort) {
            const ports = await this.serial.listPorts()
            if (!ports.length) {
                this.notifications.error(this.translate.instant('No serial ports found'))
                return null
            }
            const port = ports.length === 1 ? ports[0].name : await this.pickAPort(ports)
            // the list was dismissed
            if (!port) {
                return null
            }
            profile.options.port = port
        }

        // Fall back to the rate this port was last opened with before asking
        profile.options.baudrate ??= loadLastBaudRates(window.localStorage)[profile.options.port] ?? null
        if (!profile.options.baudrate) {
            const rate = await pickBaudRate(this.selector, this.translate)
            if (rate === null) {
                // the list was dismissed, or what was typed into it is no rate
                return null
            }
            profile.options.baudrate = rate
        }
        if (profile.options.port) {
            rememberBaudRate(window.localStorage, profile.options.port, profile.options.baudrate)
        }
        return {
            type: SerialTabComponent,
            inputs: { profile },
        }
    }

    /**
     * The tab for a port on another machine. The address is asked for where the profile has none
     * that is whole, as the one made for such ports has: what is typed may carry the rate after an
     * @. The rate is asked for where there is none, as for a port of this machine.
     */
    private async newNetworkTab (profile: SerialProfile): Promise<NewTabParameters<SerialTabComponent>|null> {
        profile = deepClone({ ...profile })
        const asked = !isWholeNetworkPort(profile.options.port)
        if (asked) {
            const found = await this.pickAnAddress()
            // the list was dismissed
            if (!found) {
                return null
            }
            profile.options.port = found.port
            profile.options.baudrate ??= found.baudrate
        }
        profile.options.baudrate ??= loadLastBaudRates(window.localStorage)[profile.options.port] ?? null
        if (!profile.options.baudrate) {
            const rate = await pickBaudRate(this.selector, this.translate)
            if (rate === null) {
                // the list was dismissed, or what was typed into it is no rate
                return null
            }
            profile.options.baudrate = rate
        }
        rememberBaudRate(window.localStorage, profile.options.port, profile.options.baudrate)
        return {
            type: SerialTabComponent,
            inputs: { profile },
        }
    }

    /**
     * Asks for the address of a serial server on another machine, as `192.168.1.10:2217`, with the
     * baud rate after an @ when one is given. Null when the list is dismissed; and it is said in
     * a notice when what was typed names no address, and nothing is opened then either.
     */
    private async pickAnAddress (): Promise<AddressChosen|null> {
        return new Promise<AddressChosen|null>(resolve => {
            let settled = false
            const settle = (found: AddressChosen|null): void => {
                if (!settled) {
                    settled = true
                    resolve(found)
                }
            }
            const custom: SelectorOption<AddressChosen | null> = {
                name: '',
                // offered once something is typed, with what was typed in it
                freeInputPattern: this.translate.instant(_('Connect to %s')),
                freeInputEquivalent: '',
                weight: -1,
                callback: filter => {
                    const found = networkProfileFor(filter)
                    if (!found) {
                        this.notifications.error(this.translate.instant(_('{address} is not the address of a port on another machine: it is written as host:port'), { address: filter }))
                    }
                    settle(found)
                },
            }
            // a row to see while nothing is typed yet, as a list of nothing says nothing; choosing it opens nothing
            const hint: SelectorOption<AddressChosen | null> = {
                name: this.translate.instant(_('Type the address of the serial server, as 192.168.1.10:2217')),
                result: null,
                weight: -2,
            }
            this.selector.show<AddressChosen | null>(this.translate.instant(_('Port on another machine')), [hint, custom]).then(found => {
                if (found) {
                    settle(found)
                    return
                }
                // The free entry was taken: it comes back with nothing, and says what was typed a
                // moment later. Nothing coming is a list that gave no address after all.
                setTimeout(() => settle(null), 100)
            }, () => settle(null))
        })
    }

    /**
     * The list of the ports, to pick one from. It follows the ports while it is open: a device
     * plugged in while the user looks is in the list a moment later, without the list being
     * opened again, and the row selected stays on its port as others come and go.
     */
    private async pickAPort (ports: SerialPortInfo[]): Promise<string | null> {
        // an option is the same object for as long as its port is listed: the row selected in the
        // list stays on it by that
        const options = new Map<string, SelectorOption<string>>()
        const list = (found: SerialPortInfo[]): SelectorOption<string>[] => found.map(p => {
            let option = options.get(p.name)
            if (!option) {
                option = { name: p.name, result: p.name }
                options.set(p.name, option)
            }
            option.description = p.description
            return option
        })
        const opened = this.selector.show(this.translate.instant('Select a serial port'), list(ports))
        // the list as it is comes at once, and is no change: only what comes after is followed
        const following = this.serial.watchPorts().pipe(skip(1)).subscribe(found => this.selector.setOptions(opened, list(found)))
        // dismissed: nothing is picked, and nothing is looked for any more
        return opened.catch(() => null).finally(() => following.unsubscribe())
    }

    getSuggestedName (profile: SerialProfile): string {
        return serialPortTitle(profile.options.port, profile.options.baudrate)
    }

    getDescription (profile: SerialProfile): string {
        return serialPortTitle(profile.options.port, profile.options.baudrate)
    }

    quickConnect (query: string): PartialProfile<SerialProfile> {
        // a port on another machine is named by its address, with the rate after an @ where one is given
        const network = networkProfileFor(query)
        if (network) {
            return {
                name: network.port,
                type: 'serial',
                options: network,
            }
        }

        let port = query
        let baudrate = 115200
        if (query.includes('@')) {
            baudrate = parseInt(port.split('@')[1]) || baudrate
            port = port.split('@')[0]
        } else if (query.includes(':')) {
            baudrate = parseInt(port.split(':')[1]) || baudrate
            port = port.split(':')[0]
        }

        return {
            name: query,
            type: 'serial',
            options: {
                port,
                baudrate,
            },
        }
    }

    intoQuickConnectString (profile: SerialProfile): string|null {
        if (!profile.options.port) {
            return null
        }
        // a port on another machine is written with what tells it apart from one of this machine
        const network = networkQuickConnectString(profile.options.port, profile.options.baudrate)
        if (network !== null) {
            return network
        }
        // baudrate defaults to null ("not chosen yet"), unlike ssh/telnet's real port
        // defaults - so null and 115200 both render bare, and both parse back to 115200
        const { port, baudrate } = profile.options
        return baudrate && baudrate !== 115200 ? `${port}@${baudrate}` : port
    }
}
