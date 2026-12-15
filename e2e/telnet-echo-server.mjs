// A small server for a suite to connect to over telnet or a raw socket: it says it is ready, then
// answers each line sent to it with what was said. It stands in the tests for a host a tab would
// connect to, as an SSH one does, there being no SSH server to test against.
//
//   node e2e/telnet-echo-server.mjs <port> <a file that, once it is there, ends the server>
//
// It listens on 127.0.0.1 only, keeps nothing, and ends by itself ten minutes after it started,
// should nothing end it.
import { createServer } from 'node:net'
import { existsSync, rmSync } from 'node:fs'

const [portText, stopFile] = process.argv.slice(2)
const port = Number(portText)
if (!port || !stopFile) {
    console.error('Use: node e2e/telnet-echo-server.mjs <port> <stop file>')
    process.exit(2)
}
rmSync(stopFile, { force: true })

const sockets = new Set()
const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => { sockets.delete(socket) })
    const say = text => { if (!socket.destroyed) socket.write(text) }
    say('\r\nECHO SERVER ready\r\n$ ')
    let line = ''
    socket.on('data', data => {
        for (const ch of data.toString('latin1')) {
            if (ch === '\r' || ch === '\n') {
                if (line.trim()) {
                    say(`you said: ${line}\r\n`)
                }
                line = ''
                say('$ ')
            } else if (ch === '\x7f' || ch === '\x08') {
                line = line.slice(0, -1)
            } else if (ch >= ' ') {
                line += ch
            }
        }
    })
})

server.listen(port, '127.0.0.1', () => {
    console.log(`the echo server listens on 127.0.0.1:${port}`)
})

const end = () => {
    for (const socket of sockets) {
        socket.destroy()
    }
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 500).unref()
}
setInterval(() => {
    if (existsSync(stopFile)) {
        end()
    }
}, 250).unref()
setTimeout(end, 10 * 60 * 1000)
