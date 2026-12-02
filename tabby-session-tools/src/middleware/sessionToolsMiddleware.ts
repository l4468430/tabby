import { StringDecoder } from 'string_decoder'
import { SessionMiddleware } from 'tabby-terminal'

import { OutputLogger, OutputLoggerOptions } from '../logging/outputLogger'
import { LineProcessor, LineProcessorOptions } from '../processing/lineProcessor'

/**
 * Sits at the end of a session's middleware stack. Everything the session prints passes through
 * here, so this is where output is logged and processed per line.
 */
export class SessionToolsMiddleware extends SessionMiddleware {
    private logger: OutputLogger | null = null
    private processor: LineProcessor | null = null
    private decoder = new StringDecoder('utf8')
    /** When the session last printed anything (Date.now()); 0 before the first output */
    lastOutputAt = 0

    /** Whether a log file is currently being written */
    get logging (): boolean {
        return this.logger !== null
    }

    get logFilePath (): string | null {
        return this.logger?.filePath ?? null
    }

    /** Whether the log is being left out, after pauseLogging() and until resumeLogging() */
    get loggingPaused (): boolean {
        return this.logger?.paused ?? false
    }

    /** Whether output is currently processed line by line */
    get processing (): boolean {
        return this.processor !== null
    }

    feedFromSession (data: Buffer): void {
        this.lastOutputAt = Date.now()
        this.logger?.writeOutput(data)
        if (this.processor) {
            this.processor.push(this.decoder.write(data))
        } else {
            this.outputToTerminal.next(data)
        }
    }

    /** Opens the log file and starts recording; returns the logger, which may have failed to open */
    startLogging (options: OutputLoggerOptions): OutputLogger {
        this.stopLogging()
        const logger = new OutputLogger(options)
        logger.open()
        if (logger.active) {
            this.logger = logger
        }
        return logger
    }

    /** Writes out what is buffered and closes the log file */
    stopLogging (): void {
        const logger = this.logger
        this.logger = null
        logger?.close()
    }

    /** Leaves output and input out of the log until resumeLogging() */
    pauseLogging (): void {
        this.logger?.pause()
    }

    /** Ends a pause started with pauseLogging() */
    resumeLogging (): void {
        this.logger?.resume()
    }

    /** Starts processing output per line, or stops it when given null */
    setProcessor (processor: LineProcessor|null): void {
        if (this.processor === processor) {
            return
        }
        // what the old setup held back comes first, then whatever the decoder is still holding
        this.processor?.release()
        const rest = this.decoder.end()
        if (rest) {
            this.outputToTerminal.next(Buffer.from(rest, 'utf8'))
        }
        this.processor = processor
    }

    /** Processes output per line with the given settings, or stops it when given null. A running processor keeps its state */
    configureProcessor (options: LineProcessorOptions|null): void {
        if (!options) {
            this.setProcessor(null)
            return
        }
        if (this.processor) {
            this.processor.setOptions(options)
        } else {
            this.setProcessor(new LineProcessor(options, text => this.outputToTerminal.next(Buffer.from(text, 'utf8'))))
        }
    }

    /** Keyboard input headed for the session; only recorded while logging is active */
    writeInput (data: Buffer): void {
        this.logger?.writeInput(data)
    }

    close (): void {
        this.setProcessor(null)
        this.stopLogging()
        super.close()
    }
}
