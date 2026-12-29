import assert from 'node:assert/strict'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import {
    buildLogFilePath,
    logFileNameContextFromProfile,
    patternVariesByTime,
    resolveLogDirectory,
    rotatedLogFilePath,
    sanitizeFileNamePart,
    suffixedLogFilePath,
} from '../src/logging/logFileName'

const date = new Date(2026, 10, 29, 9, 5, 7)
const context = { name: 'My server', type: 'ssh', host: '10.0.0.1', user: 'root', port: '22', date }

test('replaces characters a file name must not contain', () => {
    assert.equal(sanitizeFileNamePart('a/b:c*d?e'), 'a_b_c_d_e')
    assert.equal(sanitizeFileNamePart('trailing dots... '), 'trailing dots')
    assert.equal(sanitizeFileNamePart('..'), '_')
    assert.equal(sanitizeFileNamePart(''), '_')
})

test('resolves the home directory and relative paths', () => {
    const home = os.homedir()
    assert.equal(resolveLogDirectory('~'), home)
    assert.equal(resolveLogDirectory('~/logs'), path.join(home, 'logs'))
    assert.equal(resolveLogDirectory('logs'), path.join(home, 'logs'))
    // an absolute path is kept, as the platform spells paths
    const absolute = path.join(path.sep, 'var', 'log')
    assert.equal(resolveLogDirectory(absolute), path.normalize(absolute))
})

test('expands variables and appends the extension', () => {
    assert.equal(
        buildLogFilePath('~/logs', '{name}_{date}_{time}', context),
        path.join(os.homedir(), 'logs', 'My server_20261129_090507.log'),
    )
    assert.equal(
        buildLogFilePath('/tmp/x', '{type}-{user}@{host}-{port}.txt', context),
        path.join('/tmp', 'x', 'ssh-root@10.0.0.1-22.txt'),
    )
})

test('accepts Xshell-style tokens and subdirectories', () => {
    assert.equal(
        buildLogFilePath('/tmp/x', '%n/%n_%Y%m%d_%H%M%S', context),
        path.join('/tmp', 'x', 'My server', 'My server_20261129_090507.log'),
    )
})

test('gives the millisecond too, three digits, in a variable and as Xshell writes it', () => {
    const sharp = { ...context, date: new Date(2026, 10, 29, 9, 5, 7, 42) }
    assert.equal(
        buildLogFilePath('/tmp/x', '{date}_{time}{millisecond}', sharp),
        path.join('/tmp', 'x', '20261129_090507042.log'),
    )
    assert.equal(
        buildLogFilePath('/tmp/x', '%Y%m%d_%H%M%S%L', sharp),
        path.join('/tmp', 'x', '20261129_090507042.log'),
    )
    // the name of a second apart were the same without them
    assert.equal(
        buildLogFilePath('/tmp/x', '{name}_{date}_{time}', { ...sharp, date: new Date(2026, 10, 29, 9, 5, 7, 900) }),
        buildLogFilePath('/tmp/x', '{name}_{date}_{time}', sharp),
    )
})

test('sanitizes whatever the variables produce', () => {
    const unsafe = { ...context, name: 'bad/name:*?' }
    assert.equal(buildLogFilePath('/tmp/x', '{name}.log', unsafe), path.join('/tmp', 'x', 'bad_name___.log'))
})

test('derives the context from SSH, serial and local profiles', () => {
    assert.deepEqual(
        logFileNameContextFromProfile({ name: 'lab', type: 'ssh', options: { host: 'h', user: 'u', port: 2222 } }, date),
        { name: 'lab', type: 'ssh', host: 'h', user: 'u', port: '2222', date },
    )
    assert.deepEqual(
        logFileNameContextFromProfile({ name: 'console', type: 'serial', options: { port: '/dev/ttyUSB0', baudrate: 115200 } }, date),
        { name: 'console', type: 'serial', host: 'ttyUSB0', user: '', port: '115200', date },
    )
    const local = logFileNameContextFromProfile({ name: 'bash', type: 'local', options: {} }, date)
    assert.equal(local.type, 'local')
    assert.equal(local.host, os.hostname())
    assert.equal(local.port, '')
})

/** A path under the logs directory, spelled as the platform spells paths */
const logs = (...parts: string[]): string => path.join(path.sep, 'tmp', 'logs', ...parts)

test('adds a suffix before the extension, and names the next file of a rotated log', () => {
    assert.equal(suffixedLogFilePath(logs('server.log'), '1'), logs('server_1.log'))
    assert.equal(suffixedLogFilePath(logs('2026-11-29'), 'x'), logs('2026-11-29_x'))

    const byDay = (now: Date) => rotatedLogFilePath('daily', 1, now, logs('server.log'), () => logs('server.log'))
    assert.equal(byDay(new Date(2026, 10, 30)), logs('server_20261130.log'))
    // a pattern with a date in it moves on to the file of the new day by itself
    const build = (now: Date) => buildLogFilePath(logs(), '{name}_{date}.log', { ...context, date: now })
    const first = build(date)
    assert.equal(rotatedLogFilePath('daily', 1, new Date(2026, 10, 30), first, build), first.replace('20261129', '20261130'))

    const size = (roll: number) => rotatedLogFilePath('size', roll, date, logs('server.log'), () => logs('server.log'))
    assert.equal(size(1), logs('server_1.log'))
    assert.equal(size(12), logs('server_12.log'))
})

test('tells whether a file name pattern changes with the time of day', () => {
    assert.equal(patternVariesByTime('{name}_{date}_{time}.log', '~/logs', context), true)
    assert.equal(patternVariesByTime('{name}_{date}.log', '~/logs', context), false)
    assert.equal(patternVariesByTime('{name}.log', '~/logs', context), false)
    assert.equal(patternVariesByTime('%n-%Y%m%d-%H%M%S.log', '~/logs', context), true)
})
