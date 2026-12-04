import stripAnsi from 'strip-ansi'
import { SerialPortStream } from '@serialport/stream'
import { LogService, NotificationsService, TranslateService } from 'tabby-core'
import { Subject, Observable } from 'rxjs'
import { Injector, NgZone } from '@angular/core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, SessionMiddleware, StreamProcessingOptions, TerminalStreamProcessor, UTF8SplitterMiddleware } from 'tabby-terminal'
import { SerialService } from './services/serial.service'
import { closeSerialPort } from './closePort'
import { changePortBaudRate } from './baudRate'
import { classifySerialOpenError, SERIAL_OPEN_FAILURE_HINTS, sameSerialPort, SerialOpenError } from './serialErrors'

export interface SerialProfile extends ConnectableTerminalProfile {
    options: SerialProfileOptions
}

export interface SerialProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    port: string
    baudrate: number | null
    databits: 5 | 6 | 7 | 8
    stopbits: 1 | 1.5 | 2
    parity: string
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
    slowSend: boolean
    input: InputProcessingOptions,
}

/** The baud rates on the list; `baudRate.ts` has the list itself, and the way to pick one */
export { BAUD_RATES } from './baudRate'

export interface SerialPortInfo {
    name: string
    description?: string
}

class SlowFeedMiddleware extends SessionMiddleware {
    feedFromTerminal (data: Buffer): void {
        for (const byte of data) {
            this.outputToSession.next(Buffer.from([byte]))
        }
    }
}

export class SerialSession extends BaseSession {
    serial: SerialPortStream|null
    /** The DTR and RTS lines as this session set them last; a port opens with both lines set */
    dtr = true
    rts = true

    /** Whether incoming bytes are currently formatted as a hex dump */
    get hexOutput (): boolean {
        return this.profile.options.outputMode === 'hex'
    }

    /** Switches hex output formatting on or off live without reconnecting */
    setHexOutput (enabled: boolean): void {
        this.profile.options.outputMode = enabled ? 'hex' : null
    }

    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    private serviceMessage = new Subject<string>()
    private streamProcessor: TerminalStreamProcessor
    /** Settles once the port is open, or its opening has failed */
    private opened: Promise<void> = Promise.resolve()
    /** destroy() has begun, so start() must not leave the port open */
    private tearingDown = false
    private zone: NgZone
    private notifications: NotificationsService
    private translate: TranslateService
    private serialService: SerialService

    constructor (injector: Injector, public profile: SerialProfile) {
        super(injector.get(LogService).create(`serial-${profile.options.port}`))
        this.serialService = injector.get(SerialService)

        this.zone = injector.get(NgZone)
        this.notifications = injector.get(NotificationsService)
        this.translate = injector.get(TranslateService)

        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)

        if (this.profile.options.slowSend) {
            this.middleware.unshift(new SlowFeedMiddleware())
        }

        this.middleware.push(new UTF8SplitterMiddleware())
        this.middleware.push(new InputProcessor(profile.options.input))

        this.setLoginScriptsOptions(profile.options)
    }

    async start (): Promise<void> {
        if (!this.profile.options.port) {
            this.profile.options.port = (await this.serialService.listPorts())[0].name
        }

        const serial = this.serial = new SerialPortStream({
            binding: this.serialService.detectBinding(),
            path: this.profile.options.port,
            autoOpen: false,
            baudRate: parseInt(this.profile.options.baudrate as any),
            dataBits: this.profile.options.databits,
            stopBits: this.profile.options.stopbits,
            parity: this.profile.options.parity,
            rtscts: this.profile.options.rtscts,
            xon: this.profile.options.xon,
            xoff: this.profile.options.xoff,
            xany: this.profile.options.xany,
        })
        let connected = false
        this.opened = new Promise<void>((resolve, reject) => {
            // The explanation asks the system for its port list, so it is awaited before the
            // promise is settled; the first error to be reported is the one that settles it
            let settling = false
            const fail = (error: unknown): void => {
                if (settling) {
                    return
                }
                settling = true
                this.explainOpenError(error).then(explained => {
                    reject(explained)
                    this.destroy()
                })
            }
            serial.on('open', () => {
                connected = true
                this.zone.run(resolve)
            })
            serial.on('error', error => {
                this.zone.run(() => {
                    if (connected) {
                        this.notifications.error(error instanceof Error ? error.message : String(error))
                        this.destroy()
                    } else {
                        fail(error)
                    }
                })
            })
            serial.on('close', () => {
                this.emitServiceMessage('Port closed')
                this.destroy()
            })

            // Failures are reported through the error event; this only catches a throw
            try {
                serial.open()
            } catch (e) {
                fail(e)
            }
        })
        await this.opened

        if (this.tearingDown) {
            // destroy() ran while the port was being opened: closing it is up to that
            return
        }

        this.open = true
        setTimeout(() => this.streamProcessor.start())

        serial.on('readable', () => {
            this.emitOutput(serial.read())
        })

        serial.on('end', () => {
            this.logger.info('Shell session ended')
            if (this.open) {
                this.destroy()
            }
        })

        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    /** Turns the driver's error into one that says what to do about it */
    private async explainOpenError (error: unknown): Promise<SerialOpenError> {
        const port = this.profile.options.port
        // On Windows a port in use by another program is reported as "access denied": whether the
        // port is there at all tells the two apart (COM ports are not files, so the list is asked)
        let portExists: boolean | null = null
        if (port) {
            const listed = await this.serialService.listPorts()
            portExists = listed.some(item => sameSerialPort(item.name, port))
        }
        const reason = classifySerialOpenError(error, portExists)
        const hint = SERIAL_OPEN_FAILURE_HINTS[reason]
        const message = hint
            ? this.translate.instant(hint, { port })
            : (error instanceof Error ? error.message : String(error))
        return new SerialOpenError(reason, message, error)
    }

    write (data: Buffer): void {
        this.serial?.write(data)
    }

    /**
     * Changes the rate of the open port. A port that cannot do the new rate is left as it was, and
     * the caller is told: the failure goes to the callback here, where leaving it to the port would
     * have it come as an error event, which ends the session.
     */
    updateBaudRate (baudRate: number): Promise<void> {
        if (!this.serial) {
            return Promise.reject(new Error('The port is not open'))
        }
        return changePortBaudRate(this.serial, baudRate)
    }

    /** Raises or lowers the Data Terminal Ready line; many devices reset on a low DTR */
    setDTR (on: boolean): void {
        this.dtr = on
        this.applyModemLines()
    }

    /** Raises or lowers the Request To Send line */
    setRTS (on: boolean): void {
        this.rts = on
        this.applyModemLines()
    }

    /** Holds the Break condition for a moment, which many devices take as a reset or interrupt signal */
    sendBreak (durationMs = 300): void {
        this.applyModemLines(true)
        setTimeout(() => this.applyModemLines(false), durationMs)
    }

    /**
     * Sets the modem lines as the session wants them. Every call names all of them, because the
     * library fills in what is left out with its own defaults (DTR and RTS set). A failure, e.g. on
     * a device without modem lines, is logged: it must not reach the port's error handler.
     */
    private applyModemLines (brk = false): void {
        this.serial?.set({ brk, cts: false, dtr: this.dtr, rts: this.rts }, error => {
            if (error) {
                this.logger.warn(`Cannot set the modem lines of ${this.profile.options.port}: ${error.message}`)
            }
        })
    }

    /**
     * Resolves once the port is closed, so that the next session can open it: Windows hands out
     * a port once at a time.
     */
    async destroy (): Promise<void> {
        this.tearingDown = true
        this.serviceMessage.complete()
        await super.destroy()
        // A port that was still being opened could not be closed above: it can be now
        await this.opened.catch(() => null)
        await closeSerialPort(this.serial)
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function, @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    resize (_, __) {
        this.streamProcessor.resize()
    }

    kill (_?: string): void {
        void closeSerialPort(this.serial)
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    /** Closes the port and resolves once it is closed: destroy() must not return before the port is free */
    gracefullyKillProcess (): Promise<void> {
        return closeSerialPort(this.serial)
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }
}
