import type { ConfigService, Profile } from 'tabby-core'

/** Key under which this plugin stores its per-profile settings in `profile.extensions` */
export const SESSION_TOOLS_EXTENSION_ID = 'session-tools'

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
}

export interface TimestampConfig {
    /** Token-based format, e.g. `YYYY-MM-DD HH:mm:ss` */
    format: string
    /** Prepend a timestamp to every line shown in the terminal */
    inTerminal: boolean
}

export interface ComposeBarConfig {
    /** Show the compose bar under every terminal pane */
    enabled: boolean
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

export interface SessionToolsConfig {
    log: SessionLogConfig
    timestamp: TimestampConfig
    compose: ComposeBarConfig
    highlight: HighlightConfig
    quickCommands: QuickCommand[]
    autoReconnect: AutoReconnectConfig
}

/** Per-profile overrides, stored in `profile.extensions[SESSION_TOOLS_EXTENSION_ID]` */
export interface SessionToolsProfileSettings {
    /** Whether logging starts automatically for this profile */
    log: 'default' | 'on' | 'off'
    /** Overrides the global log directory when not empty */
    logDirectory: string
    /** Overrides the global log file name pattern when not empty */
    logFileNamePattern: string
}

export const DEFAULT_PROFILE_SETTINGS: SessionToolsProfileSettings = {
    log: 'default',
    logDirectory: '',
    logFileNamePattern: '',
}

/** Whether per-profile settings carry nothing but defaults, so they need not be stored */
export function isDefaultProfileSettings (settings: SessionToolsProfileSettings): boolean {
    return settings.log === 'default' && !settings.logDirectory.trim() && !settings.logFileNamePattern.trim()
}

/** Stores or removes a profile's settings of this plugin */
export function setProfileSettings (profile: Pick<Profile, 'extensions'>, settings: SessionToolsProfileSettings|null): void {
    const others = Object.fromEntries(
        Object.entries(profile.extensions ?? {}).filter(([key]) => key !== SESSION_TOOLS_EXTENSION_ID),
    ) as Record<string, any>
    if (settings && !isDefaultProfileSettings(settings)) {
        others[SESSION_TOOLS_EXTENSION_ID] = { ...settings }
    }
    profile.extensions = Object.keys(others).length ? others : null
}

/** Returns this plugin's config section, typed */
export function getSessionToolsConfig (config: ConfigService): SessionToolsConfig {
    return config.store.sessionTools
}

/** Returns this plugin's settings for a profile, or null when the profile has none */
export function getProfileSettings (profile: Pick<Profile, 'extensions'>): SessionToolsProfileSettings|null {
    return profile.extensions?.[SESSION_TOOLS_EXTENSION_ID] ?? null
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
}

export function resolveLogSettings (tools: SessionToolsConfig, profile: Pick<Profile, 'type' | 'extensions'>): EffectiveLogSettings {
    const overrides = getProfileSettings(profile)
    const autoStartByType = tools.log.autoStartTypes.includes(profile.type)
    /** A per-profile value, unless it is blank */
    const orGlobal = (value: string|undefined, global: string): string => value?.trim() ? value.trim() : global
    return {
        autoStart: tools.log.enabled && (overrides?.log === 'on' || (overrides?.log ?? 'default') === 'default' && autoStartByType),
        directory: orGlobal(overrides?.logDirectory, tools.log.directory),
        fileNamePattern: orGlobal(overrides?.logFileNamePattern, tools.log.fileNamePattern),
        onExistingFile: tools.log.onExistingFile,
        lineTimestamp: tools.log.lineTimestamp,
        logInput: tools.log.logInput,
    }
}
