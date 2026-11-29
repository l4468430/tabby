import deepClone from 'clone-deep'
import { StringDecoder } from 'string_decoder'
import { Logger } from 'tabby-core'
import { SessionMiddleware } from '../api/middleware'

export interface LoginScript {
    expect: string
    send: string
    isRegex?: boolean
    optional?: boolean
    /** Milliseconds to wait before sending, once the expected text has appeared */
    delayMs?: number
}

/** How much of the recent output is kept to look for expected text in */
const ROLLING_BUFFER_SIZE = 8192

export interface LoginScriptsOptions {
    scripts: LoginScript[]
}

export class LoginScriptProcessor extends SessionMiddleware {
    private remainingScripts: LoginScript[] = []
    /** The last of the output, so that expected text split across two chunks is still found */
    private recentOutput = ''
    private decoder = new StringDecoder('utf8')

    private escapeSeqMap = {
        a: '\x07',
        b: '\x08',
        e: '\x1b',
        f: '\x0c',
        n: '\x0a',
        r: '\x0d',
        t: '\x09',
        v: '\x0b',
    }

    constructor (
        private logger: Logger,
        options: LoginScriptsOptions,
    ) {
        super()
        this.remainingScripts = deepClone(options.scripts)
        for (const script of this.remainingScripts) {
            if (!script.isRegex) {
                script.expect = this.unescape(script.expect)
            }
            script.send = this.unescape(script.send)
        }
    }

    feedFromSession (data: Buffer): void {
        // matched against what was kept of the previous chunks, so text split in two by the stream is seen whole
        this.recentOutput = (this.recentOutput + this.decoder.write(data)).slice(-ROLLING_BUFFER_SIZE)
        this.matchScripts()
        super.feedFromSession(data)
    }

    /**
     * Runs the scripts whose expected text is in the recent output, in order. A script that does not
     * match makes the ones after it wait, unless it is optional: an optional script is skipped once a
     * later one matches. What comes before a match is forgotten, so it cannot match again.
     */
    private matchScripts (): void {
        for (const script of [...this.remainingScripts]) {
            if (!script.expect || !this.remainingScripts.includes(script)) {
                continue
            }
            const end = this.find(script)
            if (end === null) {
                if (script.optional) {
                    continue
                }
                return
            }
            const index = this.remainingScripts.indexOf(script)
            const skipped = this.remainingScripts.slice(0, index).filter(x => x.optional && x.expect)
            this.remainingScripts = this.remainingScripts.filter(x => x !== script && !skipped.includes(x))
            this.recentOutput = this.recentOutput.slice(end)
            this.send(script)
        }
    }

    /** Where in the recent output the expected text ends, or null when it is not there */
    private find (script: LoginScript): number | null {
        if (script.isRegex) {
            const match = new RegExp(script.expect).exec(this.recentOutput)
            return match ? match.index + match[0].length : null
        }
        const at = this.recentOutput.indexOf(script.expect)
        return at === -1 ? null : at + script.expect.length
    }

    private send (script: LoginScript): void {
        this.logger.info('Executing script:', script.send)
        const data = Buffer.from(script.send + '\n')
        const delay = script.delayMs && script.delayMs > 0 ? script.delayMs : 0
        if (delay) {
            setTimeout(() => this.outputToSession.next(data), delay)
        } else {
            this.outputToSession.next(data)
        }
    }

    executeUnconditionalScripts (): void {
        for (const script of this.remainingScripts) {
            if (!script.expect) {
                this.logger.info('Executing script:', script.send)
                this.outputToSession.next(Buffer.from(script.send + '\n'))
                this.remainingScripts = this.remainingScripts.filter(x => x !== script)
            } else {
                break
            }
        }
    }

    unescape (line: string): string {
        line = line.replace(/\\((x\d{2})|(u\d{4}))/g, (match, g) => {
            return String.fromCharCode(parseInt(g.substr(1), 16))
        })
        return line.replace(/\\(.)/g, (match, g) => {
            return this.escapeSeqMap[g] || g
        })
    }
}
