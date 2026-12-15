import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'

import { Injector, Component } from '@angular/core'

import { take } from 'rxjs'

import { ConnectableTerminalProfile } from './interfaces'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'
import { GetRecoveryTokenOptions, ProfilesService, RecoveryToken } from 'tabby-core'


/**
 * A class to base your custom connectable terminal tabs on
 */
@Component({ template: '' })
export abstract class ConnectableTerminalTabComponent<P extends ConnectableTerminalProfile> extends BaseTerminalTabComponent<P> {

    protected reconnectOffered = false
    protected isDisconnectedByHand = false
    /** Reconnect attempts in a row that did not lead to a connection that stayed up */
    private reconnectAttempts = 0
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null
    private reconnectingAsScheduled = false
    /**
     * Set until the first connection of a tab that was reopened with its history is made. For
     * profiles set so, a connection clears the terminal of the messages of the connection, which
     * would take the history with it: the history is put back then, before anything else.
     */
    private historyToPutBack = false

    constructor (protected injector: Injector) {
        super(injector)

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }

            switch (hotkey) {
                case 'reconnect-tab':
                    this.reconnect()
                    this.notifications.notice(this.translate.instant('Reconnect'))
                    break
                case 'disconnect-tab':
                    this.disconnect()
                    this.notifications.notice(this.translate.instant('Disconnect'))
                    break
            }
        })

        this.destroyed$.subscribe(() => this.cancelScheduledReconnect())

        this.sessionChanged$.subscribe(session => {
            this.cancelScheduledReconnect()
            if (session) {
                // once a connection has stayed up for a while, earlier failures no longer count
                setTimeout(() => {
                    if (this.session === session && session.open) {
                        this.reconnectAttempts = 0
                    }
                }, 5000)
            }
        })
    }

    ngOnInit (): void {
        this.logger = this.log.create(`${this.profile.type}Tab`)

        super.ngOnInit()
    }

    protected onFrontendReady (): void {
        // super.onFrontendReady() shows the history the tab was reopened with while the connection
        // is made: it is not to be lost to the clearing that connection ends with
        this.historyToPutBack = !!this.savedState
        this.initializeSession().then(
            () => {
                this.retryIfSessionFailed()
                this.clearServiceMessagesOnConnect()
            },
            () => {
                // the session has reported the error itself
                this.retryIfSessionFailed()
            },
        )
        super.onFrontendReady()
    }

    /**
    * Initialize Connectable Session.
    * Set reconnectOffered to false
    */
    async initializeSession (): Promise<void> {
        this.reconnectOffered = false
        this.isDisconnectedByHand = false
    }

    /**
    * Method called when session is destroyed. Handle the tab behavior on session end for connectable tab
    */
    protected onSessionDestroyed (): void {
        super.onSessionDestroyed()

        if (this.frontend) {
            this.frontend.resetTerminalModes()
            if (this.wantsReconnect() && !this.isDisconnectedByHand) {
                if (!this.scheduleReconnect()) {
                    this.reconnect()
                }
            } else if (this.profile.behaviorOnSessionEnd === 'keep' || !this.shouldTabBeDestroyedOnSessionClose()) {
                this.offerReconnection()
            }
        }
    }

    /**
    * Offering reconnection to the user if it hasn't been done yet.
    * Set reconnectOffered to true
    */
    offerReconnection (): void {
        if (!this.reconnectOffered) {
            this.reconnectOffered = true
            this.write(this.translate.instant(_('Press any key to reconnect')) + '\r\n')
            // take, not first: the tab may be closed before any key is pressed, and the terminal's
            // input ending then is no error
            this.input$.pipe(take(1)).subscribe(() => {
                if (!this.session?.open && this.reconnectOffered) {
                    this.reconnect()
                }
            })
        }
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        if (this.isDisconnectedByHand) {
            return false
        }
        return super.shouldTabBeDestroyedOnSessionClose()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        return {
            type: `app:${this.profile.type}-tab`,
            profile: this.profile,
            savedState: options?.includeState && this.frontend?.saveState(),
        }
    }

    async disconnect (): Promise<void> {
        this.isDisconnectedByHand = true
        await this.session?.destroy()
    }

    async reconnect (): Promise<void> {
        // a scheduled retry that now succeeds means the connection is back after failures
        const recovering = this.reconnectingAsScheduled
        const failedAttempts = this.reconnectAttempts
        if (this.reconnectingAsScheduled) {
            this.reconnectingAsScheduled = false
        } else {
            // asked for by hand: start over
            this.cancelScheduledReconnect()
            this.reconnectAttempts = 0
        }
        this.session?.destroy()
        this.frontend?.resetTerminalModes()
        this.profile = this.injector.get(ProfilesService).refreshConfigProxyForProfile(this.profile)
        try {
            await this.initializeSession()
        } finally {
            this.retryIfSessionFailed()
        }
        this.clearServiceMessagesOnConnect()
        this.session?.releaseInitialDataBuffer()
        if (recovering && this.session?.open) {
            this.notifyReconnected(failedAttempts)
        }
    }

    /** Says so on the desktop when a connection came back on its own after failed attempts */
    protected notifyReconnected (failedAttempts: number): void {
        this.showDesktopNotification(
            this.translate.instant(_('Reconnected')),
            this.translate.instant(_('{name} is back after {count} failed attempts'), { name: this.profile.name, count: failedAttempts }),
        )
    }

    private clearServiceMessagesOnConnect (): void {
        if (!(this.profile.clearServiceMessagesOnConnect && this.session?.open)) {
            return
        }
        // In the order of the tab's writings, so that it takes the messages of the connection and
        // not the output of the session that comes from now on
        const putHistoryBack = this.historyToPutBack
        this.betweenWrites(() => {
            this.frontend?.clear()
            if (putHistoryBack) {
                this.historyToPutBack = false
                this.restoreHistory()
            }
        })
    }

    /**
     * Called after a connection attempt. When it did not lead to an open session (the host was
     * unreachable, the port was busy, ...), the next attempt is scheduled for profiles that are
     * set to reconnect, as configured in "Session tools > Auto reconnect".
     */
    protected retryIfSessionFailed (): void {
        if (this.session?.open) {
            return
        }
        if (this.isDisconnectedByHand || !this.wantsReconnect()) {
            return
        }
        this.scheduleReconnect()
    }

    /**
     * Whether this session reconnects by itself: Tabby's own "when a session ends" setting,
     * or Session tools' per-profile "auto reconnect" switch.
     */
    protected wantsReconnect (): boolean {
        return this.profile.behaviorOnSessionEnd === 'reconnect' || this.profile.extensions?.['session-tools']?.autoReconnect === 'on'
    }

    /**
     * Whether retries are wanted for this profile: it may turn them on or off on its own
     * (Session tools settings in `profile.extensions`), otherwise the global setting applies.
     */
    protected autoReconnectEnabled (): boolean {
        const override = this.profile.extensions?.['session-tools']?.autoReconnect
        if (override === 'on') {
            return true
        }
        if (override === 'off') {
            return false
        }
        return !!this.config.store.sessionTools?.autoReconnect?.enabled
    }

    /**
     * Waits before the next reconnect, for as long as "Session tools > Auto reconnect" is set up.
     * Returns false when nothing is configured and the caller should reconnect right away.
     */
    private scheduleReconnect (): boolean {
        if (this.reconnectTimer !== null) {
            return true
        }
        const settings = this.config.store.sessionTools?.autoReconnect
        if (!settings || !this.autoReconnectEnabled()) {
            return false
        }
        const setting = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
        const attempt = this.reconnectAttempts++
        const maxAttempts = Math.floor(setting(settings.maxAttempts, 0))
        if (maxAttempts > 0 && attempt >= maxAttempts) {
            this.reconnectAttempts = 0
            this.notifications.error(
                this.translate.instant(_('Giving up after {count} failed attempts to reconnect'), { count: attempt }),
            )
            this.offerReconnection()
            return true
        }
        const delay = Math.min(
            setting(settings.maxDelay, 60),
            setting(settings.initialDelay, 2) * Math.pow(Math.max(1, setting(settings.multiplier, 2)), attempt),
        )
        if (attempt > 0) {
            this.write(this.translate.instant(_('Reconnecting in {seconds} seconds (attempt {count})'), { seconds: delay, count: attempt + 1 }) + '\r\n')
        }
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null
            this.reconnectingAsScheduled = true
            this.reconnect()
        }, delay * 1000)
        return true
    }

    private cancelScheduledReconnect (): void {
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        this.reconnectingAsScheduled = false
    }
}
