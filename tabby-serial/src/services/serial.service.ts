import { Injectable, NgZone } from '@angular/core'
import WSABinding from 'serialport-binding-webserialapi'
import AbstractBinding from '@serialport/binding-abstract'
import { autoDetect } from '@serialport/bindings-cpp'
import type { BindingInterface } from '@serialport/bindings-interface'
import { Observable, Subject, type Subscriber } from 'rxjs'
import { HostAppService, Platform } from 'tabby-core'
import { SerialPortInfo } from '../api'
import { describeSerialPort } from '../portTitle'
import { PORT_WATCH_INTERVAL, PortsFound, foundPorts } from '../portsWatch'
import { isNetworkPort } from '../net/networkPort'
import { Rfc2217Binding } from '../net/rfc2217Binding'

@Injectable({ providedIn: 'root' })
export class SerialService {
    private readonly looking = new Set<Subscriber<SerialPortInfo[]>>()
    private stopLooking: (() => void) | null = null
    private readonly portsFoundChanged$ = new Subject<SerialPortInfo[]>()
    /** What looks for the ports, one look at a time, and keeps what was found */
    private readonly found: PortsFound

    /** Says the ports whenever a look found them other than they were known, whoever looked */
    readonly portsChanged$: Observable<SerialPortInfo[]>

    private constructor (
        private hostApp: HostAppService,
        private zone: NgZone,
    ) {
        this.found = foundPorts(() => this.listPortsNow(), ports => this.zone.run(() => {
            this.portsFoundChanged$.next(ports)
            for (const looking of this.looking) {
                looking.next(ports)
            }
        }))
        this.portsChanged$ = this.portsFoundChanged$.asObservable()
    }

    detectBinding (): typeof AbstractBinding {
        return this.hostApp.platform === Platform.Web ? WSABinding : autoDetect()
    }

    /**
     * What opens the port: for one on another machine, the connection to its server — saying the
     * word when it asks for one — and for one of this machine, the driver.
     */
    bindingFor (port: string | null | undefined, word?: string): BindingInterface {
        return isNetworkPort(port) ? new Rfc2217Binding({ word }) : this.detectBinding()
    }

    /**
     * Asks what ports the machine has, every time: what a look is made of. What asks for the ports
     * goes through listPorts or portsKnown rather, by which one look goes on at a time and what was
     * found is kept.
     */
    async listPortsNow (): Promise<SerialPortInfo[]> {
        try {
            const listed = await this.detectBinding().list()
            return listed.map(x => ({
                name: x.path,
                description: describeSerialPort(x.manufacturer, x.serialNumber),
            }))
        } catch (err) {
            console.error('Failed to list serial ports', err)
            throw err
        }
    }

    /**
     * The ports of the machine, looked for: there is one look at a time, and whoever asks while one
     * goes on is given what it finds. Where the listing throws, there are none here.
     */
    async listPorts (): Promise<SerialPortInfo[]> {
        return this.found.look().catch(() => [])
    }

    /**
     * The ports as last found, without a wait where anything was found: what asks for them as they
     * are known is not held up by the half second the listing takes on a machine with many tty
     * devices. What was found longer ago than `lifetimeMs` is given as it is and looked for again,
     * which is said through portsChanged$ where it is a change. Nothing found yet, the look is
     * waited for.
     */
    async portsKnown (lifetimeMs: number): Promise<SerialPortInfo[]> {
        return this.found.known(lifetimeMs).catch(() => [])
    }

    /**
     * The ports of the machine, as devices are plugged in and out. What there is comes at once,
     * and comes again whenever it changes: the ports are looked for again every second while
     * anyone is looking at this, and by nobody while nobody is.
     */
    watchPorts (): Observable<SerialPortInfo[]> {
        return new Observable(subscriber => {
            if (this.found.last) {
                subscriber.next(this.found.last)
            }
            this.looking.add(subscriber)
            // looked for outside the page's change detection: it is gone into only when the ports
            // have changed, said by the finding of the ports to whoever looks, here and elsewhere.
            // A tick that comes while a look is going on begins none: that one is waited for.
            this.stopLooking ??= this.zone.runOutsideAngular(() => {
                const look = (): void => { this.listPorts() }
                const timer = setInterval(look, PORT_WATCH_INTERVAL)
                look()
                return () => clearInterval(timer)
            })
            return () => {
                this.looking.delete(subscriber)
                if (!this.looking.size) {
                    this.stopLooking?.()
                    this.stopLooking = null
                }
            }
        })
    }
}
