import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import iconv from 'iconv-lite'
import { StringDecoder } from 'string_decoder'
import { SessionMiddleware } from 'tabby-terminal'

/** The encodings offered, with what they are for; UTF-8 comes first as the default */
export interface EncodingInfo {
    /** The name iconv-lite knows */
    id: string
    /** What it is for, shown in menus and settings; translated */
    label: string
}

export const ENCODINGS: EncodingInfo[] = [
    { id: 'utf-8', label: _('Unicode (UTF-8)') },
    { id: 'gb18030', label: _('Simplified Chinese (GB18030, GBK, GB2312)') },
    { id: 'big5', label: _('Traditional Chinese (Big5)') },
    { id: 'shift_jis', label: _('Japanese (Shift_JIS)') },
    { id: 'euc-jp', label: _('Japanese (EUC-JP)') },
    { id: 'euc-kr', label: _('Korean (EUC-KR)') },
    { id: 'koi8-r', label: _('Russian (KOI8-R)') },
    { id: 'windows-1252', label: _('Western European (Windows-1252)') },
    { id: 'iso-8859-1', label: _('Western European (ISO-8859-1)') },
]

/** The encoding that needs no conversion */
export const DEFAULT_ENCODING = 'utf-8'

/** The name of an encoding as this module knows it, or the default when it is not supported */
export function normalizeEncoding (name: string | undefined | null): string {
    const wanted = (name ?? '').trim().toLowerCase()
    if (wanted && iconv.encodingExists(wanted)) {
        return wanted
    }
    return DEFAULT_ENCODING
}

/**
 * Converts what a session prints from another character encoding into UTF-8, and what is typed
 * into it the other way. With UTF-8 everything passes through untouched.
 *
 * Sits in front of the UTF-8 splitter in a session's middleware stack, so that the splitter only
 * ever sees whole UTF-8 sequences; ZModem, which needs the bytes as they are, stays in front of it.
 */
export class EncodingMiddleware extends SessionMiddleware {
    private decoder: ReturnType<typeof iconv.getDecoder> | null = null
    private encoder: ReturnType<typeof iconv.getEncoder> | null = null
    private inputDecoder = new StringDecoder('utf8')
    private encoding = DEFAULT_ENCODING

    constructor (encoding?: string | null) {
        super()
        this.setEncoding(encoding)
    }

    /** The encoding in effect right now */
    get currentEncoding (): string {
        return this.encoding
    }

    /** Switches the encoding; what the old one still held back is written out first */
    setEncoding (name: string | null | undefined): void {
        const next = normalizeEncoding(name)
        if (next === this.encoding) {
            return
        }
        this.flush()
        this.encoding = next
        if (next === DEFAULT_ENCODING) {
            this.decoder = null
            this.encoder = null
            return
        }
        this.decoder = iconv.getDecoder(next)
        this.encoder = iconv.getEncoder(next)
    }

    feedFromSession (data: Buffer): void {
        if (!this.decoder) {
            super.feedFromSession(data)
            return
        }
        // a character split between two chunks is held back until it is complete
        const text = this.decoder.write(data)
        if (text) {
            this.outputToTerminal.next(Buffer.from(text, 'utf8'))
        }
    }

    feedFromTerminal (data: Buffer): void {
        if (!this.encoder) {
            super.feedFromTerminal(data)
            return
        }
        const bytes = this.encoder.write(this.inputDecoder.write(data)) as Buffer | undefined
        if (bytes?.length) {
            this.outputToSession.next(bytes)
        }
    }

    close (): void {
        this.flush()
        super.close()
    }

    /** Writes out what the current encoding was still holding, then forgets it */
    private flush (): void {
        // iconv-lite returns undefined from end() when nothing is pending
        const rest = this.decoder?.end() as string | undefined
        const tail = this.encoder?.end() as Buffer | undefined
        this.decoder = null
        this.encoder = null
        this.inputDecoder = new StringDecoder('utf8')
        if (rest) {
            this.outputToTerminal.next(Buffer.from(rest, 'utf8'))
        }
        if (tail?.length) {
            this.outputToSession.next(tail)
        }
    }
}
