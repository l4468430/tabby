import type { CommandEntry } from '../history/commandHistory'
import { fitRow, logicalLine, pickSuggestion, promptOf, readInput, readLineAfterPrompt, type Screen } from './suggest'

/** What the suggester needs from the terminal it works for */
export interface SuggesterHost {
    /** The screen as it is now; null when nothing is to be suggested: no terminal ready, an alternate screen, a selection, no focus */
    screen: () => Screen | null
    /** Shows the rest of a command after the cursor, in gray; nothing when null */
    show: (text: string | null, accept: () => void) => void
    /** Sends text to the session as if it was typed */
    send: (text: string) => void
    /** The commands typed before, newest first */
    history: () => Pick<CommandEntry, 'command' | 'session'>[]
    /** The name of the session typed into */
    session: () => string
    /** Suggestions come once this many characters are typed */
    minLength: () => number
    /** What has been typed since the last Enter, as the keystrokes tell it */
    tracker: () => { pending: string, dirty: boolean }
    /** Calls back once the output has come to rest, the next time the terminal changes */
    rest: (callback: () => void) => void
}

/**
 * Suggests the rest of a command from the history as the user types, the way Fish does: the rest
 * of the first command in the history that goes on from what is typed is shown in gray after the
 * cursor, and the user takes it with → or End.
 *
 * What is typed is read off the screen, so that every shell is served without being integrated
 * with. The prompt is learned when the output comes to rest after an Enter, the cursor then being
 * where the shell leaves it, right after the prompt; what is typed is what follows the prompt on
 * the line, up to the cursor. A prompt is learned again whenever the output comes to rest and
 * nothing was typed since, as a command that prints in bursts comes to its prompt at last.
 *
 * The screen is read only while something is typed or shown, so that output streaming by does
 * not cost anything.
 */
export class CommandSuggester {
    /** The cells of the prompt, as learned when the output last came to rest */
    private prompt: string[] | null = null
    /** Whether the prompt is to be learned when the output comes to rest */
    private learning = true
    /** The input a suggestion is shown for, if any */
    private shown: string | null = null
    /** The input Backspace took a suggestion away from, not to be suggested again until it changes some other way */
    private dismissed: string | null = null
    /** Set when disposed: a look at the screen queued before is not carried out after */
    private disposed = false

    constructor (private host: SuggesterHost) { }

    /** What was sent to the session, as it was sent */
    typed (data: string): void {
        if (this.disposed) {
            return
        }
        if (data.includes('\r') || data.includes('\x03')) {
            // Enter, or Ctrl-C: another prompt is coming
            this.learning = true
            this.dismissed = null
        }
        const last = data[data.length - 1]
        if (last === '\x7f' || last === '\b') {
            if (this.shown !== null) {
                this.dismissed = this.shown
            }
        } else if (last >= ' ') {
            this.dismissed = null
        }
    }

    /** Looks at the screen anew: the output changed, the cursor moved, or the terminal did */
    refresh (): void {
        if (this.disposed) {
            return
        }
        const tracker = this.host.tracker()
        // nothing typed since Enter, as far as the keystrokes tell
        const idle = tracker.pending === '' && !tracker.dirty
        if (this.learning || idle) {
            this.host.rest(() => this.learn())
        }
        if (idle && !this.learning && this.shown === null) {
            // Nothing is typed and nothing shown; the output may go on streaming, there is nothing
            // to read until it comes to rest.
            return
        }
        const screen = this.host.screen()
        if (!screen) {
            this.clear()
            return
        }
        this.update(screen)
    }

    /** Learns the prompt where the cursor came to rest, and looks at the screen anew */
    private learn (): void {
        if (this.disposed) {
            return
        }
        const screen = this.host.screen()
        const line = screen && logicalLine(screen)
        if (line) {
            this.prompt = promptOf(line)
            this.learning = false
        }
        if (screen) {
            this.update(screen)
        }
    }

    private update (screen: Screen): void {
        const line = logicalLine(screen)
        const input = line ? readInput(line, this.prompt, screen.getLine(screen.cursorRow + 1)) : null
        if (input === null || input.trim().length < this.host.minLength() || this.dismissed?.startsWith(input)) {
            this.clear()
            return
        }
        const rest = pickSuggestion(input, this.host.history(), this.host.session())
        const text = rest === null ? null : fitRow(rest, screen.cols - screen.cursorX)
        if (text === null) {
            this.clear()
            return
        }
        this.shown = input
        this.host.show(text, () => this.take(text))
    }

    private take (text: string): void {
        this.clear()
        this.dismissed = null
        this.host.send(text)
        this.refresh()
    }

    private clear (): void {
        if (this.shown === null) {
            return
        }
        this.shown = null
        this.host.show(null, () => undefined)
    }

    dispose (): void {
        this.disposed = true
        this.shown = null
        this.host.show(null, () => undefined)
    }

    /** Reads whatever is currently typed after the learned prompt on the given screen, if recognizable */
    currentLine (screen: Screen | null): string | null {
        if (this.disposed || !screen) {
            return null
        }
        const line = logicalLine(screen)
        return line ? readLineAfterPrompt(line, this.prompt) : null
    }
}
