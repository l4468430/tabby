import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { isLikelyPasswordPrompt, MacroRecorder } from '../src/quick/macroRecorder'

describe('isLikelyPasswordPrompt', () => {
    it('detects common password and passphrase prompts', () => {
        assert.equal(isLikelyPasswordPrompt('[sudo] password for root: '), true)
        assert.equal(isLikelyPasswordPrompt('Password:'), true)
        assert.equal(isLikelyPasswordPrompt('Enter passphrase for key (/home/u/.ssh/id_rsa): '), true)
        assert.equal(isLikelyPasswordPrompt('root@host:~# '), false)
        assert.equal(isLikelyPasswordPrompt('echo password'), false)
    })
})

describe('MacroRecorder', () => {
    it('records typed multi-line commands with backspace and ignores idle state', () => {
        const recorder = new MacroRecorder()
        assert.equal(recorder.active, false)
        assert.deepEqual(recorder.feed('ls\r'), [])

        recorder.start()
        assert.equal(recorder.active, true)
        assert.deepEqual(recorder.feed('ls -ll\x7fa\r'), ['ls -la'])
        assert.deepEqual(recorder.feed('   \r'), [])
        assert.deepEqual(recorder.feed('pwd\rwhoami\r'), ['pwd', 'whoami'])
        assert.equal(recorder.count, 3)

        const result = recorder.stop()
        assert.equal(recorder.active, false)
        assert.equal(recorder.count, 0)
        assert.deepEqual(result.commands, ['ls -la', 'pwd', 'whoami'])
        assert.equal(result.commandText, 'ls -la\npwd\nwhoami')
        assert.equal(result.lineByLine, true)
        assert.equal(result.lineDelayMs, 200)
    })

    it('discards aborted lines on Ctrl-C and Ctrl-U', () => {
        const recorder = new MacroRecorder()
        recorder.start()
        recorder.feed('rm -rf /\x03ls\r')
        recorder.feed('wrong\x15date\r')
        const result = recorder.stop()
        assert.deepEqual(result.commands, ['ls', 'date'])
    })

    it('preserves text wrapped in bracketed paste sequences', () => {
        const recorder = new MacroRecorder()
        recorder.start()
        recorder.feed('\x1b[200~wifi status\x1b[201~\r')
        const result = recorder.stop()
        assert.deepEqual(result.commands, ['wifi status'])
        assert.equal(result.lineByLine, false)
    })

    it('falls back to screen line when Tab completion or Up-arrow dirties input', () => {
        let screenLine = 'systemctl restart nginx'
        const recorder = new MacroRecorder({
            readScreenLine: () => screenLine,
        })
        recorder.start()
        recorder.feed('sys\t\r')
        screenLine = 'journalctl -u nginx -n 20'
        recorder.feed('\x1b[A\r')
        const result = recorder.stop()
        assert.deepEqual(result.commands, [
            'systemctl restart nginx',
            'journalctl -u nginx -n 20',
        ])
    })

    it('skips password prompts and alternate-screen input', () => {
        let isPassword = false
        let altScreen = false
        const recorder = new MacroRecorder({
            isPasswordPrompt: () => isPassword,
            isAlternateScreen: () => altScreen,
        })
        recorder.start()
        recorder.feed('sudo ls\r')
        isPassword = true
        recorder.feed('super-secret-123\r')
        isPassword = false
        altScreen = true
        recorder.feed(':wq\r')
        altScreen = false
        recorder.feed('uptime\r')
        const result = recorder.stop()
        assert.deepEqual(result.commands, ['sudo ls', 'uptime'])
    })

    it('can discard a recording without returning commands', () => {
        const recorder = new MacroRecorder()
        recorder.start()
        recorder.feed('echo hi\r')
        assert.equal(recorder.count, 1)
        recorder.discard()
        assert.equal(recorder.active, false)
        assert.equal(recorder.count, 0)
    })
})
