export interface CommandRisk {
    level: 'normal' | 'high'
    reason?: string
}

interface RiskPattern {
    regex: RegExp
    reason: string
}

const HIGH_RISK_PATTERNS: readonly RiskPattern[] = [
    { regex: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-[a-zA-Z]*r\b[^;\n]*-[a-zA-Z]*f\b|-[a-zA-Z]*f\b[^;\n]*-[a-zA-Z]*r\b)/i, reason: 'Recursive force delete (rm -rf)' },
    { regex: /\b(?:rd|rmdir)\s+[^\n]*\/s\b/i, reason: 'Recursive directory delete (rd /s)' },
    { regex: /\bremove-item\b[^\n]*-recurse\b[^\n]*-force\b/i, reason: 'Recursive force delete (Remove-Item)' },
    { regex: /\b(?:mkfs(?:\.[a-z0-9]+)?|wipefs|fdisk|parted|diskpart|shred)\b/i, reason: 'Disk or filesystem modification' },
    { regex: /\bdd\b[^\n]*\bof=\/dev\//i, reason: 'Raw write to block device (dd)' },
    { regex: />\s*\/dev\/(?:sd|nvme|hd|mmcblk|vd|disk)/i, reason: 'Redirecting output directly to a block device' },
    { regex: /\b(?:reboot|shutdown|poweroff|halt)\b/i, reason: 'System reboot or shutdown' },
    { regex: /\binit\s+[06]\b/i, reason: 'System halt or reboot (init 0/6)' },
    { regex: /\bformat\s+[a-z]:/i, reason: 'Disk format command' },
    { regex: /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i, reason: 'Recursive world-writable root permissions' },
    { regex: /\bkill\s+-9\s+-1\b/i, reason: 'Kill all user processes (kill -9 -1)' },
    { regex: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/i, reason: 'Piping remote script directly into shell' },
    { regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb pattern' },
]

/** Classifies whether a command string carries destructive / system-altering risk */
export function assessCommandRisk (command: string): CommandRisk {
    const trimmed = command.trim()
    if (!trimmed) {
        return { level: 'normal' }
    }
    for (const rule of HIGH_RISK_PATTERNS) {
        if (rule.regex.test(trimmed)) {
            return { level: 'high', reason: rule.reason }
        }
    }
    return { level: 'normal' }
}
