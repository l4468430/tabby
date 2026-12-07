import type { ConfigService, Profile } from 'tabby-core'

/** Key under which this plugin stores its per-profile settings in `profile.extensions` */
export const SESSION_TOOLS_EXTENSION_ID = 'session-tools'

/** How a session's log is split into several files */
export type LogRotation = 'none' | 'session' | 'daily' | 'size'

export interface SessionLogConfig {
    /** Global switch; when off, no session is logged */
    enabled: boolean
    /** Profile types whose sessions start logging automatically */
    autoStartTypes: string[]
    /** Log directory; `~` is expanded */
    directory: string
    /** Log file name; may contain variables and subdirectories */
    fileNamePattern: string
    /** What to do when the log file already exists */
    onExistingFile: 'append' | 'overwrite'
    /** Prepend a timestamp (see `timestamp.format`) to every line */
    lineTimestamp: boolean
    /** Also record what is typed into the terminal. Warning: this includes passwords */
    logInput: boolean
    /** How the log is split into several files */
    rotation: LogRotation
    /** Size at which a file is closed and the next one started, in megabytes (rotation `size`) */
    maxSizeMB: number
    /**
     * Days a log file is kept since it was last written; 0 keeps them all. Those older are removed
     * when the app starts, and when asked for from the settings.
     */
    retentionDays: number
}

export interface TimestampConfig {
    /** Token-based format, e.g. `YYYY-MM-DD HH:mm:ss` */
    format: string
    /** Prepend a timestamp to every line shown in the terminal */
    inTerminal: boolean
}

export type ComposeSendScope = 'pane' | 'broadcast' | 'all'

export interface ComposeBarConfig {
    /** Show the compose bar under every terminal pane */
    enabled: boolean
    /** Where the compose bar sends to: this pane, the broadcast sessions, or every tab */
    sendScope: ComposeSendScope
    /** Send a multi-line text one line at a time instead of as a whole */
    lineByLine: boolean
    /** Milliseconds to wait between lines when sending line by line */
    lineDelayMs: number
    /** How many entries to keep */
    historySize: number
    /** Keep the history across restarts */
    persistHistory: boolean
    /** Share one history between all sessions, or keep one per profile */
    historyScope: 'global' | 'profile'
}

export interface HighlightRule {
    enabled: boolean
    pattern: string
    isRegex: boolean
    caseSensitive: boolean
    /** Match only whole words, not words that contain the keyword */
    wholeWord?: boolean
    /** Groups rules in the settings; rules without one sit at the top */
    group?: string
    /** CSS color, e.g. `#ff5252` or `red`; null keeps the original color */
    foreground: string | null
    background: string | null
    bold: boolean
}

export interface HighlightConfig {
    enabled: boolean
    rules: HighlightRule[]
}

export interface QuickCommand {
    name: string
    command: string
    /** Send a carriage return after the command */
    addNewLine: boolean
    /** Groups commands in the menus; commands without one sit at the top */
    group?: string
    /** Send a multi-line command one non-empty line at a time instead of as a whole */
    lineByLine?: boolean
    /** Milliseconds to wait between lines when sending line by line */
    lineDelayMs?: number
    /**
     * The pauses between the lines as they were recorded, one after each line but the last, in
     * milliseconds. Sent line by line, the command waits these rather than `lineDelayMs`.
     */
    linePauses?: number[]
    /** Where the command goes: the current pane, the broadcast sessions, or every tab */
    scope?: ComposeSendScope
}

export interface CommandHistoryConfig {
    /** Remember the commands typed into terminals */
    enabled: boolean
    /** How many commands to keep */
    limit: number
    /** Keep the history across restarts */
    persist: boolean
}

export interface SuggestConfig {
    /** Show the rest of an earlier command in gray after the cursor, as the line is typed */
    enabled: boolean
    /** Suggestions come once this many characters are typed */
    minLength: number
}

export interface AutoReconnectConfig {
    enabled: boolean
    /** Seconds to wait before the first retry */
    initialDelay: number
    /** Delay multiplier for each further retry */
    multiplier: number
    /** Upper limit for the delay, in seconds */
    maxDelay: number
    /** Give up after this many consecutive failures; 0 means never give up */
    maxAttempts: number
}

export interface QuickCommandBarConfig {
    /** Show a row of quick command buttons under terminal panes */
    enabled: boolean
}

export type TriggerAction = 'send' | 'notify'

export interface TriggerRule {
    /**
     * Whether the rule is on. A rule that says nothing about it is on: one written by hand in the
     * settings file may leave it out.
     */
    enabled?: boolean
    name: string
    pattern: string
    isRegex: boolean
    caseSensitive: boolean
    action: TriggerAction
    /** Text sent to the session (supports \r, \n, \t, \\) when action is 'send', or notification text when 'notify' */
    response: string
    /** Append a carriage return after sending response */
    addNewLine: boolean
    /** Minimum milliseconds between consecutive fires of this rule */
    cooldownMs: number
    /** Fire at most once per connection */
    once: boolean
}

export interface TriggersConfig {
    enabled: boolean
    rules: TriggerRule[]
}

export type AiAccessLevel = 'off' | 'read' | 'write'
export type AiApprovalMode = 'dangerous' | 'always' | 'never'

export interface AiBridgeConfig {
    /** Run the local MCP HTTP server bound to 127.0.0.1 */
    enabled: boolean
    /** Local TCP port on 127.0.0.1 (0 picks an ephemeral port) */
    port: number
    /** Require Authorization: Bearer token on MCP requests (recommended) */
    requireAuth: boolean
    /** Bearer token required on every MCP request when requireAuth is true */
    token: string
    /** Default AI access level for terminal tabs that have not been overridden individually */
    defaultAccess: AiAccessLevel
    /** Approval policy for run_command / send_input on write-authorized tabs */
    approvalMode: AiApprovalMode
    /** Maximum characters returned per MCP tool call before truncating */
    maxOutputChars: number
}

export interface SessionToolsConfig {
    log: SessionLogConfig
    timestamp: TimestampConfig
    compose: ComposeBarConfig
    highlight: HighlightConfig
    quickCommands: QuickCommand[]
    quickCommandBar: QuickCommandBarConfig
    triggers: TriggersConfig
    aiBridge: AiBridgeConfig
    autoReconnect: AutoReconnectConfig
    commandHistory: CommandHistoryConfig
    suggest: SuggestConfig
}

/** A per-profile switch: `default` means "use the global setting" */
export type TriState = 'default' | 'on' | 'off'

/**
 * Per-profile overrides, stored in `profile.extensions[SESSION_TOOLS_EXTENSION_ID]`.
 * Every field defaults to "use the global setting".
 */
export interface SessionToolsProfileSettings {
    log: TriState
    /** Overrides the global log directory when not empty */
    logDirectory: string
    /** Overrides the global log file name pattern when not empty */
    logFileNamePattern: string
    logOnExistingFile: 'default' | 'append' | 'overwrite'
    logLineTimestamp: TriState
    logInput: TriState
    logRotation: 'default' | LogRotation
    /** The character encoding of the session's text, as iconv-lite names it; blank means UTF-8 */
    encoding: string
    /** Quick commands of this profile, offered next to the global ones */
    quickCommands: QuickCommand[]
    /** Notes shown under the tab's title */
    notes: string
    composeBar: TriState
    quickCommandBar: TriState
    triggers: TriState
    highlight: TriState
    terminalTimestamp: TriState
    autoReconnect: TriState
    suggest: TriState
}

export const DEFAULT_PROFILE_SETTINGS: SessionToolsProfileSettings = {
    log: 'default',
    logDirectory: '',
    logFileNamePattern: '',
    logOnExistingFile: 'default',
    logLineTimestamp: 'default',
    logInput: 'default',
    logRotation: 'default',
    encoding: '',
    quickCommands: [],
    notes: '',
    composeBar: 'default',
    quickCommandBar: 'default',
    triggers: 'default',
    highlight: 'default',
    terminalTimestamp: 'default',
    autoReconnect: 'default',
    suggest: 'default',
}

/** Whether per-profile settings carry nothing but defaults, so they need not be stored */
export function isDefaultProfileSettings (settings: SessionToolsProfileSettings): boolean {
    const values = settings as unknown as Record<string, unknown>
    return Object.entries(DEFAULT_PROFILE_SETTINGS).every(([key, value]) => {
        const actual = values[key]
        if (typeof value === 'string' && !value) {
            return !String(actual ?? '').trim()
        }
        if (Array.isArray(value)) {
            // a stored object may lack the key altogether
            return !Array.isArray(actual) || actual.length === 0
        }
        return actual === value
    })
}

/** The little bit of a Tabby ConfigProxy that writing a setting needs (duck-typed, so tests need no Angular) */
interface SettingsProxy {
    __setValue: (key: string, value: any) => void
    [key: string]: any
}

const isProxy = (value: any): value is SettingsProxy => !!value && typeof value.__setValue === 'function'

/**
 * Stores or removes a profile's settings of this plugin.
 *
 * A profile is a ConfigProxy. Usually `extensions` is a plain value that can be replaced.
 * When provider or group defaults define extensions too, it is a proxy itself, and the
 * settings have to be written through it instead; an all-default object is meaningful then,
 * as it says "do not use the group default".
 */
export function setProfileSettings (profile: Pick<Profile, 'extensions'>, settings: SessionToolsProfileSettings|null): void {
    const keep = !!settings && !isDefaultProfileSettings(settings)
    const next = (settings ?? DEFAULT_PROFILE_SETTINGS) as unknown as Record<string, unknown>
    const bag: any = profile.extensions

    if (!isProxy(bag)) {
        // a plain value: replace it as a whole, keeping other plugins' entries
        const others = Object.fromEntries(
            Object.entries(bag ?? {}).filter(([key]) => key !== SESSION_TOOLS_EXTENSION_ID),
        )
        if (keep) {
            others[SESSION_TOOLS_EXTENSION_ID] = { ...settings }
        }
        profile.extensions = Object.keys(others).length ? others : null
        return
    }

    const slot = bag[SESSION_TOOLS_EXTENSION_ID]
    if (!isProxy(slot)) {
        bag.__setValue(SESSION_TOOLS_EXTENSION_ID, keep ? { ...settings } : undefined)
        return
    }
    for (const key of Object.keys(DEFAULT_PROFILE_SETTINGS)) {
        slot.__setValue(key, next[key])
    }
}

/** Returns this plugin's config section, typed */
export function getSessionToolsConfig (config: ConfigService): SessionToolsConfig {
    return config.store.sessionTools
}

/** Returns this plugin's settings for a profile, or null when the profile has none */
export function getProfileSettings (profile: Pick<Profile, 'extensions'>): SessionToolsProfileSettings|null {
    return profile.extensions?.[SESSION_TOOLS_EXTENSION_ID] ?? null
}

/** The quick commands offered for a profile: the global ones, then the profile's own */
export function quickCommandsFor (tools: SessionToolsConfig, profile: Pick<Profile, 'type' | 'extensions'>): QuickCommand[] {
    const own = getProfileSettings(profile)?.quickCommands ?? []
    return [...tools.quickCommands, ...own].filter(command => command.name.trim() && command.command)
}

/** A per-profile switch applied on top of the global setting */
export function applyTriState (value: unknown, global: boolean): boolean {
    return value === 'on' ? true : (value === 'off' ? false : global)
}

/** Global settings and per-profile overrides merged into what actually applies to a session */
export interface EffectiveLogSettings {
    /** Whether logging starts as soon as the session opens */
    autoStart: boolean
    directory: string
    fileNamePattern: string
    onExistingFile: 'append' | 'overwrite'
    lineTimestamp: boolean
    logInput: boolean
    rotation: LogRotation
    /** Size at which the log is rotated, in bytes (0 when not rotating by size) */
    maxBytes: number
}

/** The character encoding a session's text is in, as iconv-lite names it */
export const DEFAULT_ENCODING = 'utf-8'

export interface EffectiveSettings {
    log: EffectiveLogSettings
    /** Character encoding of the session's text, e.g. `gb18030`; `utf-8` means no conversion */
    encoding: string
    /** The quick commands offered: the global ones, then the profile's own */
    quickCommands: QuickCommand[]
    /** Notes shown under the tab's title */
    notes: string
    composeBar: boolean
    quickCommandBar: boolean
    triggers: boolean
    highlight: boolean
    terminalTimestamp: boolean
    autoReconnect: boolean
    suggest: boolean
}

export function resolveSettings (tools: SessionToolsConfig, profile: Pick<Profile, 'type' | 'extensions'>): EffectiveSettings {
    const overrides = getProfileSettings(profile)
    const autoStartByType = tools.log.autoStartTypes.includes(profile.type)
    /** A per-profile value, unless it is blank */
    const orGlobal = (value: string|undefined, global: string): string => value?.trim() ? value.trim() : global
    const fileMode = overrides?.logOnExistingFile
    const encoding = (overrides?.encoding ?? '').trim()
    return {
        log: {
            autoStart: tools.log.enabled && (overrides?.log === 'on' || (overrides?.log ?? 'default') === 'default' && autoStartByType),
            directory: orGlobal(overrides?.logDirectory, tools.log.directory),
            fileNamePattern: orGlobal(overrides?.logFileNamePattern, tools.log.fileNamePattern),
            onExistingFile: fileMode === 'append' || fileMode === 'overwrite' ? fileMode : tools.log.onExistingFile,
            lineTimestamp: applyTriState(overrides?.logLineTimestamp, tools.log.lineTimestamp),
            logInput: applyTriState(overrides?.logInput, tools.log.logInput),
            rotation: overrides?.logRotation && overrides.logRotation !== 'default' ? overrides.logRotation : tools.log.rotation,
            maxBytes: tools.log.rotation === 'size' || overrides?.logRotation === 'size' ? Math.max(1, tools.log.maxSizeMB) * 1024 * 1024 : 0,
        },
        encoding: encoding ? encoding : DEFAULT_ENCODING,
        quickCommands: quickCommandsFor(tools, profile),
        notes: overrides?.notes ?? '',
        composeBar: applyTriState(overrides?.composeBar, tools.compose.enabled),
        quickCommandBar: applyTriState(overrides?.quickCommandBar, tools.quickCommandBar.enabled),
        triggers: applyTriState(overrides?.triggers, tools.triggers.enabled),
        highlight: applyTriState(overrides?.highlight, tools.highlight.enabled),
        terminalTimestamp: applyTriState(overrides?.terminalTimestamp, tools.timestamp.inTerminal),
        autoReconnect: applyTriState(overrides?.autoReconnect, tools.autoReconnect.enabled),
        suggest: applyTriState(overrides?.suggest, tools.suggest.enabled),
    }
}

export function resolveLogSettings (tools: SessionToolsConfig, profile: Pick<Profile, 'type' | 'extensions'>): EffectiveLogSettings {
    return resolveSettings(tools, profile).log
}
