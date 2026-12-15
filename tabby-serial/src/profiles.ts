import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import slugify from 'slugify'
import deepClone from 'clone-deep'
import { Injectable } from '@angular/core'
import { Observable, skip } from 'rxjs'
import { NewTabParameters, PartialProfile, SelectorOption, SelectorService, HostAppService, Platform, TranslateService, QuickConnectProfileProvider, NotificationsService } from 'tabby-core'
import { SerialProfileSettingsComponent } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'
import { SerialService } from './services/serial.service'
import { SerialPortInfo, SerialProfile } from './api'
import { pickBaudRate } from './baudRate'
import { loadLastBaudRates, rememberBaudRate } from './lastBaudRates'
import { serialPortTitle } from './portTitle'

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
            // the list as it is comes at once from watchPorts, and is no change: only what comes after is said
            this.builtinProfilesChanged$ = this.serial.watchPorts().pipe(skip(1))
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
        return [
            {
                id: `serial:template`,
                type: 'serial',
                name: this.translate.instant('Serial connection'),
                icon: 'fas fa-microchip',
                isBuiltin: true,
                isTemplate: true,
            } as SerialProfile,
            // Named after the port itself: the driver's description (manufacturer and device
            // instance path) does not say which plug to look at
            ...(await this.serial.listPorts()).map(p => ({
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

    /** Null when the user backs out of the port or the rate asked for: nothing is opened then */
    async getNewTabParameters (profile: SerialProfile): Promise<NewTabParameters<SerialTabComponent>|null> {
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
        // baudrate defaults to null ("not chosen yet"), unlike ssh/telnet's real port
        // defaults - so null and 115200 both render bare, and both parse back to 115200
        const { port, baudrate } = profile.options
        return baudrate && baudrate !== 115200 ? `${port}@${baudrate}` : port
    }
}
