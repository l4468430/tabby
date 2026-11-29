import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { ensureDirectory, OutputLogger } from '../src/logging/outputLogger'

function tempDir (t: TestContext): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tabby-session-tools-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

function read (file: string): string {
    return readFileSync(file, 'utf8')
}

test('writes one line per line of output, stripping escape sequences', (t) => {
    const file = path.join(tempDir(t), 'a.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', linePrefix: () => '[t]', eol: '\n' })
    logger.open()
    assert.equal(logger.active, true)
    logger.writeOutput(Buffer.from('\x1b[32mhello\x1b[0m world\r\nnext'))
    logger.close()
    assert.equal(logger.active, false)
    assert.equal(read(file), '[t] hello world\n[t] next\n[t] ----- Session ended -----\n')
})

test('a lone carriage return ends a line and backspace erases', (t) => {
    const file = path.join(tempDir(t), 'b.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('10%\r20%\r\ndone\b\bne\n'))
    logger.close()
    assert.equal(read(file), '10%\n20%\ndone\n----- Session ended -----\n')
})

test('splits output across chunks without breaking lines or characters', (t) => {
    const file = path.join(tempDir(t), 'c.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    const bytes = Buffer.from('中文 ok\n')
    logger.writeOutput(bytes.subarray(0, 1))
    logger.writeOutput(bytes.subarray(1, 6))
    logger.writeOutput(bytes.subarray(6))
    logger.close()
    assert.equal(read(file), '中文 ok\n----- Session ended -----\n')
})

test('marks keyboard input and skips an empty input line', (t) => {
    const file = path.join(tempDir(t), 'd.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeInput(Buffer.from('ls\x7f'))
    logger.writeInput(Buffer.from(' -la\r'))
    logger.writeInput(Buffer.from('\r'))
    logger.writeInput(Buffer.from('\x1b[A'))
    logger.close()
    assert.equal(read(file), '[INPUT] ls -la\n----- Session ended -----\n')
})

test('keeps sessions apart when appending to an existing file', (t) => {
    const file = path.join(tempDir(t), 'e.log')
    writeFileSync(file, 'old\n')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n', sessionDescription: 'ssh: lab' })
    logger.open()
    logger.writeOutput(Buffer.from('new\n'))
    logger.close()
    assert.equal(read(file), 'old\n----- Session started (ssh: lab) -----\nnew\n----- Session ended -----\n')
})

test('overwrites an existing file and writes no session marker', (t) => {
    const file = path.join(tempDir(t), 'f.log')
    writeFileSync(file, 'old\n')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'overwrite', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('new\n'))
    logger.close()
    assert.equal(read(file), 'new\n----- Session ended -----\n')
})

test('cuts lines that never end', (t) => {
    const file = path.join(tempDir(t), 'g.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n', maxLineLength: 5 })
    logger.open()
    logger.writeOutput(Buffer.from('abcdefghij'))
    logger.close()
    assert.equal(read(file), 'abcdef\nghij\n----- Session ended -----\n')
})

test('creates missing directories level by level', (t) => {
    const dir = path.join(tempDir(t), 'a', 'b', 'c')
    ensureDirectory(dir)
    ensureDirectory(dir) // already there
    const logger = new OutputLogger({ filePath: path.join(dir, 'x.log'), onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('ok\n'))
    logger.close()
    assert.equal(read(path.join(dir, 'x.log')), 'ok\n----- Session ended -----\n')
})

test('reports a file that cannot be opened, once, and stays inactive', () => {
    let reported = 0
    const logger = new OutputLogger({
        filePath: '/proc/definitely-not-writable/x.log',
        onExistingFile: 'append',
        onError: () => reported++,
    })
    logger.open()
    logger.writeOutput(Buffer.from('x\n'))
    logger.close()
    assert.equal(logger.active, false)
    assert.ok(logger.error)
    assert.equal(reported, 1)
})

test('closing twice is harmless', (t) => {
    const file = path.join(tempDir(t), 'h.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.close()
    logger.close()
})
