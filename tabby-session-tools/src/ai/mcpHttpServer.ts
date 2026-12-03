import * as crypto from 'crypto'
import * as http from 'http'

import { McpRouter } from './mcpProtocol'

/** Maximum JSON-RPC request body size (1 MiB) */
const MAX_BODY_BYTES = 1024 * 1024

/** Generates a 256-bit random hex bearer token */
export function generateMcpToken (): string {
    return crypto.randomBytes(24).toString('hex')
}

/** Validates that a Host header points only to loopback (defends against DNS rebinding) */
export function isLocalHostHeader (host: string | undefined): boolean {
    if (!host) {
        return false
    }
    const lower = host.trim().toLowerCase()
    return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(lower)
}

/** Constant-time bearer token check */
export function verifyBearerToken (authHeader: string | undefined, expectedToken: string): boolean {
    if (!authHeader || !expectedToken) {
        return false
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (!match) {
        return false
    }
    const provided = Buffer.from(match[1], 'utf8')
    const expected = Buffer.from(expectedToken, 'utf8')
    if (provided.length !== expected.length) {
        return false
    }
    return crypto.timingSafeEqual(provided, expected)
}

/**
 * Localhost-only Streamable HTTP server for MCP (`POST /mcp`).
 * Enforces `127.0.0.1` bind, loopback `Host`, no browser `Origin`, and Bearer token auth.
 */
export class McpHttpServer {
    private server: http.Server | null = null
    private token = ''
    private requireAuth = true
    private boundPort = 0

    constructor (private router: McpRouter) { }

    get running (): boolean {
        return this.server !== null && this.server.listening
    }

    get listeningPort (): number {
        return this.boundPort
    }

    setToken (token: string): void {
        this.token = token
    }

    setRequireAuth (requireAuth: boolean): void {
        this.requireAuth = requireAuth
    }

    async start (port: number, token: string, requireAuth = true): Promise<number> {
        await this.stop()
        this.token = token
        this.requireAuth = requireAuth
        const server = http.createServer((req, res) => {
            this.handleRequest(req, res).catch(() => {
                if (!res.headersSent) {
                    this.sendJson(res, 500, { error: 'Internal server error' })
                }
            })
        })
        await new Promise<void>((resolve, reject) => {
            let settled = false
            server.once('error', (err: Error) => {
                if (!settled) {
                    settled = true
                    reject(err)
                }
            })
            server.once('listening', () => {
                if (!settled) {
                    settled = true
                    resolve()
                }
            })
            server.listen(port, '127.0.0.1')
        })
        const addr = server.address()
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port
        this.server = server
        return this.boundPort
    }

    async stop (): Promise<void> {
        const server = this.server
        this.server = null
        this.boundPort = 0
        if (!server) {
            return
        }
        await new Promise<void>(resolve => {
            server.close(() => resolve())
        })
    }

    private async handleRequest (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        // Guard against DNS rebinding and browser cross-origin access
        if (!isLocalHostHeader(req.headers.host)) {
            this.sendJson(res, 403, { error: 'Forbidden host' })
            return
        }
        if (req.headers.origin) {
            this.sendJson(res, 403, { error: 'Browser cross-origin requests are not allowed' })
            return
        }

        const urlPath = (req.url ?? '/').split('?')[0]
        if (urlPath === '/health' && req.method === 'GET') {
            this.sendJson(res, 200, { ok: true })
            return
        }
        if (urlPath !== '/mcp') {
            this.sendJson(res, 404, { error: 'Not found' })
            return
        }
        if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST')
            this.sendJson(res, 405, { error: 'Method not allowed; use POST /mcp' })
            return
        }
        if (this.requireAuth && !verifyBearerToken(req.headers.authorization, this.token)) {
            res.setHeader('WWW-Authenticate', 'Bearer')
            this.sendJson(res, 401, { error: 'Unauthorized' })
            return
        }

        const body = await this.readBody(req)
        if (body === null) {
            this.sendJson(res, 413, { error: 'Request body too large' })
            return
        }
        let parsed: unknown = null
        try {
            parsed = JSON.parse(body)
        } catch {
            this.sendJson(res, 400, {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error' },
            })
            return
        }

        if (Array.isArray(parsed)) {
            const replies = (await Promise.all(parsed.map(item => this.router.handle(item)))).filter(Boolean)
            if (!replies.length) {
                res.writeHead(202)
                res.end()
                return
            }
            this.sendJson(res, 200, replies)
            return
        }

        const reply = await this.router.handle(parsed)
        if (reply === null) {
            res.writeHead(202)
            res.end()
            return
        }
        this.sendJson(res, 200, reply)
    }

    private readBody (req: http.IncomingMessage): Promise<string | null> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = []
            let total = 0
            let tooLarge = false
            req.on('data', (chunk: Buffer) => {
                if (tooLarge) {
                    return
                }
                total += chunk.length
                if (total > MAX_BODY_BYTES) {
                    tooLarge = true
                    resolve(null)
                    return
                }
                chunks.push(chunk)
            })
            req.on('end', () => {
                if (!tooLarge) {
                    resolve(Buffer.concat(chunks).toString('utf8'))
                }
            })
            req.on('error', reject)
        })
    }

    private sendJson (res: http.ServerResponse, status: number, payload: unknown): void {
        const body = JSON.stringify(payload)
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        })
        res.end(body)
    }
}
