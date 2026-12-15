// A server of RFC 2217 for a suite to connect to, written from the RFC alone and from none of the
// app's code: it stands in the tests for a serial server on another machine, there being none on
// this one to test against. It says it has the Com Port Control Option when a client attaches, has
// the client's WILL, answers each setting asked for with what was asked — except a rate it is told
// to refuse, which it answers with the rate it has — and, as a device would, answers each line
// written to it with what was written. What is written to its control port, a plain TCP port of its
// own, it gives the client as the device's own output. It listens on 127.0.0.1 only.
import { createConnection, createServer } from 'node:net'

const IAC = 255, SB = 250, WILL = 251, WONT = 252, DO = 253, DONT = 254, SE = 240
/** The Com Port Control Option, RFC 2217 */
const OPTION = 44
const SET_BAUDRATE = 1

/** `data` with each IAC doubled, as it goes on the wire when it is the device's and not the protocol's */
const escaped = data => Buffer.from([...data].flatMap(byte => (byte === IAC ? [IAC, IAC] : [byte])))
/** The server's answer to a command: IAC SB 44, the command and 100 more, what it has, IAC SE */
const answer = (command, ...kept) => Buffer.from([IAC, SB, OPTION, command + 100, ...kept.flatMap(byte => (byte === IAC ? [IAC, IAC] : [byte])), IAC, SE])
const rateIn = argument => (argument.length === 4 ? argument.readUInt32BE(0) : 0)
const rateOf = rate => { const b = Buffer.alloc(4); b.writeUInt32BE(rate); return b }

/**
 * Starts the server. `refuseRate` names a baud rate the server says it cannot do: asked for it, it
 * answers with the rate it has. `speak` false makes it a plain TCP server, saying nothing of telnet.
 */
export async function startRfc2217Server ({ port = 0, controlPort = 0, refuseRate = null, speak = true } = {}) {
  /** What the server has seen and done, for the checks of a suite */
  const seen = { connections: 0, gone: 0, written: '', lines: [], commands: [], refused: 0 }
  const sockets = new Set()
  let baudRate = 115200

  const server = createServer(socket => {
    seen.connections += 1
    sockets.add(socket)
    socket.setNoDelay(true)
    socket.on('close', () => { sockets.delete(socket); seen.gone += 1 })
    socket.on('error', () => { sockets.delete(socket) })
    const say = data => { if (!socket.destroyed) socket.write(escaped(data)) }
    if (speak) {
      socket.write(Buffer.from([IAC, WILL, OPTION]))
    }
    // the protocol is told from the device's own bytes as the RFC says: an IAC that is no command is
    // one of two, and what follows an IAC that is a command is read as that command
    let mode = 'data'
    let verb = 0
    let sub = []
    let line = ''
    socket.on('data', data => {
      for (const byte of data) {
        if (mode === 'data') {
          if (byte === IAC) {
            mode = 'iac'
          } else {
            seen.written += String.fromCharCode(byte)
            line += String.fromCharCode(byte)
            if (byte === 13 || byte === 10) {
              if (line.trim()) {
                seen.lines.push(line.trim())
                // as a device that echoes would: the line back, with an end of line
                say(Buffer.from(`you said: ${line.trim()}\r\n`, 'latin1'))
              }
              line = ''
            }
          }
        } else if (mode === 'iac') {
          if (byte === IAC) {
            seen.written += String.fromCharCode(IAC)
            mode = 'data'
          } else if (byte === SB) {
            sub = []
            mode = 'sub'
          } else if (byte >= WILL && byte <= DONT) {
            verb = byte
            mode = 'option'
          } else {
            mode = 'data'
          }
        } else if (mode === 'option') {
          if (verb === WILL) {
            // the client's WILL is had; of what is no com port option, it is said it is not wanted
            socket.write(Buffer.from([IAC, byte === OPTION ? DO : DONT, byte]))
          } else if (verb === DO) {
            socket.write(Buffer.from([IAC, WONT, byte]))
          }
          mode = 'data'
        } else if (mode === 'sub') {
          if (byte === IAC) {
            mode = 'subIac'
          } else {
            sub.push(byte)
          }
        } else if (byte === IAC) {
          sub.push(IAC)
          mode = 'sub'
        } else {
          mode = 'data'
          // the subnegotiation ended: option, command, and what came with it
          const [option, command] = sub
          const argument = Buffer.from(sub.slice(2))
          if (byte === SE && option === OPTION) {
            seen.commands.push({ command, argument: Buffer.from(argument) })
            if (command === SET_BAUDRATE) {
              const asked = rateIn(argument)
              if (asked === refuseRate) {
                seen.refused += 1
                socket.write(answer(SET_BAUDRATE, ...rateOf(baudRate)))
              } else {
                if (asked) {
                  baudRate = asked
                }
                socket.write(answer(SET_BAUDRATE, ...rateOf(baudRate)))
              }
            } else if (command === 6 || command === 7) {
              // asked for the state of the lines: the device has none to speak of
              socket.write(answer(command, 0))
            } else if (command !== 10 && command !== 11) {
              // every other command is answered with what was asked; the masks are not answered
              socket.write(answer(command, ...argument))
            }
          }
        }
      }
    })
  })
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))

  // what is written here comes out of the device as far as the client knows
  const control = createServer(socket => {
    socket.setNoDelay(true)
    socket.on('error', () => undefined)
    socket.on('data', data => {
      for (const client of sockets) {
        if (!client.destroyed) {
          client.write(escaped(data))
        }
      }
    })
  })
  await new Promise(resolve => control.listen(controlPort, '127.0.0.1', resolve))

  const where = server.address()
  const controlWhere = control.address()
  return {
    port: where.port,
    controlPort: controlWhere.port,
    seen,
    /** The server lets its clients go, as one that stops does */
    dropClients () {
      for (const socket of sockets) {
        socket.destroy()
      }
      sockets.clear()
    },
    /** Says something as the device would, to the client there is */
    deviceSays (text) {
      for (const socket of sockets) {
        if (!socket.destroyed) {
          socket.write(escaped(Buffer.from(text, 'latin1')))
        }
      }
    },
    /** What a control port gives the device to say; tells once it was given */
    async fromControlPort (text) {
      const one = createConnection({ port: controlWhere.port, host: '127.0.0.1' })
      await new Promise((resolve, reject) => { one.once('connect', resolve); one.once('error', reject) })
      one.write(text)
      await new Promise(resolve => { one.end(); one.once('close', resolve) })
    },
    async close () {
      for (const socket of sockets) {
        socket.destroy()
      }
      sockets.clear()
      await new Promise(resolve => server.close(() => resolve()))
      await new Promise(resolve => control.close(() => resolve()))
    },
  }
}
