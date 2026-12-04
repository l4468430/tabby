import { Component, Injectable, OnInit, Type } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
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
import { askQuickCommand } from './quick/quickCommandEditor'
import { moveAt } from './quick/quickCommandList'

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

    constructor (
        private config: ConfigService,
        private ngbModal: NgbModal,
    ) {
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

    trackByIndex (index: number): number {
        return index
    }

    commandRows (command: QuickCommand): number {
        const lines = command.command.split(/\r\n?|\n/).length
        return Math.min(3, Math.max(1, lines))
    }

    async editCommand (command: QuickCommand): Promise<void> {
        const all = [...getSessionToolsConfig(this.config).quickCommands, ...this.ownCommands]
        const result = await askQuickCommand(this.ngbModal, command, {
            title: _('Edit quick command'),
            existingGroups: [...new Set(all.map(item => item.group?.trim()).filter((g): g is string => !!g))],
        })
        if (!result) {
            return
        }
        const index = this.ownCommands.indexOf(command)
        if (index !== -1) {
            this.ownCommands = this.ownCommands.map((item, i) => (i === index ? result.command : item))
            this.commit()
        }
    }

    /** Moves a command up or down in the profile's list: the list is the order the commands are shown in */
    moveCommand (command: QuickCommand, offset: number): void {
        const moved = moveAt(this.ownCommands, this.ownCommands.indexOf(command), offset)
        if (moved !== this.ownCommands) {
            this.ownCommands = moved
            this.commit()
        }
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
