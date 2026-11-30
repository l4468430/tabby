import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandHistory, CommandRecorder } from '../src/history/commandHistory'
import { MemoryStorage } from '../src/compose/composeHistory'
import { applySettings } from '../src/settings/applySettings'

test('a line is handed out when Enter arrives, wherever the input was split', () => {
    const recorder = new CommandRecorder()
    assert.equal(recorder.feed('ech'), null)
    assert.equal(recorder.feed('o hi'), null)
    assert.equal(recorder.current, 'echo hi')
    assert.equal(recorder.feed('\r'), 'echo hi')
    assert.equal(recorder.current, '')
    assert.equal(recorder.feed('\r'), null, 'an empty line is not a command')
})

test('backspace edits, and tab as well as other control characters are ignored (the shell completes on tab)', () => {
    const recorder = new CommandRecorder()
    assert.equal(recorder.feed('lss\x7f -la\t-v\r'), 'ls -la-v')
    assert.equal(recorder.feed('echo\b\b\bhi\n\r'), 'ehi')
    assert.equal(recorder.feed('echo \x01odd\x02\r'), 'echo odd')
})

test('Ctrl-C and Ctrl-U discard the line, and an escape sequence such as an arrow key does too', () => {
    const recorder = new CommandRecorder()
    recorder.feed('rm -rf ')
    recorder.feed('\x03')
    assert.equal(recorder.feed('\r'), null)
    recorder.feed('cd ')
    recorder.feed('\x15')
    recorder.feed('ls\r')
    assert.equal(recorder.current, '')
    recorder.feed('ech')
    recorder.feed('\x1b[A')
    assert.equal(recorder.feed('\r'), null, 'a recalled command is not seen')
    recorder.feed('a\x1b[1;5Db\r')
    assert.equal(recorder.current, '', 'the whole arrow sequence is skipped')
})

test('the line is known to be more than what was typed from a tab, an arrow key or Ctrl-U until the next Enter or Ctrl-C', () => {
    const recorder = new CommandRecorder()
    assert.equal(recorder.dirty, false)
    recorder.feed('git st\t')
    assert.equal(recorder.dirty, true, 'the shell completes on tab')
    recorder.feed('\x7f')
    assert.equal(recorder.dirty, true, 'backspace changes nothing about that')
    recorder.feed('\r')
    assert.equal(recorder.dirty, false, 'Enter begins a new line')
    recorder.feed('ls\x1b[A')
    assert.equal(recorder.dirty, true)
    recorder.feed('\x03')
    assert.equal(recorder.dirty, false, 'Ctrl-C ends the line as Enter does')
    recorder.feed('ls\x15')
    assert.equal(recorder.dirty, true, 'Ctrl-U clears the line and stays on it')
    recorder.feed('echo\b\b\bhi')
    assert.equal(recorder.dirty, true)
})

test('the history keeps commands newest first, with their time and session, within the limit', () => {
    const storage = new MemoryStorage()
    const history = new CommandHistory(storage, 'h', 3)
    const at = Date.now()
    history.add({ command: 'ls', at, session: 'local' })
    history.add({ command: 'pwd', at: at + 1, session: 'ssh' })
    history.add({ command: 'ls', at: at + 2, session: 'local' })
    assert.deepEqual(history.entries().map(e => e.command), ['ls', 'pwd'], 'the same command in the same session moves up')
    history.add({ command: 'cd /tmp', at: at + 3, session: 'local' })
    history.add({ command: 'uptime', at: at + 4, session: 'local' })
    assert.deepEqual(history.entries().map(e => e.command), ['uptime', 'cd /tmp', 'ls'])
    history.clear()
    assert.deepEqual(history.entries(), [])
    storage.set('h', 'not json')
    assert.deepEqual(history.entries(), [])
})

test('settings are applied onto a config proxy leaf by leaf, arrays as a whole, unknown keys skipped', () => {
    // a stand-in for ConfigProxy: assigning a whole section is a no-op, leaves work, arrays go over as they are
    const real: Record<string, any> = { log: { enabled: true, lineTimestamp: true }, compose: { historySize: 200 }, quickCommands: [{ name: 'a' }] }
    const section = (name: string) => new Proxy({}, {
        set: (_t, key, value) => { real[name][key] = value; return true },
        get: (_t, key) => real[name][key],
        has: (_t, key) => key in real[name],
    })
    const proxy = new Proxy({}, {
        set: (_t, key, value) => { real[key] = value; return true },
        get: (_t, key) => key === '__getValue' ? () => real : (real[key] && typeof real[key] === 'object' && !Array.isArray(real[key]) ? section(key) : real[key]),
        has: (_t, key) => key in real,
    })
    const changed = applySettings(proxy as unknown as Record<string, unknown>, {
        log: { enabled: false, lineTimestamp: true, invented: 1 },
        compose: { historySize: 50 },
        quickCommands: [{ name: 'b' }],
        nothing: { here: true },
        __setValue: 'x',
    })
    assert.equal(changed, 3)
    assert.deepEqual(real, { log: { enabled: false, lineTimestamp: true }, compose: { historySize: 50 }, quickCommands: [{ name: 'b' }] })
})
