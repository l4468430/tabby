export interface SelectorAction {
    label: string
    icon?: string
    tooltip?: string
    style?: 'secondary' | 'danger' | 'outline-danger' | 'primary'
    disabled?: boolean
    callback: () => void
}

export interface SelectorOption<T> {
    name: string
    description?: string
    group?: string
    result?: T
    icon?: string
    freeInputPattern?: string
    freeInputEquivalent?: string
    color?: string
    weight?: number
    callback?: (string?) => void
}
