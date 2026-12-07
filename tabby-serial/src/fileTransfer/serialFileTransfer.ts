import { Subject } from 'rxjs'
import { SessionMiddleware } from 'tabby-terminal'
import type { SerialSession } from '../api'
import { XyModemEnd, XyModemProgress, XyModemProtocol, XyModemSender, XyModemTransport } from './xymodem'

/**
 * Stands first in what the session passes on: what the port brings goes by the transfer, which
 * takes the bytes the protocol speaks out of it and lets the rest on, of what the device says.
 * The keys typed meanwhile go no further once the file goes: they would land among its bytes.
 * Until the device asks for the file they do go on: the command that has it ask is typed then.
 */
class TransferGuard extends SessionMiddleware {
    private keysHeld = false

    constructor (private sender: XyModemSender, private onKeysHeld: () => void) {
        super()
    }

    feedFromSession (data: Buffer): void {
        const rest = this.sender.take(data)
        if (rest.length) {
            this.outputToTerminal.next(rest)
        }
    }

    feedFromTerminal (data: Buffer): void {
        if (!this.sender.asked) {
            this.outputToSession.next(data)
            return
        }
        if (!this.keysHeld) {
            this.keysHeld = true
            this.onKeysHeld()
        }
    }
}

/** Sends a file with XMODEM or YMODEM over a serial session that is open */
export class SerialFileTransfer {
    private readonly sender: XyModemSender
    private readonly guard: TransferGuard
    /** Where the transfer stands, each time it moves on */
    readonly progress = new Subject<XyModemProgress>()

    constructor (private session: SerialSession, protocol: XyModemProtocol, file: Omit<XyModemTransport, 'write'>, onKeysHeld: () => void = () => undefined) {
        this.sender = new XyModemSender(protocol, { ...file, write: data => session.write(data) }, {
            onProgress: progress => this.progress.next(progress),
        })
        this.guard = new TransferGuard(this.sender, onKeysHeld)
    }

    /** Whether the device has asked for the file, and the file is going */
    get asked (): boolean {
        return this.sender.asked
    }

    /** Sends the file, and leaves the session as it was */
    async run (): Promise<XyModemEnd> {
        this.session.middleware.unshift(this.guard)
        try {
            return await this.sender.run()
        } finally {
            this.session.middleware.remove(this.guard)
            this.guard.close()
        }
    }

    /** Ends the transfer where it stands */
    cancel (): void {
        this.sender.cancel()
    }
}
