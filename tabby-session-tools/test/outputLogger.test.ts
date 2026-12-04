import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test, type TestContext } from 'node:test'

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
    assert.equal(read(file), '[t] ----- Session started -----\n[t] hello world\n[t] next\n[t] ----- Session ended -----\n')
})

test('a lone carriage return ends a line and backspace erases', (t) => {
    const file = path.join(tempDir(t), 'b.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('10%\r20%\r\ndone\b\bne\n'))
    logger.close()
    assert.equal(read(file), '----- Session started -----\n10%\n20%\ndone\n----- Session ended -----\n')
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
    assert.equal(read(file), '----- Session started -----\n中文 ok\n----- Session ended -----\n')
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
    assert.equal(read(file), '----- Session started -----\n[INPUT] ls -la\n----- Session ended -----\n')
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

test('overwrites an existing file, which then starts with the session marker', (t) => {
    const file = path.join(tempDir(t), 'f.log')
    writeFileSync(file, 'old\n')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'overwrite', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('new\n'))
    logger.close()
    assert.equal(read(file), '----- Session started -----\nnew\n----- Session ended -----\n')
})

test('cuts lines that never end', (t) => {
    const file = path.join(tempDir(t), 'g.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n', maxLineLength: 5 })
    logger.open()
    logger.writeOutput(Buffer.from('abcdefghij'))
    logger.close()
    assert.equal(read(file), '----- Session started -----\nabcdef\nghij\n----- Session ended -----\n')
})

test('creates missing directories level by level', (t) => {
    const dir = path.join(tempDir(t), 'a', 'b', 'c')
    ensureDirectory(dir)
    ensureDirectory(dir) // already there
    const logger = new OutputLogger({ filePath: path.join(dir, 'x.log'), onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('ok\n'))
    logger.close()
    assert.equal(read(path.join(dir, 'x.log')), '----- Session started -----\nok\n----- Session ended -----\n')
})

test('reports a file that cannot be opened, once, and stays inactive', (t) => {
    let reported = 0
    // a file stands where a folder would have to be made: that is in the way on every platform
    const inTheWay = path.join(tempDir(t), 'not-a-directory')
    writeFileSync(inTheWay, '')
    const logger = new OutputLogger({
        filePath: path.join(inTheWay, 'x.log'),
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

test('rolls by size: the next file gets a number, and both files say where they continue', (t) => {
    const first = path.join(tempDir(t), 'server.log')
    const rolled: string[][] = []
    const clock = new Date('2026-11-29T10:00:00')
    const logger = new OutputLogger({
        filePath: first,
        onExistingFile: 'append',
        eol: '\n',
        rotation: { type: 'size', maxBytes: 36 },
        now: () => clock,
        nextFilePath: (current, roll) => roll === 1 ? path.join(path.dirname(current), 'server_1.log') : current,
        onRolled: (previous, next) => rolled.push([previous, next]),
    })
    logger.open()
    for (const line of ['one', 'two', 'three', 'four', 'five']) {
        logger.writeOutput(Buffer.from(`${line}\n`))
    }
    logger.close()
    // the start note and the first two lines fill the 36 bytes; the third line starts the next file
    assert.equal(logger.rollCount, 1)
    assert.equal(logger.filePath, path.join(path.dirname(first), 'server_1.log'))
    assert.deepEqual(rolled, [[first, path.join(path.dirname(first), 'server_1.log')]])
    assert.equal(read(first), '----- Session started -----\none\ntwo\n----- Continued in server_1.log -----\n')
    assert.equal(read(logger.filePath), '----- Continued from server.log -----\nthree\nfour\nfive\n----- Session ended -----\n')
})

test('keeps writing to the same file when there is nowhere to roll to', (t) => {
    const file = path.join(tempDir(t), 'same.log')
    const logger = new OutputLogger({
        filePath: file,
        onExistingFile: 'append',
        eol: '\n',
        rotation: { type: 'size', maxBytes: 1 },
        nextFilePath: current => current,
    })
    logger.open()
    logger.writeOutput(Buffer.from('a\nb\nc\n'))
    logger.close()
    assert.equal(logger.rollCount, 0)
    assert.equal(read(file), '----- Session started -----\na\nb\nc\n----- Session ended -----\n')
})

test('rolls at a new day and counts an existing file towards the size', (t) => {
    const dir = tempDir(t)
    const first = path.join(dir, 'session.log')
    const second = path.join(dir, 'session_20261130.log')
    let clock = new Date('2026-11-29T23:59:59')
    const logger = new OutputLogger({
        filePath: first,
        onExistingFile: 'append',
        eol: '\n',
        rotation: { type: 'daily' },
        now: () => clock,
        nextFilePath: (_current, roll, now) => roll === 1 && now.getDate() === 30 ? second : _current,
    })
    logger.open()
    logger.writeOutput(Buffer.from('late\n'))
    assert.equal(logger.filePath, first)
    clock = new Date('2026-11-30T00:00:01')
    logger.writeOutput(Buffer.from('early\n'))
    logger.writeOutput(Buffer.from('later\n'))
    logger.close()
    assert.equal(logger.rollCount, 1)
    assert.equal(read(first), '----- Session started -----\nlate\n----- Continued in session_20261130.log -----\n')
    assert.equal(read(second), '----- Continued from session.log -----\nearly\nlater\n----- Session ended -----\n')

    // what is already in a file counts towards the limit: once the notes and the next line
    // reach it, the following line goes to a new file
    writeFileSync(path.join(dir, 'full.log'), 'x'.repeat(30))
    const bySize = new OutputLogger({
        filePath: path.join(dir, 'full.log'),
        onExistingFile: 'append',
        eol: '\n',
        rotation: { type: 'size', maxBytes: 50 },
        nextFilePath: current => current.replace('.log', '_1.log'),
    })
    bySize.open()
    bySize.writeOutput(Buffer.from('next\n'))
    bySize.close()
    assert.equal(bySize.rollCount, 1)
    assert.equal(read(path.join(dir, 'full.log')), 'x'.repeat(30) + '----- Session started -----\n----- Continued in full_1.log -----\n')
    assert.equal(read(path.join(dir, 'full_1.log')), '----- Continued from full.log -----\nnext\n----- Session ended -----\n')
})

test('a session that prints nothing leaves a file with just its start and end', (t) => {
    const file = path.join(tempDir(t), 'quiet.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n', sessionDescription: 'serial: console' })
    logger.open()
    logger.close()
    assert.equal(read(file), '----- Session started (serial: console) -----\n----- Session ended -----\n')
})

test('a pause leaves output and input out of the log, finishing the line being written first', (t) => {
    const file = path.join(tempDir(t), 'paused.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('bef'))
    assert.equal(logger.paused, false)
    logger.pause()
    assert.equal(logger.paused, true)
    logger.writeOutput(Buffer.from('ore\r\nnot recorded\n'))
    logger.writeInput(Buffer.from('password\r'))
    logger.resume()
    assert.equal(logger.paused, false)
    logger.writeOutput(Buffer.from('after\n'))
    logger.close()
    assert.equal(
        read(file),
        '----- Session started -----\n' +
        'bef\n' +
        '----- Recording paused -----\n' +
        '----- Recording resumed -----\n' +
        'after\n' +
        '----- Session ended -----\n',
    )
})

test('an escape sequence that begins before a pause and ends after it is still removed whole', (t) => {
    const file = path.join(tempDir(t), 'split.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.writeOutput(Buffer.from('\x1b['))
    logger.pause()
    logger.writeOutput(Buffer.from('31mhidden\x1b[0m\n'))
    logger.resume()
    logger.writeOutput(Buffer.from('\x1b[32mgreen\x1b[0m\n'))
    logger.close()
    assert.equal(
        read(file),
        '----- Session started -----\n' +
        '----- Recording paused -----\n' +
        '----- Recording resumed -----\n' +
        'green\n' +
        '----- Session ended -----\n',
    )
})

test('pausing or resuming again changes nothing', (t) => {
    const file = path.join(tempDir(t), 'twice.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.resume()
    logger.pause()
    logger.pause()
    logger.resume()
    logger.resume()
    logger.close()
    assert.equal(read(file), '----- Session started -----\n----- Recording paused -----\n----- Recording resumed -----\n----- Session ended -----\n')
})

test('closing while paused writes nothing of what came after the pause', (t) => {
    const file = path.join(tempDir(t), 'closed.log')
    const logger = new OutputLogger({ filePath: file, onExistingFile: 'append', eol: '\n' })
    logger.open()
    logger.pause()
    logger.writeOutput(Buffer.from('late\n'))
    logger.close()
    assert.equal(read(file), '----- Session started -----\n----- Recording paused -----\n----- Session ended -----\n')
    assert.equal(logger.paused, false)
})

test('a logger that is not open cannot be paused', () => {
    const logger = new OutputLogger({ filePath: 'never-opened.log', onExistingFile: 'append', eol: '\n' })
    logger.pause()
    logger.resume()
    assert.equal(logger.paused, false)
    assert.equal(logger.active, false)
})
