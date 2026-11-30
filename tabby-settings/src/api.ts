import { Type } from '@angular/core'
import { ConfigProxy, FullyDefined, Profile } from 'tabby-core'

/**
 * Extend to add your own settings tabs
 */
export abstract class SettingsTabProvider {
    id: string
    icon: string
    title: string
    weight = 0
    prioritized = false

    getComponentType (): any {
        return null
    }
}

/** A settings section contributed to the profile editing dialog */
export interface ProfileSettingsSectionComponent {
    profile: FullyDefined<Profile> & ConfigProxy<FullyDefined<Profile>>
}

/**
 * Extend to add a section to the profile editing dialog, below its two columns, spanning their full width
 */
export abstract class ProfileSettingsSectionProvider {
    weight = 0
    /** Whether the section is also shown when editing provider or group defaults */
    shownInDefaultsMode = false

    abstract getComponentType (): Type<ProfileSettingsSectionComponent>
}
