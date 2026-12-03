import assert from 'node:assert/strict'
import { test } from 'node:test'

import { McpRouter, truncateMcpText } from '../src/ai/mcpProtocol'

test('handles initialize, notifications/initialized, ping, tools/list, and tools/call', async () => {
    const router = new McpRouter('tabby-test', '0.1.0', () => 512)
    router.registerTool(
        {
            name: 'echo_tool',
            description: 'Echoes text',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        },
        args => ({ echoed: String(args.text ?? '') }),
    )

    const init = await router.handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    })
    assert.equal(init?.id, 1)
    assert.equal((init.result as any).serverInfo.name, 'tabby-test')

    // Notification returns null (HTTP 202)
    const notif = await router.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })
    assert.equal(notif, null)

    const ping = await router.handle({ jsonrpc: '2.0', id: 2, method: 'ping' })
    assert.deepEqual(ping?.result, {})

    const list = await router.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    assert.equal((list?.result as any).tools.length, 1)
    assert.equal((list?.result as any).tools[0].name, 'echo_tool')

    const call = await router.handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'echo_tool', arguments: { text: 'hello' } },
    })
    const content = (call?.result as any).content[0].text
    assert.equal(JSON.parse(content).echoed, 'hello')
})

test('truncates oversized tool outputs and reports unknown methods/tools cleanly', async () => {
    const router = new McpRouter('tabby-test', '0.1.0', () => 1024)
    router.registerTool(
        { name: 'big', description: 'big', inputSchema: { type: 'object' } },
        () => ({ content: [{ type: 'text', text: 'A'.repeat(4000) }] }),
    )
    const big = await router.handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'big', arguments: {} } })
    const bigText = (big?.result as any).content[0].text as string
    assert.ok(bigText.length <= 1024)
    assert.ok(bigText.endsWith('[truncated]'))

    const unknownMethod = await router.handle({ jsonrpc: '2.0', id: 11, method: 'nope/method' })
    assert.equal(unknownMethod?.error?.code, -32601)

    const unknownTool = await router.handle({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'missing' } })
    assert.equal((unknownTool?.result as any).isError, true)

    assert.equal(truncateMcpText('short', 300).truncated, false)
})
