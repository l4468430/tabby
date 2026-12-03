/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'
import { Component, Injector } from '@angular/core'
import { accessSync, constants } from 'fs'
import { Platform, SelectorService } from 'tabby-core'
import { BaseTerminalTabComponent, ConnectableTerminalTabComponent } from 'tabby-terminal'
import { SerialSession, BAUD_RATES, SerialProfile } from '../api'
import { SerialOpenError } from '../serialErrors'
import { SerialService } from '../services/serial.service'
import { serialPortTitle } from '../portTitle'

/** How often to look for a missing serial device while waiting for it */
const DEVICE_POLL_INTERVAL = 2000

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
        this.subscribeUntilDestroyed(this.destroyed$, () => this.stopWaitingForDevice())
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
     * which does not say which plug the tab has open.
     */
    private profileTitle (): string {
        const portTitle = serialPortTitle(this.profile.options?.port, this.profile.options?.baudrate)
        if (portTitle) {
            return portTitle
        }
        return this.profile.name
    }

    async initializeSession () {
        super.initializeSession()
        this.stopWaitingForDevice()

        const session = new SerialSession(this.injector, this.profile)
        this.setSession(session)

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
            this.write('\r\n' + colors.black.bgWhite(' SERIAL ') + ` session closed\r\n`)

            super.onSessionDestroyed()
        }
    }

    async changeBaudRate () {
        const rate = await this.selector.show(
            this.translate.instant(_('Baud rate')),
            BAUD_RATES.map(x => ({
                name: x.toString(), result: x, weight: x,
            })),
        )
        this.session?.serial?.update({ baudRate: rate })
        this.profile.options.baudrate = rate
        // the rate is part of the title
        this.setTitle(this.profileTitle())
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.endsWith('close\r') ||
        this.recentInputs.endsWith('quit\r')
    }
}
