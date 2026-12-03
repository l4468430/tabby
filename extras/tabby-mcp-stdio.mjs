#!/usr/bin/env node
// Lightweight stdio-to-HTTP bridge for MCP clients that only speak stdio.
// Environment variables:
//   TABBY_MCP_URL   - default: http://127.0.0.1:18423/mcp
//   TABBY_MCP_TOKEN - Bearer token shown in Tabby -> Settings -> Session tools -> AI terminal bridge
import * as readline from 'node:readline'

const url = process.env.TABBY_MCP_URL || 'http://127.0.0.1:18423/mcp'
const token = process.env.TABBY_MCP_TOKEN || ''

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', async line => {
    const trimmed = line.trim()
    if (!trimmed) {
        return
    }
    try {
        const headers = { 'Content-Type': 'application/json' }
        if (token) {
            headers.Authorization = `Bearer ${token}`
        }
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: trimmed,
        })
        if (response.status === 202) {
            return
        }
        const text = await response.text()
        if (text.trim()) {
            process.stdout.write(text.trim() + '\n')
        }
    } catch (error) {
        let id = null
        try {
            id = JSON.parse(trimmed).id ?? null
        } catch {
            // ignore
        }
        if (id !== null) {
            process.stdout.write(JSON.stringify({
                jsonrpc: '2.0',
                id,
                error: { code: -32000, message: `Cannot reach Tabby MCP server at ${url}: ${error instanceof Error ? error.message : String(error)}` },
            }) + '\n')
        }
    }
})
