import assert from 'node:assert/strict'
import * as path from 'node:path'
import { test } from 'node:test'

import { isLogFile, pruneLogs, RetentionFs } from '../src/logging/logRetention'

const DAY = 86_400_000
const NOW = new Date('2026-12-07T12:00:00Z')

/** A file system in memory: files, directories and links under one root, each file with its age in days */
function fakeFs (root: string) {
    interface Entry { kind: 'file' | 'dir' | 'link', age: number, willNotGo?: boolean }
    const entries = new Map<string, Entry>()
    const key = (file: string) => path.normalize(file)
    const at = (name: string) => path.join(root, name)
    const add = (name: string, age = 0, kind: Entry['kind'] = 'file', willNotGo = false): void => {
        entries.set(key(at(name)), { kind, age, willNotGo })
    }
    const fs: RetentionFs = {
        readdir: async directory => {
            const base = key(directory)
            // the root is there from the start, with nothing in it
            if (base !== key(root) && !entries.has(base)) {
                throw new Error(`ENOENT: no such directory, scandir '${directory}'`)
            }
            return [...entries.keys()].filter(file => path.dirname(file) === base).map(file => path.basename(file))
        },
        stat: async file => {
            const entry = entries.get(key(file))
            if (!entry) {
                throw new Error(`ENOENT: no such file or directory, lstat '${file}'`)
            }
            return { isFile: entry.kind === 'file', isSymbolicLink: entry.kind === 'link', mtimeMs: NOW.getTime() - entry.age * DAY }
        },
        unlink: async file => {
            const entry = entries.get(key(file))
            if (!entry || entry.willNotGo) {
                throw new Error(`EPERM: operation not permitted, unlink '${file}'`)
            }
            entries.delete(key(file))
        },
    }
    const names = () => [...entries.entries()].filter(([, entry]) => entry.kind === 'file').map(([file]) => path.relative(root, file).split(path.sep).join('/'))
    return { fs, add, names }
}

const ROOT = path.resolve('/logs')
const HOUR = 1 / 24

test('nothing is removed while the setting keeps logs for good: 0 days, or less, or not a number', async () => {
    const tree = fakeFs(ROOT)
    tree.add('old.log', 400)
    for (const days of [0, -3, Number.NaN]) {
        const result = await pruneLogs({ directory: ROOT, days, now: NOW, fs: tree.fs })
        assert.deepEqual(result, { removed: [], kept: 0, errors: [] })
    }
    assert.deepEqual(tree.names(), ['old.log'])
})

test('the logs last written before the set number of days are removed, in the directory and under it; those written since stay', async () => {
    const tree = fakeFs(ROOT)
    tree.add('fresh.log', 0)
    tree.add('yesterday.log', 1)
    tree.add('edge.log', 30)
    tree.add('justOver.log', 30 + HOUR)
    tree.add('ancient.log', 400)
    tree.add('a.log', 2)
    tree.add('sub', 0, 'dir')
    tree.add('sub/dir', 0, 'dir')
    tree.add('sub/dir/old.log', 60)
    tree.add('sub/dir/new.log', 3)
    tree.add('sub/dir/deeper', 0, 'dir')
    tree.add('sub/dir/deeper/old.LOG', 31)
    const result = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs: tree.fs })
    assert.deepEqual(result.removed.map(file => path.relative(ROOT, file)), ['justOver.log', 'ancient.log', path.join('sub', 'dir', 'old.log'), path.join('sub', 'dir', 'deeper', 'old.LOG')])
    // fresh, yesterday, edge, a, new: five looked at and kept
    assert.equal(result.kept, 5)
    assert.deepEqual(result.errors, [])
    assert.deepEqual(tree.names().sort(), ['a.log', 'edge.log', 'fresh.log', 'sub/dir/new.log', 'yesterday.log'].sort())
})

test('files not named like logs stay however old they are', async () => {
    const tree = fakeFs(ROOT)
    tree.add('notes.txt', 400)
    tree.add('data.csv', 400)
    tree.add('log', 400)
    tree.add('logs', 400)
    tree.add('my.log.bak', 400)
    tree.add('x.log1', 400)
    tree.add('real.log', 400)
    const result = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs: tree.fs })
    assert.deepEqual(result.removed.map(file => path.basename(file)), ['real.log'])
    assert.deepEqual(tree.names().sort(), ['data.csv', 'log', 'logs', 'my.log.bak', 'notes.txt', 'x.log1'].sort())
})

test('links are not followed, and what they lead to is not looked at', async () => {
    const tree = fakeFs(ROOT)
    tree.add('old.log', 400)
    tree.add('elsewhere', 0, 'link')
    tree.add('elsewhere/old.log', 400)
    tree.add('sub', 0, 'dir')
    tree.add('sub/toOld.log', 400, 'link')
    tree.add('toOld.log', 400, 'link')
    const result = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs: tree.fs })
    assert.deepEqual(result.removed.map(file => path.basename(file)), ['old.log'])
    assert.equal(result.kept, 0)
})

test('the files loggers are writing stay, however old they look', async () => {
    const tree = fakeFs(ROOT)
    tree.add('old.log', 400)
    tree.add('writing.log', 400)
    tree.add('sub', 0, 'dir')
    tree.add('sub/writing.log', 400)
    tree.add('other.log', 400)
    // named as the logger names them: in another way of writing the path, and on Windows in another case
    const open = [path.join(ROOT, '.', 'writing.log'), path.join(ROOT, 'sub', 'WRITING.log')]
    const result = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs: tree.fs, open })
    const kept = result.kept
    if (process.platform === 'win32') {
        assert.deepEqual(kept, 2)
        assert.deepEqual(result.removed.map(file => path.basename(file)), ['old.log', 'other.log'])
    } else {
        // elsewhere a name in another case is another file, which no logger holds
        assert.deepEqual(kept, 1)
        assert.deepEqual(result.removed.map(file => path.basename(file)), ['old.log', 'other.log', 'writing.log'])
    }
    assert.deepEqual(result.errors, [])
})

test('a file that will not go is told of, and the others are removed all the same', async () => {
    const tree = fakeFs(ROOT)
    tree.add('held.log', 400, 'file', true)
    tree.add('gone.log', 400)
    const result = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs: tree.fs })
    assert.deepEqual(result.removed.map(file => path.basename(file)), ['gone.log'])
    assert.equal(result.errors.length, 1)
    assert.equal(path.basename(result.errors[0].file), 'held.log')
    assert.match(result.errors[0].error, /^EPERM: operation not permitted, unlink '.*held\.log'$/)
    assert.deepEqual(tree.names(), ['held.log'])
})

test('a directory that cannot be read is told of, and what can be read still is', async () => {
    const tree = fakeFs(ROOT)
    tree.add('gone.log', 400)
    const result = await pruneLogs({ directory: path.join(ROOT, 'no-such-dir'), days: 30, now: NOW, fs: tree.fs })
    assert.deepEqual(result, { removed: [], kept: 0, errors: [{ file: path.join(ROOT, 'no-such-dir'), error: `ENOENT: no such directory, scandir '${path.join(ROOT, 'no-such-dir')}'` }] })
    // of several lines in what is the matter, the first is told
    tree.add('sub', 0, 'dir')
    const stat = tree.fs.stat
    const fs: RetentionFs = {
        ...tree.fs,
        stat: async file => {
            if (path.basename(file) === 'sub') {
                throw new Error('first line\nsecond line')
            }
            return stat(file)
        },
    }
    const second = await pruneLogs({ directory: ROOT, days: 30, now: NOW, fs })
    assert.deepEqual(second.removed.map(file => path.basename(file)), ['gone.log'])
    assert.deepEqual(second.errors, [{ file: path.join(ROOT, 'sub'), error: 'first line' }])
})

test('a file is a log by its name ending in .log, whatever the case', () => {
    assert.equal(isLogFile('session.log'), true)
    assert.equal(isLogFile('session.LOG'), true)
    assert.equal(isLogFile('session.log.1'), false)
    assert.equal(isLogFile('log'), false)
    assert.equal(isLogFile('.log'), true)
})
