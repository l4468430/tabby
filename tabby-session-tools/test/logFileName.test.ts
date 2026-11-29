import assert from 'node:assert/strict'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import {
    buildLogFilePath,
    logFileNameContextFromProfile,
    resolveLogDirectory,
    sanitizeFileNamePart,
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
    assert.equal(resolveLogDirectory('/var/log'), '/var/log')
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
