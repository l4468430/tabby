import { InjectionToken } from '@angular/core'
import { Observable } from 'rxjs'
import type { BaseTerminalTabComponent } from 'tabby-terminal'

/** What a log viewer needs to follow a session's log; the session tools service provides it */
export interface LogViewerSource {
    /** Path of the file a tab's session is being recorded to, if any */
    getLogFilePath: (tab: BaseTerminalTabComponent<any>) => string | null
    /** Emits a tab when recording for it starts or stops, or its log moves on to another file */
    readonly loggingChanged$: Observable<BaseTerminalTabComponent<any>>
}

/**
 * Injected into the viewer instead of the service class itself, which would make the two
 * modules import each other and keep the plugin from loading at all.
 */
export const LOG_VIEWER_SOURCE = new InjectionToken<LogViewerSource>('session-tools:log-viewer-source')
