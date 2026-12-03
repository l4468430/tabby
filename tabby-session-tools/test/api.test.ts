import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SessionToolsConfig, SessionToolsProfileSettings } from '../src/api'
import type { QuickCommand } from '../src/api'
import {
    applyTriState,
    DEFAULT_PROFILE_SETTINGS,
    getProfileSettings,
    isDefaultProfileSettings,
    quickCommandsFor,
    resolveLogSettings,
    resolveSettings,
    SESSION_TOOLS_EXTENSION_ID,
    setProfileSettings,
} from '../src/api'

const tools: SessionToolsConfig = {
    log: {
        enabled: true,
        autoStartTypes: ['ssh', 'serial'],
        directory: '~/logs',
        fileNamePattern: '{name}.log',
        onExistingFile: 'append',
        lineTimestamp: true,
        logInput: false,
        rotation: 'daily',
        maxSizeMB: 10,
    },
    timestamp: { format: 'YYYY', inTerminal: false },
    compose: { enabled: true, sendScope: 'pane', lineByLine: false, lineDelayMs: 200, historySize: 10, persistHistory: true, historyScope: 'global' },
    highlight: { enabled: false, rules: [] },
    quickCommands: [],
    quickCommandBar: { enabled: false },
    triggers: { enabled: false, rules: [] },
    aiBridge: { enabled: false, port: 18423, requireAuth: true, token: '', defaultAccess: 'off', approvalMode: 'dangerous', maxOutputChars: 16384 },
    autoReconnect: { enabled: false, initialDelay: 2, multiplier: 2, maxDelay: 60, maxAttempts: 0 },
    commandHistory: { enabled: true, limit: 1000, persist: true },
    suggest: { enabled: true, minLength: 1 },
}

const overrides = (settings: Partial<SessionToolsProfileSettings>) => ({
    type: 'ssh',
    extensions: { [SESSION_TOOLS_EXTENSION_ID]: { ...DEFAULT_PROFILE_SETTINGS, ...settings } },
})

test('sessions of the listed types start logging automatically, others do not', () => {
    assert.equal(resolveLogSettings(tools, { type: 'ssh', extensions: null }).autoStart, true)
    assert.equal(resolveLogSettings(tools, { type: 'local', extensions: null }).autoStart, false)
    assert.equal(resolveLogSettings(tools, { type: 'ssh', extensions: {} }).autoStart, true)
})

test('nothing starts automatically while logging is disabled globally', () => {
    assert.equal(resolveLogSettings({ ...tools, log: { ...tools.log, enabled: false } }, { type: 'ssh', extensions: null }).autoStart, false)
})

test('a profile overrides whether it is logged, in both directions', () => {
    const local: SessionToolsProfileSettings = { ...DEFAULT_PROFILE_SETTINGS, log: 'on' }
    assert.equal(resolveSettings(tools, { type: 'local', extensions: { [SESSION_TOOLS_EXTENSION_ID]: local } }).log.autoStart, true)
    assert.equal(resolveSettings(tools, overrides({ log: 'off' })).log.autoStart, false)
})

test('a profile can override the directory and the file name rule', () => {
    const profile = overrides({ logDirectory: ' /srv/logs ', logFileNamePattern: 'x.log' })
    const settings = resolveSettings(tools, profile).log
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
    assert.deepEqual(profile.extensions, { [SESSION_TOOLS_EXTENSION_ID]: { ...DEFAULT_PROFILE_SETTINGS, log: 'off' } })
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
    assert.deepEqual(Object.keys(profile.extensions!), ['other', SESSION_TOOLS_EXTENSION_ID])
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS })
    assert.deepEqual(profile.extensions, { other: { x: 1 } })
})

test('every switch follows the global setting unless the profile says otherwise', () => {
    assert.deepEqual(resolveSettings(tools, { type: 'ssh', extensions: null }), {
        log: resolveLogSettings(tools, { type: 'ssh', extensions: null }),
        encoding: 'utf-8',
        quickCommands: [],
        notes: '',
        composeBar: true,
        quickCommandBar: false,
        triggers: false,
        highlight: false,
        terminalTimestamp: false,
        autoReconnect: false,
        suggest: true,
    })
    const profile = overrides({
        composeBar: 'off',
        highlight: 'on',
        terminalTimestamp: 'on',
        autoReconnect: 'on',
        suggest: 'off',
        logLineTimestamp: 'off',
        logInput: 'on',
        logOnExistingFile: 'overwrite',
        encoding: 'gb18030',
    })
    const settings = resolveSettings(tools, profile)
    assert.equal(settings.encoding, 'gb18030')
    assert.equal(settings.composeBar, false)
    assert.equal(settings.highlight, true)
    assert.equal(settings.terminalTimestamp, true)
    assert.equal(settings.autoReconnect, true)
    assert.equal(settings.suggest, false)
    assert.equal(settings.log.lineTimestamp, false)
    assert.equal(settings.log.logInput, true)
    assert.equal(settings.log.onExistingFile, 'overwrite')
})

test('"on" on a profile wins over a global "off", and "off" over a global "on"', () => {
    const inverted: SessionToolsConfig = {
        ...tools,
        compose: { ...tools.compose, enabled: false },
        highlight: { enabled: true, rules: [] },
    }
    assert.equal(resolveSettings(inverted, overrides({ composeBar: 'on' })).composeBar, true)
    assert.equal(resolveSettings(inverted, overrides({ highlight: 'off' })).highlight, false)
    assert.equal(resolveSettings({ ...tools, suggest: { enabled: false, minLength: 1 } }, overrides({ suggest: 'on' })).suggest, true)
    assert.equal(applyTriState(undefined, true), true)
    assert.equal(applyTriState('default', false), false)
})

test('a partial settings object, as a profile with only some values stored has it, counts as defaults', () => {
    assert.equal(isDefaultProfileSettings({ ...DEFAULT_PROFILE_SETTINGS }), true)
    assert.equal(isDefaultProfileSettings({ ...DEFAULT_PROFILE_SETTINGS, logDirectory: '  ' }), true)
    assert.equal(isDefaultProfileSettings({ ...DEFAULT_PROFILE_SETTINGS, highlight: 'on' }), false)
    assert.equal(resolveSettings(tools, { type: 'ssh', extensions: { [SESSION_TOOLS_EXTENSION_ID]: { composeBar: 'off' } } }).composeBar, false)
    assert.equal(resolveSettings(tools, { type: 'ssh', extensions: { [SESSION_TOOLS_EXTENSION_ID]: { composeBar: 'off' } } }).highlight, false)
})

/** Stands in for the ConfigProxy a profile is when provider or group defaults define extensions */
function fakeProxy (real: Record<string, any>) {
    const proxy: Record<string, any> = {
        __setValue: (key: string, value: any) => {
            if (value === undefined) {
                delete real[key]
            } else {
                real[key] = value
            }
        },
    }
    for (const key of Object.keys(real)) {
        Object.defineProperty(proxy, key, { enumerable: true, get: () => real[key] })
    }
    return proxy
}

test('when extensions is a proxy (other plugins have defaults), settings are written through it instead of replacing it', () => {
    const real: Record<string, any> = { other: { x: 1 } }
    const profile: { extensions: any } = { extensions: fakeProxy(real) }

    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS, highlight: 'on' })
    assert.deepEqual(real, { other: { x: 1 }, [SESSION_TOOLS_EXTENSION_ID]: { ...DEFAULT_PROFILE_SETTINGS, highlight: 'on' } })

    // no defaults exist for this plugin here, so all-default is the same as "nothing set"
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS })
    assert.deepEqual(real, { other: { x: 1 } })
})

test('when the defaults already contain settings of this plugin, each field is written on its own', () => {
    const slotReal: Record<string, any> = {}
    const real: Record<string, any> = { [SESSION_TOOLS_EXTENSION_ID]: fakeProxy(slotReal) }
    const profile: { extensions: any } = { extensions: fakeProxy(real) }

    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS, composeBar: 'off', autoReconnect: 'on' })
    assert.deepEqual(slotReal, { ...DEFAULT_PROFILE_SETTINGS, composeBar: 'off', autoReconnect: 'on' })

    // an all-default object is kept in this case: it says "do not use the group default"
    setProfileSettings(profile, { ...DEFAULT_PROFILE_SETTINGS })
    assert.deepEqual(slotReal, DEFAULT_PROFILE_SETTINGS)
    assert.deepEqual(Object.keys(real), [SESSION_TOOLS_EXTENSION_ID])
})

test('log rotation comes from the global setting unless the profile says otherwise', () => {
    const global = resolveLogSettings(tools, { type: 'ssh', extensions: null })
    assert.equal(global.rotation, 'daily')
    assert.equal(global.maxBytes, 0)
    assert.equal(resolveLogSettings(tools, overrides({ logRotation: 'size' })).rotation, 'size')
    assert.equal(resolveLogSettings(tools, overrides({ logRotation: 'size' })).maxBytes, 10 * 1024 * 1024)
    assert.equal(resolveLogSettings(tools, overrides({ logRotation: 'none' })).rotation, 'none')
    assert.equal(resolveLogSettings(tools, overrides({ logRotation: 'default' })).rotation, 'daily')
    const bySize = { ...tools, log: { ...tools.log, rotation: 'size' as const } }
    assert.equal(resolveLogSettings(bySize, { type: 'ssh', extensions: null }).maxBytes, 10 * 1024 * 1024)
})

test('a profile keeps its own quick commands next to the global ones, and an empty list counts as default', () => {
    const global: QuickCommand = { name: 'ls', command: 'ls -la', addNewLine: true }
    const own: QuickCommand = { name: 'logs', command: 'cd /var/log', addNewLine: true, group: 'Server' }
    const toolsWith = { ...tools, quickCommands: [global] }
    assert.deepEqual(quickCommandsFor(toolsWith, { type: 'ssh', extensions: null }), [global])
    const profile = overrides({ quickCommands: [own, { name: 'unfinished', command: '', addNewLine: true }] })
    assert.deepEqual(quickCommandsFor(toolsWith, profile), [global, own])
    assert.equal(isDefaultProfileSettings({ ...DEFAULT_PROFILE_SETTINGS, quickCommands: [] }), true)
    assert.equal(isDefaultProfileSettings({ ...DEFAULT_PROFILE_SETTINGS, quickCommands: [own] }), false)
    const partial = { ...DEFAULT_PROFILE_SETTINGS } as Record<string, unknown>
    Reflect.deleteProperty(partial, 'quickCommands')
    assert.equal(isDefaultProfileSettings(partial as SessionToolsProfileSettings), true)
    assert.equal(resolveSettings(toolsWith, profile).quickCommands.length, 2)
})
