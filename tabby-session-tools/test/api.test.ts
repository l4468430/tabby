import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    DEFAULT_PROFILE_SETTINGS,
    getProfileSettings,
    resolveLogSettings,
    setProfileSettings,
} from '../src/api'
import type { SessionToolsConfig } from '../src/api'

const tools: SessionToolsConfig = {
    log: {
        enabled: true,
        autoStartTypes: ['ssh', 'serial'],
        directory: '~/logs',
        fileNamePattern: '{name}.log',
        onExistingFile: 'append',
        lineTimestamp: true,
        logInput: false,
    },
    timestamp: { format: 'YYYY', inTerminal: false },
    compose: { enabled: true, historySize: 10, persistHistory: true, historyScope: 'global' },
    highlight: { enabled: false, rules: [] },
    quickCommands: [],
    autoReconnect: { enabled: false, initialDelay: 2, multiplier: 2, maxDelay: 60, maxAttempts: 0 },
}

test('sessions of the listed types start logging automatically, others do not', () => {
    assert.equal(resolveLogSettings(tools, { type: 'ssh', extensions: null }).autoStart, true)
    assert.equal(resolveLogSettings(tools, { type: 'local', extensions: null }).autoStart, false)
    assert.equal(resolveLogSettings(tools, { type: 'ssh', extensions: {} }).autoStart, true)
})

test('nothing starts automatically while logging is disabled globally', () => {
    assert.equal(resolveLogSettings({ ...tools, log: { ...tools.log, enabled: false } }, { type: 'ssh', extensions: null }).autoStart, false)
})

test('a profile overrides whether it is logged, in both directions', () => {
    const on = { type: 'local', extensions: { 'session-tools': { ...DEFAULT_PROFILE_SETTINGS, log: 'on' } } }
    const off = { type: 'ssh', extensions: { 'session-tools': { ...DEFAULT_PROFILE_SETTINGS, log: 'off' } } }
    assert.equal(resolveLogSettings(tools, on).autoStart, true)
    assert.equal(resolveLogSettings(tools, off).autoStart, false)
})

test('a profile can override the directory and the file name rule', () => {
    const profile = {
        type: 'ssh',
        extensions: { 'session-tools': { log: 'default', logDirectory: ' /srv/logs ', logFileNamePattern: 'x.log' } },
    }
    const settings = resolveLogSettings(tools, profile)
    assert.equal(settings.directory, '/srv/logs')
    assert.equal(settings.fileNamePattern, 'x.log')
    // everything else still comes from the global settings
    assert.equal(settings.onExistingFile, 'append')
    assert.equal(settings.logInput, false)
})

test('per-profile settings are stored, read back and removed again', () => {
    const profile: { extensions: Record<string, any> | null } = { extensions: null }
    assert.equal(getProfileSettings(profile), null)

    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS, log: 'off' })
    assert.deepEqual(profile.extensions, { 'session-tools': { log: 'off', logDirectory: '', logFileNamePattern: '' } })
    assert.equal(getProfileSettings(profile)?.log, 'off')

    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS, log: 'on' })
    assert.equal(getProfileSettings(profile)?.log, 'on')

    // back to defaults: nothing is kept for this profile
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS })
    assert.equal(profile.extensions, null)
})

test('settings of other plugins sharing the extensions field are left alone', () => {
    const profile: { extensions: Record<string, any> | null } = { extensions: { other: { x: 1 } } }
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS, log: 'on' })
    assert.deepEqual(profile.extensions, { other: { x: 1 }, 'session-tools': { log: 'on', logDirectory: '', logFileNamePattern: '' } })
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS })
    assert.deepEqual(profile.extensions, { other: { x: 1 } })
})
