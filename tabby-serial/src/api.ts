import stripAnsi from 'strip-ansi'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { SerialPortStream } from '@serialport/stream'
import { LogService, NotificationsService, TranslateService } from 'tabby-core'
import { Subject, Observable } from 'rxjs'
import { Injector, NgZone } from '@angular/core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, SessionMiddleware, StreamProcessingOptions, TerminalStreamProcessor, UTF8SplitterMiddleware } from 'tabby-terminal'
import { SerialService } from './services/serial.service'
import { closeSerialPort } from './closePort'
import { changePortBaudRate } from './baudRate'
import { LineSettings, ModemLines } from './modemLines'
import { classifySerialOpenError, NETWORK_OPEN_FAILURE_HINTS, SERIAL_OPEN_FAILURE_HINTS, sameSerialPort, SerialOpenError } from './serialErrors'
import { isNetworkPort, NetworkPortError, serialPortLabel } from './net/networkPort'
import { NetworkChange, NetworkSetting, Rfc2217Port } from './net/rfc2217Binding'
import {
    SerialShareServer, ShareEvents, ShareFailure, ShareListenOptions, SharedLines, SharedModemState, SharedPortSettings,
    SharedSerialPort,
} from './net/serialShareServer'
import { isListenAddress, lanAddresses, listensBeyondThisMachine } from './listenAddress'

export interface SerialProfile extends ConnectableTerminalProfile {
    options: SerialProfileOptions
}

/** How the port is shared over the network, as RFC 2217: others read what the device says, write to it, and set the port */
export interface SerialShareOptions {
    /** Whether the port is shared once it is open */
    enabled: boolean
    /** Where to listen: `127.0.0.1` for this machine only, `0.0.0.0` for every network, or another address of this machine */
    host: string
    /** The port to listen on; 0 for one that is free */
    port: number
    /** The word a client has to say first; empty for none. Not RFC 2217's: only a client of this app says it */
    word: string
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
    /** The port shared over the network once it is open; not at all where a profile saved before says nothing */
    share?: SerialShareOptions
    /** The word to say to a server on another machine that asks for one */
    password?: string
}

/** The baud rates on the list; `baudRate.ts` has the list itself, and the way to pick one */
export { BAUD_RATES } from './baudRate'

export const SHARE_DEFAULTS: SerialShareOptions = { enabled: false, host: '127.0.0.1', port: 0, word: '' }

/** The sharing a profile sets: what it says, and the usual where it says nothing */
export function shareOptionsOf (options: SerialProfileOptions): SerialShareOptions {
    return { ...SHARE_DEFAULTS, ...options.share }
}

/** A setting of a port on another machine, as it is spoken of; translated by whoever shows it */
export function settingName (setting: NetworkSetting): string {
    switch (setting) {
        case 'baudRate': return _('baud rate')
        case 'dataBits': return _('data bits')
        case 'parity': return _('parity')
        case 'stopBits': return _('stop bits')
        case 'flow': return _('flow control')
        case 'dtr': return 'DTR'
        default: return 'RTS'
    }
}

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

/** What sharing the port needs of the session that has it open */
class SharedPort implements SharedSerialPort {
    constructor (private readonly session: SerialSession) { }

    get settings (): SharedPortSettings {
        const options = this.session.profile.options
        return {
            baudRate: this.session.baudRate,
            dataBits: options.databits,
            parity: options.parity,
            stopBits: options.stopbits,
            flow: options.rtscts ? 'hardware' : Boolean(options.xon) || Boolean(options.xoff) ? 'xonxoff' : 'none',
        }
    }

    get lines (): SharedLines {
        return { dtr: this.session.dtr, rts: this.session.rts, brk: this.session.modemLines.brk }
    }

    /** What the client typed goes to the device as if it was typed here: through what is typed here */
    input (data: Buffer): void {
        this.session.feedFromTerminal(data)
    }

    changeBaudRate (baudRate: number): Promise<void> {
        return this.session.updateBaudRate(baudRate)
    }

    /** The lines reach the port as the session sets them, and are then what the session shows */
    setLines (lines: Partial<SharedLines>): Promise<void> {
        return this.session.modemLines.setLines(lines)
    }

    async modemState (): Promise<SharedModemState> {
        const serial = this.session.serial
        if (!serial?.isOpen) {
            throw new Error('The port is not open')
        }
        return new Promise<SharedModemState>((resolve, reject) => {
            serial.get((error, status) => {
                if (error) {
                    reject(error)
                } else {
                    resolve(status ?? { cts: false, dsr: false, dcd: false })
                }
            })
        })
    }

    flush (): Promise<void> {
        const serial = this.session.serial
        if (!serial?.isOpen) {
            return Promise.resolve()
        }
        return new Promise<void>((resolve, reject) => {
            serial.flush(error => (error ? reject(error) : resolve()))
        })
    }
}

export class SerialSession extends BaseSession {
    serial: SerialPortStream|null
    /** Whether the port is on another machine, at a server of RFC 2217, and not one of this machine's */
    readonly network: boolean
    /** The modem lines — DTR, RTS and Break — as this session would have them; a port opens with both lines raised */
    readonly modemLines: ModemLines
    /** Called with the rate of the port whenever it changes: from here, from a client the port is shared with, or from the server of a port on another machine */
    onBaudRateChanged: ((baudRate: number) => void) | null = null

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
    /** The port shared over the network, while it is */
    private share: SerialShareServer | null = null
    private readonly sharedPort = new SharedPort(this)
    private zone: NgZone
    private notifications: NotificationsService
    private translate: TranslateService
    private serialService: SerialService

    constructor (injector: Injector, public profile: SerialProfile) {
        super(injector.get(LogService).create(`serial-${profile.options.port}`))
        this.network = isNetworkPort(profile.options.port)
        // A failure to set the lines is logged: it must not reach the port's error handler, which ends the session.
        // Once the port has the lines, the client the port is shared with is told.
        this.modemLines = new ModemLines(() => this.serial, error => this.linesFailed(error), undefined, () => this.share?.linesChanged())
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

    /** The rate of the port, as the profile has it: kept as it changes */
    get baudRate (): number {
        return parseInt(this.profile.options.baudrate as any) || 0
    }

    /** The port on another machine, as the binding has it; null for a port of this machine */
    get networkPort (): Rfc2217Port | null {
        const port = this.serial?.port
        return port instanceof Rfc2217Port ? port : null
    }

    async start (): Promise<void> {
        const options = this.profile.options
        if (!options.port) {
            options.port = (await this.serialService.listPorts())[0]?.name ?? ''
        }

        // a word that is blank is no word
        const word = options.password?.trim()
        const serial = this.serial = new SerialPortStream({
            binding: this.serialService.bindingFor(options.port, word === '' ? undefined : word),
            path: options.port,
            autoOpen: false,
            baudRate: parseInt(options.baudrate as any),
            dataBits: options.databits,
            stopBits: options.stopbits,
            parity: options.parity,
            rtscts: options.rtscts,
            xon: options.xon,
            xoff: options.xoff,
            xany: options.xany,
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
                // from outside Angular: the message is said from inside, so that the toolbar shows the port closed
                this.zone.run(() => {
                    this.emitServiceMessage(this.closedMessage())
                    this.destroy()
                })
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
            const data = serial.read()
            if (!data) {
                return
            }
            // what the device said is read here and by the client the port is shared with
            this.share?.deviceOutput(data)
            this.emitOutput(data)
        })

        serial.on('end', () => {
            this.logger.info('Shell session ended')
            if (this.open) {
                this.destroy()
            }
        })

        this.tellOfThePort()
        await this.shareAsSet()
        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    /** Turns the driver's error into one that says what to do about it */
    private async explainOpenError (error: unknown): Promise<SerialOpenError> {
        const port = this.profile.options.port
        // A port on another machine says itself why it could not be reached: its address is what is said, not the writing that tells it apart
        if (error instanceof NetworkPortError) {
            const hint = NETWORK_OPEN_FAILURE_HINTS[error.reason]
            const message = hint
                ? this.translate.instant(hint, { port: serialPortLabel(port) })
                : error.message
            return new SerialOpenError(error.reason, message, error)
        }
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
            ? this.translate.instant(hint, { port: serialPortLabel(port) })
            : (error instanceof Error ? error.message : String(error))
        return new SerialOpenError(reason, message, error)
    }

    /** What is said when the port closed: of a port on another machine, why the server ended it, when it did */
    private closedMessage (): string {
        const failure = this.networkPort?.endedBy
        const hint = failure ? NETWORK_OPEN_FAILURE_HINTS[failure.reason] : null
        return hint
            ? this.translate.instant(hint, { port: serialPortLabel(this.profile.options.port) })
            : 'Port closed'
    }

    /** Says what is to be known of a port on another machine once it is open, and has the server's changes followed */
    private tellOfThePort (): void {
        const port = this.networkPort
        if (!port) {
            return
        }
        const address = serialPortLabel(this.profile.options.port)
        if (!port.speaksRfc2217) {
            this.emitServiceMessage(this.translate.instant(NETWORK_OPEN_FAILURE_HINTS.unsupported, { port: address }))
        }
        for (const each of port.adjusted) {
            this.emitServiceMessage(this.translate.instant(_('The server kept the {setting} at {kept}, not {asked}'), {
                setting: this.translate.instant(settingName(each.setting)),
                kept: each.kept,
                asked: each.asked,
            }))
        }
        if (port.wordUnsaid) {
            this.emitServiceMessage(this.translate.instant(_('The server did not ask for the word: it was not said')))
        }
        port.onChanged = what => {
            void this.zone.run(() => this.changedByServer(what))
        }
    }

    /** The server changed the port from there: the profile goes on with it, and the lines shown are the server's */
    private async changedByServer (what: NetworkChange): Promise<void> {
        const port = this.networkPort
        if (!port) {
            return
        }
        if (what === 'baudRate') {
            const { baudRate } = await port.getBaudRate()
            this.rateChanged(baudRate)
            this.emitServiceMessage(this.translate.instant(_('The server changed the baud rate to {rate}'), { rate: baudRate }))
        } else {
            const lines = port.lines
            this.modemLines.adopt({ dtr: lines.dtr, rts: lines.rts, brk: lines.brk })
        }
    }

    /**
     * What to say of a failure while the port is used: for one on another machine, why the server
     * did as it did, in the user's language; for one of this machine, the driver's word.
     */
    describePortFailure (error: unknown): string {
        const address = serialPortLabel(this.profile.options.port)
        if (error instanceof NetworkPortError) {
            const t = (text: string, params: object = {}): string => this.translate.instant(text, params)
            const state = t(error.kept === 'on' ? _('asserted') : _('deasserted'))
            switch (error.reason) {
                case 'rejected':
                    if (error.what === 'baudRate') {
                        return t(_('The server kept the baud rate at {rate}'), { rate: error.kept })
                    }
                    if (error.what === 'brk') {
                        return t(_('The server kept Break {state}'), { state })
                    }
                    return t(_('The server kept {line} {state}'), { line: (error.what ?? '').toUpperCase(), state })
                case 'timeout':
                    return t(_('The server did not answer in time'))
                default: {
                    const hint = NETWORK_OPEN_FAILURE_HINTS[error.reason]
                    return hint ? t(hint, { port: address }) : error.message
                }
            }
        }
        return error instanceof Error ? error.message : String(error)
    }

    /** The rate of the port changed: the profile goes on with it, and whoever shows it is told */
    private rateChanged (baudRate: number): void {
        this.profile.options.baudrate = baudRate
        this.share?.settingsChanged()
        this.onBaudRateChanged?.(baudRate)
    }

    private linesFailed (error: Error): void {
        this.logger.warn(`Cannot set the modem lines of ${this.profile.options.port}: ${error.message}`)
        // of a port on another machine, why nothing changed is worth a word on the screen
        if (error instanceof NetworkPortError && (error.reason === 'rejected' || error.reason === 'unsupported')) {
            this.zone.run(() => this.notifications.error(this.describePortFailure(error)))
        }
    }

    write (data: Buffer): void {
        this.serial?.write(data)
    }

    /**
     * Changes the rate of the open port, and makes it the one the profile goes on with. A port
     * that cannot do the new rate is left as it was, and the caller is told: the failure goes to
     * the callback here, where leaving it to the port would have it come as an error event, which
     * ends the session.
     */
    updateBaudRate (baudRate: number): Promise<void> {
        if (!this.serial) {
            return Promise.reject(new Error('The port is not open'))
        }
        return changePortBaudRate(this.serial, baudRate).then(() => this.rateChanged(baudRate))
    }

    /** The DTR line as this session set it last */
    get dtr (): boolean {
        return this.modemLines.dtr
    }

    /** The RTS line as this session set it last */
    get rts (): boolean {
        return this.modemLines.rts
    }

    /** Raises or lowers the Data Terminal Ready line; many devices reset on a low DTR */
    setDTR (on: boolean): void {
        this.modemLines.setDTR(on)
    }

    /** Raises or lowers the Request To Send line */
    setRTS (on: boolean): void {
        this.modemLines.setRTS(on)
    }

    /** Holds the Break condition for a moment, which many devices take as a reset or interrupt signal */
    sendBreak (durationMs = 300): void {
        this.modemLines.sendBreak(durationMs)
    }

    /**
     * Sets DTR and RTS as given, and resolves once the port has them, or rejects with the port's
     * word for why it has not — for a caller that has to know, where the toolbar's buttons only
     * have it logged.
     */
    setLines (lines: LineSettings): Promise<void> {
        return this.modemLines.setLines(lines)
    }

    /** Holds Break for `durationMs` and resolves once it is let go; rejects as `setLines` does */
    holdBreak (durationMs = 300): Promise<void> {
        return this.modemLines.holdBreak(durationMs)
    }

    /** Whether the port is shared over the network right now */
    get sharing (): boolean {
        return this.share?.listening ?? false
    }

    /** Where the port is shared, as `host:port`; null while it is not */
    get shareAddress (): string | null {
        const address = this.share?.address
        return address ? `${address.host}:${address.port}` : null
    }

    /** The client let in to the shared port, by its address; null while there is none */
    get shareClient (): string | null {
        return this.share?.clientAddress ?? null
    }

    /**
     * Shares the open port over the network, as RFC 2217: one client at a time reads what the
     * device says, writes to it, and sets the port. Said where it went to, and what other machines
     * can reach it at when it listens for them. Fails when the port to listen on is taken.
     */
    async startSharing (options: ShareListenOptions): Promise<string> {
        if (!this.open || !this.serial || this.network) {
            throw new Error('The port is not open')
        }
        // no address at all would have the port listen for every network; the callers say so before, in the user's language
        if (!isListenAddress(options.host)) {
            throw new Error(this.translate.instant(_('The port is not shared: {host} is no address to listen at'), { host: options.host }))
        }
        await this.stopSharing()
        const share = new SerialShareServer(this.sharedPort, this.shareHandlers)
        const address = await share.listen(options).catch((error: unknown) => {
            this.share = null
            throw error
        })
        this.share = share
        const host = address.host
        let message = this.translate.instant(_('Port shared at {address}'), { address: `${host}:${address.port}` })
        if (listensBeyondThisMachine(host)) {
            const elsewhere = lanAddresses().map(one => `${one}:${address.port}`)
            if (elsewhere.length) {
                message += ' ' + this.translate.instant(_('Other machines reach it at {addresses}'), { addresses: elsewhere.join(', ') })
            }
        }
        this.said(message)
        return `${host}:${address.port}`
    }

    /** Stops sharing the port, letting the client go if there is one */
    async stopSharing (): Promise<void> {
        const share = this.share
        this.share = null
        await share?.stop()
    }

    /** Says something in the terminal from inside Angular, as what comes from the network does not */
    private said (message: string): void {
        this.zone.run(() => this.emitServiceMessage(message))
    }

    /** Shares the port as the profile says, once it is open; what cannot be is said in the terminal, and the port stays open */
    private async shareAsSet (): Promise<void> {
        const share = shareOptionsOf(this.profile.options)
        if (this.network || !share.enabled) {
            return
        }
        // a profile written by hand may name no address to listen at: nothing is shared then, rather than every network
        const said = (text: string, params: object = {}): string => this.translate.instant(text, params)
        if (share.host.trim() === '') {
            this.emitServiceMessage(said(_('The port is not shared: no address to listen at was given')))
            return
        }
        if (!isListenAddress(share.host)) {
            this.emitServiceMessage(said(_('The port is not shared: {host} is no address to listen at'), { host: share.host }))
            return
        }
        try {
            await this.startSharing({ host: share.host, port: share.port, word: share.word || undefined })
        } catch (error) {
            this.emitServiceMessage(this.translate.instant(_('Cannot share the port at {host}:{port}: {reason}'), {
                host: share.host,
                port: share.port,
                reason: error instanceof Error ? error.message : String(error),
            }))
        }
    }

    /** What the sharing tells of its client, said in the terminal as the port's own messages are */
    private readonly shareHandlers: ShareEvents = {
        client: address => this.said(this.translate.instant(
            address ? _('Shared: {address} attached') : _('Shared: the client left'),
            { address },
        )),
        turnedAway: (address, why) => this.said(this.translate.instant(
            why === 'busy' ? _('{address} was turned away: a client is attached already') : _('{address} was turned away: it did not say the word'),
            { address },
        )),
        changed: (what, value) => {
            // the port was changed as this session changes it, and the rate followed with that; what is left is to say it
            if (what === 'baudRate') {
                this.said(this.translate.instant(_('The client changed the baud rate to {rate}'), { rate: value }))
            }
        },
        failed: failure => this.shareFailed(failure),
    }

    private shareFailed (failure: ShareFailure): void {
        const t = (text: string, params: object = {}): string => this.translate.instant(text, params)
        switch (failure.what) {
            case 'baudRate':
                this.said(t(_('The client asked for {rate} baud, which the port cannot do'), { rate: failure.requested }))
                return
            case 'lines':
                this.said(t(_('The client asked for the lines, which the port could not take')))
                return
            case 'setting':
                this.said(t(_('The client asked for another {setting}, which cannot be changed on an open port'), {
                    setting: t(settingName(failure.setting)),
                }))
                return
            default:
                this.said(t(_('The client was let go: it did not read what the device said')))
        }
    }

    /**
     * Resolves once the port is closed, so that the next session can open it: Windows hands out
     * a port once at a time. The sharing ends first, so that no client is left on a port that is closing.
     */
    async destroy (): Promise<void> {
        this.tearingDown = true
        this.serviceMessage.complete()
        await super.destroy()
        // A port that was still being opened could not be closed above: it can be now
        await this.opened.catch(() => null)
        await this.stopSharing()
        await closeSerialPort(this.serial)
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function, @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    resize (_columns, _rows) {
        this.streamProcessor.resize()
    }

    kill (_signal?: string): void {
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
