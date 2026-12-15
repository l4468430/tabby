import { Injectable, NgZone } from '@angular/core'
import WSABinding from 'serialport-binding-webserialapi'
import AbstractBinding from '@serialport/binding-abstract'
import { autoDetect } from '@serialport/bindings-cpp'
import type { BindingInterface } from '@serialport/bindings-interface'
import { Observable, type Subscriber } from 'rxjs'
import { HostAppService, Platform } from 'tabby-core'
import { SerialPortInfo } from '../api'
import { describeSerialPort } from '../portTitle'
import { PORT_WATCH_INTERVAL, samePorts, watchPorts } from '../portsWatch'
import { isNetworkPort } from '../net/networkPort'
import { Rfc2217Binding } from '../net/rfc2217Binding'

@Injectable({ providedIn: 'root' })
export class SerialService {
    /** The ports as last found while anyone was looking for them, given at once to whoever looks next */
    private portsNow: SerialPortInfo[] | null = null
    private readonly looking = new Set<Subscriber<SerialPortInfo[]>>()
    private stopLooking: (() => void) | null = null

    private constructor (
        private hostApp: HostAppService,
        private zone: NgZone,
    ) { }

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

    async listPorts (): Promise<SerialPortInfo[]> {
        try {
            return (await this.detectBinding().list()).map(x => ({
                name: x.path,
                description: describeSerialPort(x.manufacturer, x.serialNumber),
            }))
        } catch (err) {
            console.error('Failed to list serial ports', err)
            return []
        }
    }

    /**
     * The ports of the machine, as devices are plugged in and out. What there is comes at once,
     * and comes again whenever it changes: the ports are looked for again every second while
     * anyone is looking at this, and by nobody while nobody is.
     */
    watchPorts (): Observable<SerialPortInfo[]> {
        return new Observable(subscriber => {
            if (this.portsNow) {
                subscriber.next(this.portsNow)
            }
            this.looking.add(subscriber)
            // looked for outside the page's change detection: it is gone into only when the ports have changed
            this.stopLooking ??= this.zone.runOutsideAngular(() => watchPorts(
                () => this.listPorts(),
                PORT_WATCH_INTERVAL,
                ports => this.zone.run(() => {
                    // what a look found is a change only where it is one: a list found before, and
                    // given already, is not given again by the first look of the next looking
                    const changed = !this.portsNow || !samePorts(this.portsNow, ports)
                    this.portsNow = ports
                    if (changed) {
                        for (const looking of this.looking) {
                            looking.next(ports)
                        }
                    }
                }),
            ))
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
