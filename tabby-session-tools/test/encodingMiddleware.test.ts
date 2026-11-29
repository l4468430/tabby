import assert from 'node:assert/strict'
import iconv from 'iconv-lite'
import { test } from 'node:test'

import { DEFAULT_ENCODING, EncodingMiddleware, ENCODINGS, normalizeEncoding } from '../src/middleware/encodingMiddleware'

/** Collects what a middleware hands on in one direction */
function collect (observable: { subscribe: (fn: (data: Buffer) => void) => unknown }): { text: () => string, buffers: () => Buffer[] } {
    const buffers: Buffer[] = []
    observable.subscribe(data => buffers.push(data))
    return { text: () => Buffer.concat(buffers).toString('utf8'), buffers: () => buffers }
}

test('UTF-8 passes through untouched, in both directions', () => {
    const middleware = new EncodingMiddleware()
    const toTerminal = collect(middleware.outputToTerminal$)
    const toSession = collect(middleware.outputToSession$)
    const output = Buffer.from('héllo 中文 🎉\n')
    const input = Buffer.from('ls -la 中文\r')
    middleware.feedFromSession(output)
    middleware.feedFromTerminal(input)
    assert.equal(middleware.currentEncoding, DEFAULT_ENCODING)
    assert.deepEqual(toTerminal.buffers(), [output])
    assert.deepEqual(toSession.buffers(), [input])
})

test('GBK output becomes UTF-8, even when a character is split between two chunks', () => {
    const middleware = new EncodingMiddleware('gbk')
    const toTerminal = collect(middleware.outputToTerminal$)
    const bytes = iconv.encode('连接成功 connection ok\n', 'gbk')
    // one byte at a time: every multi-byte character is split
    for (const byte of bytes) {
        middleware.feedFromSession(Buffer.from([byte]))
    }
    assert.equal(toTerminal.text(), '连接成功 connection ok\n')
})

test('what is typed is encoded for the session, and a pasted character split in two survives', () => {
    const middleware = new EncodingMiddleware('gb18030')
    const toSession = collect(middleware.outputToSession$)
    const input = Buffer.from('echo 中文\r')
    middleware.feedFromTerminal(input.subarray(0, 6))
    middleware.feedFromTerminal(input.subarray(6))
    assert.equal(Buffer.concat(toSession.buffers()).equals(iconv.encode('echo 中文\r', 'gb18030')), true)
})

test('switching the encoding writes out what the old one held back and goes on with the new one', () => {
    const middleware = new EncodingMiddleware('big5')
    const toTerminal = collect(middleware.outputToTerminal$)
    const big5 = iconv.encode('繁體', 'big5')
    middleware.feedFromSession(big5.subarray(0, 3))
    assert.equal(toTerminal.text(), '繁')
    // the byte still held cannot form a character any more: it becomes U+FFFD
    middleware.setEncoding('shift_jis')
    assert.equal(toTerminal.text(), '繁\uFFFD')
    middleware.feedFromSession(iconv.encode('日本語', 'shift_jis'))
    assert.equal(toTerminal.text(), '繁\uFFFD日本語')
    middleware.setEncoding(DEFAULT_ENCODING)
    const raw = Buffer.from([0xf0, 0x9f, 0x8e, 0x89])
    middleware.feedFromSession(raw)
    assert.deepEqual(toTerminal.buffers().slice(-1), [raw])
})

test('an unknown encoding means UTF-8, and every offered encoding is one iconv-lite knows', () => {
    assert.equal(normalizeEncoding('bogus'), DEFAULT_ENCODING)
    assert.equal(normalizeEncoding(''), DEFAULT_ENCODING)
    assert.equal(normalizeEncoding(undefined), DEFAULT_ENCODING)
    assert.equal(normalizeEncoding(' GBK '), 'gbk')
    const middleware = new EncodingMiddleware('no such encoding')
    assert.equal(middleware.currentEncoding, DEFAULT_ENCODING)
    for (const info of ENCODINGS) {
        assert.equal(iconv.encodingExists(info.id), true, info.id)
    }
    assert.equal(ENCODINGS[0].id, DEFAULT_ENCODING)
})

test('closing writes out what is still held', () => {
    const middleware = new EncodingMiddleware('euc-kr')
    const toTerminal = collect(middleware.outputToTerminal$)
    middleware.feedFromSession(iconv.encode('한국어', 'euc-kr').subarray(0, 1))
    assert.equal(toTerminal.text(), '')
    middleware.close()
    assert.equal(toTerminal.text(), '�')
})
