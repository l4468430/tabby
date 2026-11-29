/** One entry of the status bar at the bottom of the window */
export interface StatusBarItem {
    /** Tells entries apart; unique within a provider */
    id: string
    /** What to show; null or an empty text hides the entry */
    text: () => string | null
    /** Explanation shown on hover */
    tooltip?: () => string
    /** Called when the entry is clicked */
    click?: () => void
    /** Extra CSS classes of the entry */
    class?: () => string
    /** Entries with a lower weight come first */
    weight?: number
}

/** Extend to add entries to the status bar */
export abstract class StatusBarItemProvider {
    abstract provide (): StatusBarItem[] | Promise<StatusBarItem[]>
}
