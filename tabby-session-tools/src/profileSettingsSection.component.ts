import { Component, Injectable, OnInit, Type } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { ProfileSettingsSectionComponent, ProfileSettingsSectionProvider } from 'tabby-settings'

import {
    DEFAULT_PROFILE_SETTINGS,
    getProfileSettings,
    getSessionToolsConfig,
    type QuickCommand,
    SessionToolsProfileSettings,
    setProfileSettings,
} from './api'
import { DEFAULT_ENCODING, ENCODINGS, normalizeEncoding } from './middleware/encodingMiddleware'

/** The "Session tools" section of the profile editing dialog */
@Component({
    templateUrl: './profileSettingsSection.component.pug',
    styleUrls: ['./profileSettingsSection.component.scss'],
})
export class SessionToolsProfileSectionComponent implements OnInit, ProfileSettingsSectionComponent {
    profile: ProfileSettingsSectionComponent['profile']
    settings: SessionToolsProfileSettings = { ...DEFAULT_PROFILE_SETTINGS }
    globalDirectory: string
    globalPattern: string
    /** The encodings other than UTF-8, which is what an empty setting means and is offered as that */
    encodings = ENCODINGS.filter(info => info.id !== DEFAULT_ENCODING)

    constructor (config: ConfigService) {
        const log = getSessionToolsConfig(config).log
        this.globalDirectory = log.directory
        this.globalPattern = log.fileNamePattern
    }

    /** This profile's own quick commands */
    ownCommands: QuickCommand[] = []

    ngOnInit (): void {
        this.settings = { ...DEFAULT_PROFILE_SETTINGS, ...(getProfileSettings(this.profile) ?? {}) }
        if (normalizeEncoding(this.settings.encoding) === DEFAULT_ENCODING) {
            this.settings.encoding = ''
        }
        this.ownCommands = this.settings.quickCommands.map(command => ({ ...command }))
        this.settings.quickCommands = this.ownCommands
    }

    commit (): void {
        this.settings.quickCommands = this.ownCommands.filter(command => command.name.trim() && command.command)
        setProfileSettings(this.profile, this.settings)
    }

    addCommand (): void {
        this.ownCommands = [...this.ownCommands, { name: '', command: '', addNewLine: true }]
        this.settings.quickCommands = this.ownCommands
    }

    removeCommand (command: QuickCommand): void {
        this.ownCommands = this.ownCommands.filter(x => x !== command)
        this.commit()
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
