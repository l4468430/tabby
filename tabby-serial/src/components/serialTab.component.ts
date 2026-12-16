/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'
import { Component, Injector } from '@angular/core'
import { accessSync, constants } from 'fs'
import { Platform, SelectorOption, SelectorService } from 'tabby-core'
import { BaseTerminalTabComponent, ConnectableTerminalTabComponent } from 'tabby-terminal'
import { SerialSession, SerialProfile, shareOptionsOf } from '../api'
import { SerialFileTransfer } from '../fileTransfer/serialFileTransfer'
import { XyModemEnd, XyModemProgress, XyModemProtocol } from '../fileTransfer/xymodem'
import { SerialOpenError } from '../serialErrors'
import { SerialService } from '../services/serial.service'
import { serialPortTitle } from '../portTitle'
import { isNetworkPort, serialPortLabel } from '../net/networkPort'
import { isListenAddress } from '../listenAddress'
import { pickBaudRate } from '../baudRate'
import { rememberBaudRate } from '../lastBaudRates'

/** How often to look for a missing serial device while waiting for it */
const DEVICE_POLL_INTERVAL = 2000

/** The most that is sent at once over XMODEM or YMODEM: the file is read whole before it goes */
const MAX_TRANSFER_BYTES = 256 * 1024 * 1024

/** The name of a way of sending as it is written, XMODEM and YMODEM */
const protocolLabel = (protocol: XyModemProtocol): string => protocol.toUpperCase()

/** @hidden */
@Component({
    selector: 'serial-tab',
    template: `${BaseTerminalTabComponent.template} ${require('./serialTab.component.pug')}`,
    styleUrls: ['./serialTab.component.scss', ...BaseTerminalTabComponent.styles],
    animations: BaseTerminalTabComponent.animations,
})
export class SerialTabComponent extends ConnectableTerminalTabComponent<SerialProfile> {
    session: SerialSession|null = null
    Platform = Platform
    /** The device was missing when the port was opened; it is looked for until it is back */
    waitingForDevice = false
    /** The file being sent over XMODEM or YMODEM, while one is */
    transfer: SerialFileTransfer|null = null
    transferProgress: XyModemProgress|null = null
    /** How fast the file goes, in bytes a second since the device began taking it; told as the transfer moves on */
    transferSpeed = 0
    /** When the device took its first block, to tell the speed from */
    private sendingSince = 0
    private devicePollTimer: ReturnType<typeof setInterval>|null = null
    private checkingDevice = false
    /** The reconnect that is in progress, if any */
    private reconnecting: Promise<void>|null = null

    // eslint-disable-next-line @typescript-eslint/no-useless-constructor
    constructor (
        injector: Injector,
        private selector: SelectorService,
        private serialService: SerialService,
    ) {
        super(injector)
        this.enableToolbar = true
        // The tab is named after the port, which says what is open. A title a device sends is not
        // put in its place: nothing here would tell which plug the tab has open any more.
        this.disableDynamicTitle = true
        this.subscribeUntilDestroyed(this.destroyed$, () => {
            this.stopWaitingForDevice()
            this.transfer?.cancel()
        })
    }

    ngOnInit () {
        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendInput('\x1b[H' )
                    break
                case 'end':
                    this.sendInput('\x1b[F' )
                    break
                case 'restart-serial-session':
                    this.reconnect()
                    break
            }
        })

        super.ngOnInit()

        setImmediate(() => {
            this.setTitle(this.profileTitle())
        })
    }

    /**
     * The tab's title: the port, and the rate once one is chosen. Profiles saved by older
     * versions are named after the driver's description ("串口：Prolific 7&24E76EFA8&83"),
     * which does not say which plug the tab has open. A port on another machine is named by
     * its address there.
     */
    private profileTitle (): string {
        const portTitle = serialPortTitle(this.profile.options?.port, this.profile.options?.baudrate)
        if (portTitle) {
            return portTitle
        }
        return this.profile.name
    }

    /** The port as the toolbar names it: the address for one on another machine, the name as it is otherwise */
    get portLabel (): string | null | undefined {
        return serialPortLabel(this.profile.options?.port)
    }

    /** Whether the port is one on another machine: nothing of it is shared, as its own machine may share it */
    get portIsElsewhere (): boolean {
        return !!this.session?.network
    }

    /** What the toolbar says while the port is shared: where, and whether a client is attached */
    get sharingText (): string {
        const session = this.session
        if (!session?.sharing) {
            return ''
        }
        const attached = session.shareClient ? ' · ' + this.translate.instant(_('client attached')) : ''
        return this.translate.instant(_('Shared at {address}'), { address: session.shareAddress }) + attached
    }

    async initializeSession () {
        super.initializeSession()
        this.stopWaitingForDevice()

        const session = new SerialSession(this.injector, this.profile)
        this.setSession(session)
        // set before the port opens: its rate may change as soon as it is open, by the server of it or by a client it is shared with
        session.onBaudRateChanged = rate => this.baudRateChanged(rate)

        this.startSpinner(this.translate.instant(_('Connecting')))

        try {
            await this.session!.start()
            this.stopSpinner()
            session.emitServiceMessage(this.translate.instant(_('Port opened')))
        } catch (e) {
            this.stopSpinner()
            this.write(colors.black.bgRed(' X ') + ' ' + colors.red(e instanceof Error ? e.message : String(e)) + '\r\n')
            if (e instanceof SerialOpenError && e.reason === 'missing' && this.autoReconnectEnabled()) {
                // nothing to retry until the device is back: look for it instead
                this.waitForDevice()
            }
            return
        }
        this.session!.resize(this.size.columns, this.size.rows)
    }

    /**
     * A serial port is open once at a time, so the old session has to have closed it before the
     * new one opens it. The base class starts the new session without waiting for that, and
     * Windows then refuses the port ("permission denied"). Reconnects also run one at a time:
     * the end of the old session asks for one itself when the profile is set to reconnect.
     */
    async reconnect (): Promise<void> {
        if (this.reconnecting) {
            await this.reconnecting
            return
        }
        let finish: () => void = () => undefined
        // Set before the old session is destroyed: its end may ask for a reconnect right away
        this.reconnecting = new Promise<void>(resolve => { finish = resolve })
        try {
            // a file on its way does not go over a port that is closing
            this.transfer?.cancel()
            await this.session?.destroy()
            await super.reconnect()
        } finally {
            this.reconnecting = null
            finish()
        }
    }

    protected retryIfSessionFailed (): void {
        // the device is being waited for; a timed retry would only fail the same way
        if (this.waitingForDevice) {
            return
        }
        super.retryIfSessionFailed()
        // A port on another machine that could not be reached is left as the tab of an SSH host
        // is: any key pressed connects again, where no retry is scheduled for it. A port of this
        // machine keeps its Connect button, and is waited for while its device is gone.
        if (!this.session?.open && this.session?.network && (!this.wantsReconnect() || !this.autoReconnectEnabled())) {
            this.offerReconnection()
        }
    }

    get waitingText (): string {
        return this.translate.instant(_('Waiting for {port}…'), { port: this.profile.options.port })
    }

    /** Looks for the device every two seconds and connects as soon as it is back */
    protected waitForDevice (): void {
        if (this.devicePollTimer !== null) {
            return
        }
        this.waitingForDevice = true
        this.write(colors.black.bgWhite(' Serial ') + ' ' + this.translate.instant(_('Waiting for {port} to appear…'), { port: this.profile.options.port }) + '\r\n')
        this.devicePollTimer = setInterval(async () => {
            if (this.checkingDevice) {
                return
            }
            this.checkingDevice = true
            let back = false
            try {
                back = await this.deviceIsBack()
            } finally {
                this.checkingDevice = false
            }
            if (!back || !this.waitingForDevice) {
                return
            }
            this.stopWaitingForDevice()
            this.write(colors.black.bgWhite(' Serial ') + ' ' + this.translate.instant(_('{port} is back, connecting'), { port: this.profile.options.port }) + '\r\n')
            await this.reconnect()
            if (this.session?.open) {
                this.showDesktopNotification(this.translate.instant(_('Reconnected')), this.translate.instant(_('{port} is back'), { port: this.profile.options.port }))
            }
        }, DEVICE_POLL_INTERVAL)
    }

    /**
     * Whether the port can be opened now. On POSIX the path is checked directly so symlinks like
     * /dev/serial/by-id/... work; on Windows COM ports are not regular files, so listPorts() is checked.
     */
    private async deviceIsBack (): Promise<boolean> {
        const port = this.profile.options.port
        if (!port) {
            return false
        }
        if (this.hostApp.platform === Platform.Windows) {
            const normalize = (name: string) => name.replace(/^\\\\\.\\/, '').toUpperCase()
            const target = normalize(port)
            const ports = await this.serialService.listPorts()
            return ports.some(item => normalize(item.name) === target)
        }
        try {
            accessSync(port, constants.R_OK | constants.W_OK)
            return true
        } catch {
            return false
        }
    }

    stopWaitingForDevice (): void {
        if (this.devicePollTimer !== null) {
            clearInterval(this.devicePollTimer)
            this.devicePollTimer = null
        }
        this.checkingDevice = false
        this.waitingForDevice = false
    }

    toggleHexOutput (): void {
        if (!this.session) {
            return
        }
        this.session.setHexOutput(!this.session.hexOutput)
    }

    toggleDTR (): void {
        this.session?.setDTR(!this.session.dtr)
    }

    toggleRTS (): void {
        this.session?.setRTS(!this.session.rts)
    }

    sendBreak (): void {
        this.session?.sendBreak()
        this.notifications.notice(this.translate.instant(_('Break signal sent')))
    }

    protected attachSessionHandlers () {
        this.attachSessionHandler(this.session!.serviceMessage$, msg => {
            this.write(`\r\n${colors.black.bgWhite(' Serial ')} ${msg}\r\n`)
            this.session?.resize(this.size.columns, this.size.rows)
        })
        super.attachSessionHandlers()
    }

    protected onSessionDestroyed (): void {
        if (this.frontend) {
            // Session was closed abruptly
            this.transfer?.cancel()
            this.write('\r\n' + colors.black.bgWhite(' SERIAL ') + ` session closed\r\n`)

            super.onSessionDestroyed()
            this.waitForGoneDevice()
        }
    }

    /** The port is shared over the network: asked where to listen, with the port and the word the profile has */
    async sharePort (): Promise<void> {
        const session = this.session
        if (!session?.open || session.network) {
            return
        }
        const set = shareOptionsOf(this.profile.options)
        const host = await this.pickShareScope()
        // the list had the focus, as the button that opened it had, and both are gone now that the
        // port is shared: the terminal has it back
        this.focusTheTerminal()
        // the list was dismissed, or the session changed while it was open
        if (host === null || this.session !== session || !session.open) {
            return
        }
        try {
            await session.startSharing({ host, port: set.port, word: set.word.trim() === '' ? undefined : set.word.trim() })
        } catch (e) {
            this.notifications.error(
                this.translate.instant(_('Cannot share {port} at {address}'), { port: this.portLabel, address: `${host}:${set.port}` }),
                e instanceof Error ? e.message : String(e),
            )
        }
    }

    /** Stops sharing the port; a client that is attached is let go */
    async stopSharingPort (): Promise<void> {
        await this.session?.stopSharing()
        // what was clicked to stop the sharing went with it: the terminal has the focus back
        this.focusTheTerminal()
    }

    /** Has the terminal take the focus, where this tab is the one in front: what is typed goes to the port at once */
    private focusTheTerminal (): void {
        if (this.hasFocus) {
            this.frontend?.focus()
        }
    }

    /**
     * Where to listen for clients: this machine only, every network, or an address typed in.
     * Null when the list is dismissed, or what was typed is no address.
     */
    private async pickShareScope (): Promise<string|null> {
        return new Promise<string|null>(resolve => {
            let settled = false
            const settle = (host: string|null): void => {
                if (!settled) {
                    settled = true
                    resolve(host)
                }
            }
            const custom: SelectorOption<string|null> = {
                name: '',
                // offered once something is typed, with what was typed in it
                freeInputPattern: this.translate.instant(_('Listen at %s')),
                freeInputEquivalent: '',
                weight: -1,
                callback: filter => settle(isListenAddress(filter) ? filter.trim() : null),
            }
            const choices: SelectorOption<string|null>[] = [
                { name: this.translate.instant(_('This machine only (127.0.0.1)')), result: '127.0.0.1', weight: 0 },
                { name: this.translate.instant(_('Every network (0.0.0.0): other machines can connect')), result: '0.0.0.0', weight: 1 },
                custom,
            ]
            this.selector.show<string|null>(this.translate.instant(_('Share the port: where to listen for clients')), choices).then(host => {
                if (host !== undefined && host !== null) {
                    settle(host)
                    return
                }
                // The free entry was taken: it comes back with nothing, and says what was typed a
                // moment later. Nothing coming is a list that gave no address after all.
                setTimeout(() => settle(null), 100)
            }, () => settle(null))
        })
    }

    /**
     * Sends a file over XMODEM or YMODEM, as U-Boot takes it: with `loadx` for the first, with
     * `loady` for the second. The device is waited for to ask for the file, and until it does what
     * is typed still goes to it: the command that has it ask can be typed after the file is picked.
     * From then on nothing typed goes to the port, that it not land among the bytes of the file.
     */
    async sendFile (protocol: XyModemProtocol): Promise<void> {
        const session = this.session
        if (!session?.open || this.transfer) {
            return
        }
        const picked = await this.pickFile()
        if (!picked) {
            return
        }
        const { name, data } = picked
        if (this.session !== session || !session.open) {
            // the port closed while the file was picked
            this.say(this.translate.instant(_('{name} is not sent: the port is closed'), { name }))
            return
        }

        const transfer = this.transfer = new SerialFileTransfer(session, protocol, {
            name,
            size: data.length,
            read: async (offset, length) => data.subarray(offset, offset + length),
        }, () => {
            this.say(this.translate.instant(_('Keys are not sent while the file goes')))
        })
        this.subscribeUntilDestroyed(transfer.progress, progress => {
            // the news comes from outside Angular: the toolbar is told about it from inside. The speed
            // is told here too, of the moment: read off the clock as it were drawn, it would change
            // between one look of Angular and the next
            this.zone.run(() => {
                if (progress.phase === 'sending' && !this.sendingSince) {
                    this.sendingSince = Date.now()
                }
                this.transferProgress = progress
                this.transferSpeed = this.sendingSince ? progress.sent * 1000 / Math.max(1, Date.now() - this.sendingSince) : 0
            })
        })
        this.say(this.translate.instant(_('Sending {name} by {protocol}: waiting for the device to ask for it'), { name, protocol: protocolLabel(protocol) }))
        const end = await transfer.run()
        const said = this.howItEnded(end, name)
        this.zone.run(() => {
            if (this.transfer === transfer) {
                this.transfer = null
                this.transferProgress = null
                this.transferSpeed = 0
                this.sendingSince = 0
            }
            this.say(said.message)
        })
        if (said.farFromHere) {
            this.showDesktopNotification(name, said.message)
        }
    }

    /**
     * The file the user picks, read whole. Null when nothing is picked, or when what was the matter
     * with it is said: a file too large for the memory it would be held in, or one that cannot be read.
     */
    private async pickFile (): Promise<{ name: string, data: Buffer }|null> {
        const t = (text: string, params: object = {}) => this.translate.instant(text, params)
        // not put in the list of the app's file transfers: how the sending goes is shown in the toolbar
        const chosen = await this.platform.startUpload({ multiple: false, quiet: true }).catch((e: unknown) => {
            this.notifications.error(t(_('The file to send could not be chosen')), e instanceof Error ? e.message : String(e))
            return null
        })
        if (!chosen) {
            return null
        }
        const upload = chosen[0]
        // nothing was picked
        if (!upload) {
            return null
        }
        const name = upload.getName()
        try {
            if (upload.getSize() > MAX_TRANSFER_BYTES) {
                this.say(t(_('{name} has more than {limit} bytes: it is too large to be sent here'), { name, limit: MAX_TRANSFER_BYTES }))
                return null
            }
            return { name, data: Buffer.from(await upload.readAll()) }
        } catch (e) {
            this.say(t(_('Cannot read {name}'), { name }) + ': ' + (e instanceof Error ? e.message : String(e)))
            return null
        } finally {
            upload.close()
        }
    }

    /** Ends the sending where it stands */
    cancelTransfer (): void {
        this.transfer?.cancel()
    }

    /** How much of the file the device has acknowledged, in percent */
    get transferPercent (): number {
        const progress = this.transferProgress
        if (!progress) {
            return 0
        }
        return progress.phase === 'done' ? 100 : progress.total ? Math.floor(100 * progress.sent / progress.total) : 0
    }

    /**
     * What is said in the terminal of how the sending ended, and whether the user may have gone
     * elsewhere meanwhile, as after waiting for a device that never asked.
     */
    private howItEnded (end: XyModemEnd, name: string): { message: string, farFromHere: boolean } {
        const t = (text: string, params: object = {}) => this.translate.instant(text, params)
        switch (end.outcome) {
            case 'sent': {
                const seconds = this.sendingSince ? (Date.now() - this.sendingSince) / 1000 : 0
                return { message: t(_('{name} sent in {seconds} s'), { name, seconds: Math.round(seconds * 10) / 10 }), farFromHere: true }
            }
            case 'cancelled':
                return { message: t(_('Sending {name} was cancelled'), { name }), farFromHere: false }
            case 'refused':
                return { message: t(_('The device refused {name}'), { name }), farFromHere: true }
            case 'unanswered':
                if (end.block < 0) {
                    return { message: t(_('The device did not acknowledge the end of {name}'), { name }), farFromHere: true }
                }
                if (end.block === 0) {
                    return { message: t(_('The device did not acknowledge the header of {name}'), { name }), farFromHere: true }
                }
                return { message: t(_('The device did not acknowledge block {block} of {name}'), { block: end.block, name }), farFromHere: true }
            case 'not started':
                return { message: t(_('The device did not ask for {name} in {minutes} min'), { name, minutes: Math.round(end.waitedMs / 60_000) }), farFromHere: true }
            case 'failed':
                return { message: t(_('Cannot send {name}'), { name }) + ': ' + end.error.message, farFromHere: true }
        }
    }

    /** Says something of the port in the terminal, as the port's own messages are said */
    private say (message: string): void {
        // the tab may have been closed while the file went
        if (this.frontend) {
            this.write(`\r\n${colors.black.bgWhite(' Serial ')} ${message}\r\n`)
        }
    }

    /**
     * A device that was unplugged takes its port with it. Rather than leave the tab saying the
     * session closed, the device is looked for as it is when it was missing on opening, and the
     * port is opened again once it is back. Only when the end was not by hand and the port is
     * really gone: one that is still there closed for another reason and is left to the usual
     * handling, a timed reconnect or a key to be pressed.
     */
    private waitForGoneDevice (): void {
        const port = this.profile.options.port
        // a port on another machine has no device to wait for: a server that went is left to the usual handling
        if (!port || isNetworkPort(port) || this.isDisconnectedByHand || this.waitingForDevice) {
            return
        }
        this.deviceIsBack().then(back => {
            // a reconnect may have opened the port again in the meantime
            if (!back && !this.waitingForDevice && !this.session?.open) {
                // the port list comes from outside Angular, so the toolbar is told about the
                // waiting from inside, or it would only show it at the next change detection
                this.zone.run(() => this.waitForDevice())
            }
        }).catch(() => undefined)
    }

    /**
     * Changes the rate of the open port. A port that cannot do the new rate goes on at the old one.
     * The port's session makes the new rate the one the profile goes on with, and tells of it,
     * as it does of a change made by a client the port is shared with.
     */
    async changeBaudRate (): Promise<void> {
        const port = this.portLabel
        const rate = await pickBaudRate(this.selector, this.translate, this.profile.options.baudrate)
        if (rate === null || !this.session?.open) {
            return
        }
        try {
            await this.session.updateBaudRate(rate)
        } catch (e) {
            this.notifications.error(
                this.translate.instant(_('Cannot switch {port} to {baudrate} baud'), { port, baudrate: rate }),
                this.session.describePortFailure(e),
            )
        }
    }

    /** The rate of the open port changed, from here or from another end of it: it is gone on with from now on, and the title says it */
    private baudRateChanged (rate: number): void {
        this.profile.options.baudrate = rate
        if (this.profile.options.port) {
            rememberBaudRate(window.localStorage, this.profile.options.port, rate)
        }
        this.setTitle(this.profileTitle())
    }

    /** Whether what is typed is shown on the spot, for a device that does not echo it */
    get localEcho (): boolean {
        return this.profile.options.inputMode === 'local-echo'
    }

    /** Shows or stops showing what is typed. The mode is read as each character is typed, so it takes effect at once. */
    toggleLocalEcho (): void {
        this.profile.options.inputMode = this.localEcho ? null : 'local-echo'
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.endsWith('close\r') ||
        this.recentInputs.endsWith('quit\r')
    }
}
