import assert from 'node:assert/strict'
import * as http from 'node:http'
import { test } from 'node:test'

import { generateMcpToken, isLocalHostHeader, McpHttpServer, verifyBearerToken } from '../src/ai/mcpHttpServer'
import { McpRouter } from '../src/ai/mcpProtocol'

function rawRequest (port: number, opts: {
    method: string
    path: string
    headers?: Record<string, string>
    body?: string
}): Promise<{ status: number, body: string }> {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: opts.path,
            method: opts.method,
            headers: opts.headers,
        }, res => {
            const chunks: Buffer[] = []
            res.on('data', (c: Buffer) => chunks.push(c))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
        })
        req.on('error', reject)
        if (opts.body !== undefined) {
            req.write(opts.body)
        }
        req.end()
    })
}

test('validates loopback Host headers and constant-time Bearer tokens', () => {
    assert.equal(isLocalHostHeader('127.0.0.1:18423'), true)
    assert.equal(isLocalHostHeader('localhost:18423'), true)
    assert.equal(isLocalHostHeader('[::1]:18423'), true)
    assert.equal(isLocalHostHeader('evil.example.com:18423'), false)
    assert.equal(isLocalHostHeader(undefined), false)

    const token = generateMcpToken()
    assert.equal(token.length, 48)
    assert.equal(verifyBearerToken(`Bearer ${token}`, token), true)
    assert.equal(verifyBearerToken(`Bearer ${token.slice(0, -1)}x`, token), false)
    assert.equal(verifyBearerToken('Basic abc', token), false)
    assert.equal(verifyBearerToken(undefined, token), false)
})

test('McpHttpServer enforces Bearer auth, rejects cross-origin and non-local hosts, and serves JSON-RPC', async () => {
    const router = new McpRouter('tabby-http-test', '1.0.0')
    router.registerTool(
        { name: 'sum', description: 'add', inputSchema: { type: 'object' } },
        args => ({ total: Number(args.a) + Number(args.b) }),
    )
    const token = generateMcpToken()
    const server = new McpHttpServer(router)
    const port = await server.start(0, token)

    try {
        // Health works without auth and leaks no session info
        const health = await rawRequest(port, { method: 'GET', path: '/health' })
        assert.equal(health.status, 200)
        assert.deepEqual(JSON.parse(health.body), { ok: true })

        // Missing or wrong auth -> 401
        const unauth = await rawRequest(port, { method: 'POST', path: '/mcp', body: '{}' })
        assert.equal(unauth.status, 401)
        const badAuth = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Authorization: 'Bearer wrong' },
            body: '{}',
        })
        assert.equal(badAuth.status, 401)

        // Browser Origin header -> 403
        const cors = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Authorization: `Bearer ${token}`, Origin: 'https://evil.example' },
            body: '{}',
        })
        assert.equal(cors.status, 403)

        // DNS rebinding Host header -> 403
        const rebind = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Host: 'attacker.com:18423', Authorization: `Bearer ${token}` },
            body: '{}',
        })
        assert.equal(rebind.status, 403)

        // Valid MCP tools/call -> 200
        const call = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'sum', arguments: { a: 19, b: 23 } } }),
        })
        assert.equal(call.status, 200)
        const parsed = JSON.parse(call.body)
        assert.equal(parsed.id, 7)
        assert.equal(JSON.parse(parsed.result.content[0].text).total, 42)

        // Notification -> 202 empty body
        const notif = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        })
        assert.equal(notif.status, 202)

        // When requireAuth is disabled, requests without Authorization succeed while Origin is still blocked
        server.setRequireAuth(false)
        const noAuthCall = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }),
        })
        assert.equal(noAuthCall.status, 200)
        const stillBlockedOrigin = await rawRequest(port, {
            method: 'POST',
            path: '/mcp',
            headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }),
        })
        assert.equal(stillBlockedOrigin.status, 403)
    } finally {
        await server.stop()
    }
})
