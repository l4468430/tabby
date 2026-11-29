import { Component, Injectable, OnInit, Type } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { ProfileSettingsSectionComponent, ProfileSettingsSectionProvider } from 'tabby-settings'

import {
    DEFAULT_PROFILE_SETTINGS,
    getProfileSettings,
    getSessionToolsConfig,
    SessionToolsProfileSettings,
    setProfileSettings,
} from './api'
import { ENCODINGS } from './middleware/encodingMiddleware'

/** The "Session tools" section of the profile editing dialog */
@Component({
    templateUrl: './profileSettingsSection.component.pug',
})
export class SessionToolsProfileSectionComponent implements OnInit, ProfileSettingsSectionComponent {
    profile: ProfileSettingsSectionComponent['profile']
    settings: SessionToolsProfileSettings = { ...DEFAULT_PROFILE_SETTINGS }
    globalDirectory: string
    globalPattern: string
    encodings = ENCODINGS

    constructor (config: ConfigService) {
        const log = getSessionToolsConfig(config).log
        this.globalDirectory = log.directory
        this.globalPattern = log.fileNamePattern
    }

    ngOnInit (): void {
        this.settings = { ...DEFAULT_PROFILE_SETTINGS, ...(getProfileSettings(this.profile) ?? {}) }
    }

    commit (): void {
        setProfileSettings(this.profile, this.settings)
    }
}

/** @hidden */
@Injectable()
export class SessionToolsProfileSectionProvider extends ProfileSettingsSectionProvider {
    weight = 10
    // also shown when provider or group defaults are edited, so they can be set per session type and per group
    shownInDefaultsMode = true

    getComponentType (): Type<ProfileSettingsSectionComponent> {
        return SessionToolsProfileSectionComponent
    }
}
