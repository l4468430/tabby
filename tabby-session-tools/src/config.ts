import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class SessionToolsConfigProvider extends ConfigProvider {
    defaults = {
        sessionTools: {
            log: {
                enabled: true,
                autoStartTypes: ['ssh', 'serial', 'telnet'],
                directory: '~/Documents/Tabby/logs',
                fileNamePattern: '{name}_{date}_{time}.log',
                onExistingFile: 'append',
                lineTimestamp: true,
                logInput: false,
                rotation: 'none',
                maxSizeMB: 10,
                retentionDays: 0,
            },
            timestamp: {
                format: 'YYYY-MM-DD HH:mm:ss',
                inTerminal: false,
            },
            compose: {
                enabled: true,
                sendScope: 'pane',
                lineByLine: false,
                lineDelayMs: 200,
                historySize: 200,
                persistHistory: true,
                historyScope: 'global',
            },
            highlight: {
                enabled: false,
                rules: [
                    {
                        enabled: true,
                        pattern: 'error|failed|failure|critical|fatal|denied|panic',
                        isRegex: true,
                        caseSensitive: false,
                        foreground: '#ff5252',
                        background: null,
                        bold: true,
                    },
                    {
                        enabled: true,
                        pattern: 'warn|warning',
                        isRegex: true,
                        caseSensitive: false,
                        foreground: '#ffd740',
                        background: null,
                        bold: false,
                    },
                    {
                        enabled: true,
                        pattern: 'success|succeeded|ok|passed|connected',
                        isRegex: true,
                        caseSensitive: false,
                        foreground: '#00e676',
                        background: null,
                        bold: false,
                    },
                ],
            },
            quickCommands: [],
            quickCommandBar: {
                enabled: false,
            },
            triggers: {
                enabled: false,
                rules: [],
            },
            aiBridge: {
                enabled: false,
                port: 18423,
                requireAuth: true,
                token: '',
                defaultAccess: 'off',
                approvalMode: 'dangerous',
                maxOutputChars: 16384,
            },
            commandHistory: {
                enabled: true,
                limit: 1000,
                persist: true,
            },
            suggest: {
                enabled: true,
                minLength: 1,
            },
            autoReconnect: {
                enabled: false,
                initialDelay: 2,
                multiplier: 2,
                maxDelay: 60,
                maxAttempts: 0,
            },
        },
        hotkeys: {
            'session-tools': {
                __nonStructural: true,
                'toggle-logging': [],
                'toggle-compose-bar': [],
                'toggle-quick-command-bar': [],
                'focus-compose-bar': [],
                'quick-commands': [],
                'save-quick-command': [],
                'repeat-send': [],
                'toggle-highlight': [],
                'toggle-timestamp': [],
                'view-current-log': [],
                'open-log-folder': [],
                'focus-broadcast-tabs': [],
                'command-history': [],
            },
        },
    }
}
