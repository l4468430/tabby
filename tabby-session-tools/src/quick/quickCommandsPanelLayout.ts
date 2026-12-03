export type QuickPanelMode = 'floating' | 'docked'

export interface QuickPanelLayout {
    mode: QuickPanelMode
    x: number
    y: number
    width: number
    height: number
    dockWidth: number
    collapsed: boolean
}

export const DEFAULT_PANEL_WIDTH = 340
export const DEFAULT_PANEL_HEIGHT = 420
export const DEFAULT_DOCK_WIDTH = 300
export const MIN_PANEL_WIDTH = 240
export const MAX_PANEL_WIDTH = 640
export const MIN_PANEL_HEIGHT = 180
export const COLLAPSED_BAR_HEIGHT = 42
export const TOP_MARGIN = 44
export const EDGE_MARGIN = 12

function finite (value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp (value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), Math.max(min, max))
}

/** Computes a sensible initial floating position (top-right, below toolbars) for a given viewport */
export function defaultPanelLayout (viewportWidth: number, viewportHeight: number): QuickPanelLayout {
    const vw = Math.max(320, Math.round(viewportWidth))
    const vh = Math.max(240, Math.round(viewportHeight))
    const width = Math.min(DEFAULT_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, vw - EDGE_MARGIN * 2))
    const height = Math.min(DEFAULT_PANEL_HEIGHT, Math.max(MIN_PANEL_HEIGHT, vh - TOP_MARGIN - 56))
    const x = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN)
    const y = clamp(82, TOP_MARGIN, Math.max(TOP_MARGIN, vh - height - EDGE_MARGIN))
    const dockWidth = clamp(DEFAULT_DOCK_WIDTH, MIN_PANEL_WIDTH, Math.min(520, Math.floor(vw * 0.5)))
    return {
        mode: 'floating',
        x,
        y,
        width,
        height,
        dockWidth,
        collapsed: false,
    }
}

/** Keeps floating coordinates and sizes inside the visible viewport */
export function clampPanelLayout (layout: QuickPanelLayout, viewportWidth: number, viewportHeight: number): QuickPanelLayout {
    const vw = Math.max(320, Math.round(viewportWidth))
    const vh = Math.max(240, Math.round(viewportHeight))
    const maxW = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, vw - EDGE_MARGIN * 2))
    const maxH = Math.max(MIN_PANEL_HEIGHT, vh - TOP_MARGIN - EDGE_MARGIN)
    const width = Math.round(clamp(layout.width, MIN_PANEL_WIDTH, maxW))
    const height = Math.round(clamp(layout.height, MIN_PANEL_HEIGHT, maxH))
    const visibleHeight = layout.collapsed ? COLLAPSED_BAR_HEIGHT : height
    const x = Math.round(clamp(layout.x, EDGE_MARGIN, Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN)))
    const y = Math.round(clamp(layout.y, TOP_MARGIN, Math.max(TOP_MARGIN, vh - visibleHeight - EDGE_MARGIN)))
    const maxDockW = Math.max(MIN_PANEL_WIDTH, Math.min(520, Math.floor(vw * 0.55)))
    const dockWidth = Math.round(clamp(layout.dockWidth, MIN_PANEL_WIDTH, maxDockW))
    return {
        mode: layout.mode === 'docked' ? 'docked' : 'floating',
        x,
        y,
        width,
        height,
        dockWidth,
        collapsed: !!layout.collapsed,
    }
}

/** Parses persisted JSON state safely, falling back to clamped defaults */
export function parsePanelLayout (raw: string | null, viewportWidth: number, viewportHeight: number): QuickPanelLayout {
    const fallback = defaultPanelLayout(viewportWidth, viewportHeight)
    if (!raw) {
        return fallback
    }
    try {
        const parsed: unknown = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') {
            return fallback
        }
        const obj = parsed as Partial<QuickPanelLayout>
        return clampPanelLayout({
            mode: obj.mode === 'docked' ? 'docked' : 'floating',
            x: finite(obj.x, fallback.x),
            y: finite(obj.y, fallback.y),
            width: finite(obj.width, fallback.width),
            height: finite(obj.height, fallback.height),
            dockWidth: finite(obj.dockWidth, fallback.dockWidth),
            collapsed: !!obj.collapsed,
        }, viewportWidth, viewportHeight)
    } catch {
        return fallback
    }
}
