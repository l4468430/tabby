/** Extend to add to the tooltip of a tab's header, e.g. notes kept on its profile */
export abstract class TabTooltipProvider {
    /** What to show under the tab's title; null adds nothing */
    abstract tooltipFor (tab: import('../components/baseTab.component').BaseTabComponent): string | null
}
