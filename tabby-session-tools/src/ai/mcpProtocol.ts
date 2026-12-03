export interface JsonRpcRequest {
    jsonrpc?: string
    id?: string | number | null
    method?: string
    params?: unknown
}

export interface JsonRpcResponse {
    jsonrpc: '2.0'
    id: string | number | null
    result?: unknown
    error?: {
        code: number
        message: string
        data?: unknown
    }
}

export interface McpToolDefinition {
    name: string
    description: string
    inputSchema: Record<string, unknown>
}

export interface McpToolResult {
    content: { type: 'text', text: string }[]
    isError?: boolean
}

export type McpToolHandler = (args: Record<string, unknown>) => Promise<McpToolResult | object> | McpToolResult | object

const SUPPORTED_PROTOCOL_VERSION = '2025-03-26'

/** Truncates text to at most `maxChars` characters, keeping the tail or head with a marker */
export function truncateMcpText (text: string, maxChars: number): { text: string, truncated: boolean } {
    const limit = Math.max(256, maxChars)
    if (text.length <= limit) {
        return { text, truncated: false }
    }
    const suffix = '\n...[truncated]'
    return {
        text: text.slice(0, Math.max(0, limit - suffix.length)) + suffix,
        truncated: true,
    }
}

function isToolResult (value: unknown): value is McpToolResult {
    return !!value && typeof value === 'object' && Array.isArray((value as McpToolResult).content)
}

/**
 * Pure JSON-RPC 2.0 / MCP message router. Supports `initialize`, `notifications/initialized`,
 * `ping`, `tools/list`, and `tools/call` with consistent error codes and output truncation.
 */
export class McpRouter {
    private tools = new Map<string, { definition: McpToolDefinition, handler: McpToolHandler }>()
    private serverName: string
    private serverVersion: string
    private maxResultChars: () => number

    constructor (
        serverName = 'tabby-session-tools',
        serverVersion = '1.0.0',
        maxResultChars: () => number = () => 16384,
    ) {
        this.serverName = serverName
        this.serverVersion = serverVersion
        this.maxResultChars = maxResultChars
    }

    registerTool (definition: McpToolDefinition, handler: McpToolHandler): void {
        this.tools.set(definition.name, { definition, handler })
    }

    listTools (): McpToolDefinition[] {
        return [...this.tools.values()].map(entry => entry.definition)
    }

    /** Handles one parsed JSON-RPC message; returns null for notifications that expect no body */
    async handle (message: unknown): Promise<JsonRpcResponse | null> {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
        }
        const req = message as JsonRpcRequest
        const hasId = req.id !== undefined
        const id = req.id ?? null

        if (req.jsonrpc !== '2.0' || typeof req.method !== 'string' || !req.method) {
            return hasId ? { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } } : null
        }

        // Notifications have no id and expect no JSON-RPC response body
        if (!hasId) {
            return null
        }

        try {
            switch (req.method) {
                case 'initialize': {
                    const params = (req.params && typeof req.params === 'object') ? req.params as { protocolVersion?: string } : {}
                    const protocolVersion = typeof params.protocolVersion === 'string' && params.protocolVersion
                        ? params.protocolVersion
                        : SUPPORTED_PROTOCOL_VERSION
                    return {
                        jsonrpc: '2.0',
                        id,
                        result: {
                            protocolVersion,
                            capabilities: {
                                tools: { listChanged: false },
                            },
                            serverInfo: {
                                name: this.serverName,
                                version: this.serverVersion,
                            },
                        },
                    }
                }
                case 'ping':
                    return { jsonrpc: '2.0', id, result: {} }
                case 'tools/list':
                    return { jsonrpc: '2.0', id, result: { tools: this.listTools() } }
                case 'tools/call':
                    return { jsonrpc: '2.0', id, result: await this.callTool(req.params) }
                default:
                    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } }
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            return { jsonrpc: '2.0', id, error: { code: -32603, message: msg } }
        }
    }

    private async callTool (params: unknown): Promise<McpToolResult> {
        if (!params || typeof params !== 'object') {
            return { isError: true, content: [{ type: 'text', text: 'Missing tool call parameters' }] }
        }
        const { name, arguments: rawArgs } = params as { name?: unknown, arguments?: unknown }
        if (typeof name !== 'string' || !name) {
            return { isError: true, content: [{ type: 'text', text: 'Missing tool name' }] }
        }
        const entry = this.tools.get(name)
        if (!entry) {
            return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] }
        }
        const args = (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs))
            ? rawArgs as Record<string, unknown>
            : {}
        try {
            const raw = await entry.handler(args)
            const limit = Math.max(1024, this.maxResultChars())
            if (isToolResult(raw)) {
                return {
                    isError: raw.isError,
                    content: raw.content.map(part => ({
                        type: 'text',
                        text: truncateMcpText(part.text, limit).text,
                    })),
                }
            }
            const serialized = JSON.stringify(raw, null, 2)
            return {
                content: [{ type: 'text', text: truncateMcpText(serialized, limit).text }],
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return {
                isError: true,
                content: [{ type: 'text', text: message }],
            }
        }
    }
}
