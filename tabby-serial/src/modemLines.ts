// The modem lines of a serial port — DTR and RTS, and the Break condition — as the session keeps
// them, and the way a change reaches the port.

/** What setting the lines needs of a serial port */
export interface LineCapablePort {
    readonly isOpen: boolean
    set: (options: { brk: boolean, cts: boolean, dtr: boolean, rts: boolean }, callback: (error?: Error | null) => void) => void
}

/** Which of DTR and RTS to set; either may be left out, and is then as it was */
export interface LineSettings {
    dtr?: boolean
    rts?: boolean
}

/**
 * The lines as the session would have them. A port opens with DTR and RTS raised.
 *
 * Every change goes to the port naming all the lines, because the library fills in what is left out
 * with its own defaults (DTR and RTS set). The buttons of the toolbar only have a failure logged: it
 * must not reach the port's error handler, which ends the session. A caller acting for another — an
 * AI agent over the bridge, say — has to know whether the port took the lines, and `setLines` and
 * `holdBreak` tell it.
 */
export class ModemLines {
    dtr = true
    rts = true
    /** Whether Break is held: lines set meanwhile go to the port with it still held */
    private breakHeld = false

    constructor (
        private port: () => LineCapablePort | null | undefined,
        private failed: (error: Error) => void,
        private pause: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
    ) { }

    /** Raises or lowers DTR; many devices reset on a low DTR. A failure is logged */
    setDTR (on: boolean): void {
        this.dtr = on
        this.apply().catch(this.failed)
    }

    /** Raises or lowers RTS. A failure is logged */
    setRTS (on: boolean): void {
        this.rts = on
        this.apply().catch(this.failed)
    }

    /** Holds Break for `durationMs`. A failure is logged */
    sendBreak (durationMs = 300): void {
        this.holdBreak(durationMs).catch(this.failed)
    }

    /**
     * Sets DTR and RTS as given, and resolves once the port has them. It rejects with the port's
     * word for why it has not — a device without modem lines, say — and the lines are then as they
     * were. A port that is not open is asked nothing.
     */
    async setLines (lines: LineSettings): Promise<void> {
        const before = { dtr: this.dtr, rts: this.rts }
        if (typeof lines.dtr === 'boolean') {
            this.dtr = lines.dtr
        }
        if (typeof lines.rts === 'boolean') {
            this.rts = lines.rts
        }
        try {
            await this.apply()
        } catch (error) {
            this.dtr = before.dtr
            this.rts = before.rts
            throw error
        }
    }

    /**
     * Holds Break for `durationMs`, and resolves once it is let go. It rejects as `setLines` does,
     * and then Break is not held. Lines set while it is held reach the port with Break still held.
     */
    async holdBreak (durationMs = 300): Promise<void> {
        this.breakHeld = true
        try {
            await this.apply()
            await this.pause(durationMs)
        } finally {
            this.breakHeld = false
            await this.apply()
        }
    }

    private apply (): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const port = this.port()
            if (!port?.isOpen) {
                resolve()
                return
            }
            const failed = (error: unknown): void => reject(error instanceof Error ? error : new Error(String(error)))
            try {
                port.set({ brk: this.breakHeld, cts: false, dtr: this.dtr, rts: this.rts }, error => {
                    if (error) {
                        failed(error)
                    } else {
                        resolve()
                    }
                })
            } catch (error) {
                failed(error)
            }
        })
    }
}
