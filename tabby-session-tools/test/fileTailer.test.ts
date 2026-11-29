import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { FileTailer } from '../src/logViewer/fileTailer'

function tempFile (t: TestContext): string {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'tabby-session-tools-test-')), 'session.log')
    t.after(() => rmSync(path.dirname(file), { recursive: true, force: true }))
    return file
}

test('hands out what is appended since the last read, and nothing when there is nothing new', (t) => {
    const file = tempFile(t)
    const tailer = new FileTailer(file)
    assert.equal(tailer.read(), null, 'missing file')
    writeFileSync(file, 'one\ntwo\n')
    assert.equal(tailer.read(), 'one\ntwo\n')
    assert.equal(tailer.read(), '')
    appendFileSync(file, 'three\n')
    assert.equal(tailer.read(), 'three\n')
    assert.equal(tailer.position, 14)
})

test('reads a large file in chunks without splitting a character', (t) => {
    const file = tempFile(t)
    writeFileSync(file, '中文ab\n'.repeat(2000))
    const tailer = new FileTailer(file, 1000)
    let text = ''
    let reads = 0
    for (;;) {
        const chunk = tailer.read()
        assert.notEqual(chunk, null)
        reads++
        text += chunk
        if (!tailer.pending) {
            break
        }
    }
    assert.equal(text, '中文ab\n'.repeat(2000))
    assert.equal(reads, 18)
})

test('starts over when the file got shorter, and starts at a line start when only the tail is wanted', (t) => {
    const file = tempFile(t)
    writeFileSync(file, 'a\n'.repeat(10))
    const tailer = new FileTailer(file)
    tailer.reset(9)
    // 9 bytes from the end is the middle of a line: the first whole line after that is where reading starts
    assert.equal(tailer.read(), 'a\na\na\na\n')

    writeFileSync(file, 'new\n')
    const fromStart = new FileTailer(file)
    fromStart.reset(1000)
    assert.equal(fromStart.read(), 'new\n')

    // the file shrinks under a tailer that read further: it starts over and shows the new content
    const follow = new FileTailer(file)
    writeFileSync(file, 'long line one\nlong line two\n')
    assert.equal(follow.read(), 'long line one\nlong line two\n')
    writeFileSync(file, 'short\n')
    assert.equal(follow.read(), 'short\n')
})

test('switches to another file', (t) => {
    const dir = path.dirname(tempFile(t))
    const first = path.join(dir, 'first.log')
    const second = path.join(dir, 'second.log')
    writeFileSync(first, 'in first\n')
    writeFileSync(second, 'in second\n')
    const tailer = new FileTailer(first)
    assert.equal(tailer.read(), 'in first\n')
    tailer.setFile(second)
    assert.equal(tailer.filePath, second)
    assert.equal(tailer.read(), 'in second\n')
})
