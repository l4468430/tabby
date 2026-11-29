/** A span of time for the status bar: "12s", "5m 03s", "1h 02m" */
export function formatDuration (ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000))
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    if (hours) {
        return `${hours}h ${String(minutes).padStart(2, '0')}m`
    }
    if (minutes) {
        return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
    }
    return `${seconds}s`
}
