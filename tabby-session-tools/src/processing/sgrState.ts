/** Whether an SGR sequence resets all attributes (`ESC[0m`, `ESC[m`) */
export function isSgrReset (sequence: string): boolean {
    const params = sequence.slice(2, -1)
    return [...params].every(char => char === '0' || char === ';')
}

/**
 * Remembers the SGR (color and attribute) sequences written since the last reset, so that the
 * attributes in effect at any point can be restored after a temporary change.
 */
export class SgrTracker {
    private active: string[] = []

    /** Feed a complete SGR sequence */
    push (sequence: string): void {
        if (isSgrReset(sequence)) {
            this.active = []
        } else {
            this.active.push(sequence)
        }
    }

    /** Attributes currently in effect */
    get state (): string {
        return this.active.join('')
    }

    /** Resets everything, then restores the attributes in effect before */
    restore (): string {
        return `\x1b[0m${this.state}`
    }
}
