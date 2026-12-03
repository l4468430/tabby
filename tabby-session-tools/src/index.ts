import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { ToastrModule } from 'ngx-toastr'

import TabbyCorePlugin, { CommandProvider, ConfigProvider, HotkeyProvider, StatusBarItemProvider, TabContextMenuItemProvider, TabTooltipProvider, ToolbarButtonProvider } from 'tabby-core'
import { ProfileSettingsSectionProvider, SettingsTabProvider } from 'tabby-settings'
import TabbyTerminalModule, { TerminalDecorator, TerminalTabFooterProvider } from 'tabby-terminal'

import { SessionToolsConfigProvider } from './config'
import { SessionToolsSettingsTabProvider } from './settings'
import { SessionToolsSettingsTabComponent } from './settings/sessionToolsSettingsTab.component'
import { SessionToolsDecorator } from './decorator'
import { SessionToolsContextMenu } from './contextMenu'
import { SessionToolsHotkeyProvider } from './hotkeys'
import { SessionToolsProfileSectionComponent, SessionToolsProfileSectionProvider } from './profileSettingsSection.component'
import { ComposeBarComponent } from './compose/composeBar.component'
import { ComposeBarFooterProvider } from './compose/composeBarFooterProvider'
import { QuickCommandsProvider, QuickCommandsToolbarButton } from './commands'
import { PlaceholderModalComponent } from './quick/placeholderModal.component'
import { QuickCommandBarComponent } from './quick/quickCommandBar.component'
import { QuickCommandBarFooterProvider } from './quick/quickCommandBarFooterProvider'
import { QuickCommandModalComponent } from './quick/quickCommandModal.component'
import { QuickCommandsPanelComponent } from './quick/quickCommandsPanel.component'
import { QuickCommandsPanelService } from './quick/quickCommandsPanel.service'
import { RepeatSendModalComponent } from './repeat/repeatSendModal.component'
import { AiApproveModalComponent } from './ai/aiApproveModal.component'
import { HotkeyPresetModalComponent } from './hotkeyPresetModal.component'
import { LogViewerTabComponent } from './logViewer/logViewerTab.component'
import { SessionToolsStatusBar } from './statusBar'
import { SessionToolsTabTooltip } from './tabTooltip'
import { LOG_VIEWER_SOURCE } from './logViewer/logViewerSource'
import { AiBridgeService } from './ai/aiBridge.service'
import { SessionToolsService } from './sessionTools.service'

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        ToastrModule,
        TabbyCorePlugin,
        TabbyTerminalModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SessionToolsConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SessionToolsSettingsTabProvider, multi: true },
        { provide: HotkeyProvider, useClass: SessionToolsHotkeyProvider, multi: true },
        { provide: TerminalDecorator, useClass: SessionToolsDecorator, multi: true },
        { provide: TabContextMenuItemProvider, useClass: SessionToolsContextMenu, multi: true },
        { provide: ProfileSettingsSectionProvider, useClass: SessionToolsProfileSectionProvider, multi: true },
        { provide: TerminalTabFooterProvider, useClass: QuickCommandBarFooterProvider, multi: true },
        { provide: TerminalTabFooterProvider, useClass: ComposeBarFooterProvider, multi: true },
        { provide: CommandProvider, useClass: QuickCommandsProvider, multi: true },
        { provide: ToolbarButtonProvider, useClass: QuickCommandsToolbarButton, multi: true },
        QuickCommandsPanelService,
        { provide: LOG_VIEWER_SOURCE, useExisting: SessionToolsService },
        { provide: StatusBarItemProvider, useClass: SessionToolsStatusBar, multi: true },
        { provide: TabTooltipProvider, useClass: SessionToolsTabTooltip, multi: true },
    ],
    declarations: [
        SessionToolsSettingsTabComponent,
        SessionToolsProfileSectionComponent,
        ComposeBarComponent,
        HotkeyPresetModalComponent,
        PlaceholderModalComponent,
        QuickCommandBarComponent,
        QuickCommandModalComponent,
        QuickCommandsPanelComponent,
        RepeatSendModalComponent,
        AiApproveModalComponent,
        LogViewerTabComponent,
    ],
})
export default class SessionToolsModule { // eslint-disable-line @typescript-eslint/no-extraneous-class
    // Eagerly instantiate AiBridgeService (cold-boot autostart) and QuickCommandsPanelService (hotkey listener).
    constructor (aiBridge: AiBridgeService, _quickPanel: QuickCommandsPanelService) {
        void _quickPanel
        aiBridge.syncServer().catch(() => null)
    }
}

export * from './api'
