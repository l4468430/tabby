"""A device taking a file over XMODEM or YMODEM, written on its own from the protocol, to try
Tabby's sender against: it goes as U-Boot does with loadx and loady. Its CRC is Python's own
(binascii.crc_hqx), not a copy of the sender's.

    python xymodemDevice.py {xmodem|ymodem} OUT [options]

What the PC sends comes on stdin; what the device answers, and what it says, goes on stdout, as it
would on the line. When it is done, one line of JSON on stderr says how it went.

Options:
  --checksum         (XMODEM) ask with NAK first: blocks checked by a checksum
  --banner           say U-Boot's banner before asking, with words in it that begin with C
  --nak-after N      answer block N with NAK once, to have it sent again
  --cancel-after N   say CAN CAN once block N was taken, and give up
  --silent-after N   answer nothing from block N on
  --stop-at-length   (YMODEM) stop listening once the announced size has come: EOT gets no answer
  --polls N          ask so many times, a second apart, before giving up (default 10)
"""
import binascii
import json
import os
import queue
import sys
import threading

SOH, STX, EOT, ACK, NAK, CAN = 1, 2, 4, 6, 0x15, 0x18
ASK = ord('C')


class Line:
    """What the PC sends, a byte at a time, with a wait for each"""

    def __init__(self):
        self.came = queue.Queue()

        def pump():
            while True:
                byte = sys.stdin.buffer.read(1)
                self.came.put(byte[0] if byte else None)
                if not byte:
                    return

        threading.Thread(target=pump, daemon=True).start()

    def byte(self, wait):
        try:
            return self.came.get(timeout=wait)
        except queue.Empty:
            return 'timeout'

    def rest(self, count, wait):
        """So many bytes, as they come one after the other; None when they do not all come"""
        out = bytearray()
        for _ in range(count):
            byte = self.byte(wait)
            if byte in ('timeout', None):
                return None
            out.append(byte)
        return bytes(out)


def say(*parts):
    """Put on the line single bytes of the protocol, and words as they are"""
    data = bytearray()
    for part in parts:
        data += bytes([part]) if isinstance(part, int) else part
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def take(line, ask, crc, polls, ask_first):
    """The next block, as the device asks for it until one comes: with 'C', or with NAK for a checksum.
    ('block', number, data, length), ('eot',), ('cancel',), ('bad', number), ('eof',) or ('timeout',)"""
    for attempt in range(polls):
        if ask_first or attempt:
            say(ask)
        while True:
            byte = line.byte(2.0)
            if byte == 'timeout':
                break  # nothing came: asked again
            if byte is None:
                return ('eof',)
            if byte in (SOH, STX):
                length = 128 if byte == SOH else 1024
                rest = line.rest(2 + length + (2 if crc else 1), 2.0)
                if rest is None:
                    return ('eof',)
                number, complement = rest[0], rest[1]
                data = rest[2:2 + length]
                check = rest[2 + length:]
                good = complement == (~number & 0xff)
                if crc:
                    good = good and ((check[0] << 8) | check[1]) == binascii.crc_hqx(data, 0)
                else:
                    good = good and check[0] == (sum(data) & 0xff)
                return ('block', number, data, length) if good else ('bad', number)
            if byte == EOT:
                return ('eot',)
            if byte == CAN:
                return ('cancel',)
            # anything else is not the protocol: passed over


def options(argv):
    out = {'checksum': False, 'banner': False, 'nak_after': 0, 'cancel_after': 0, 'silent_after': 0,
           'stop_at_length': False, 'polls': 10}
    name = None
    for arg in argv:
        if name:
            out[name] = int(arg)
            name = None
        elif arg.startswith('--'):
            key = arg[2:].replace('-', '_')
            if key in ('nak_after', 'cancel_after', 'silent_after', 'polls'):
                name = key
            else:
                out[key] = True
    return out


def xmodem(path, opts, line):
    crc = not opts['checksum']
    ask = NAK if opts['checksum'] else ASK
    got = bytearray()
    expected = 1
    taken = 0
    while True:
        what = take(line, ask, crc, opts['polls'], not taken)
        kind = what[0]
        if kind == 'eot':
            say(ACK)
            with open(path, 'wb') as file:
                file.write(got)
            return 'done', {'bytes': len(got), 'blocks': taken, 'crc': crc}
        if kind in ('eof', 'timeout', 'cancel'):
            return kind, {'bytes': len(got), 'blocks': taken}
        number, data = what[1], what[2]
        if kind == 'bad' or number != expected:
            say(NAK)
            continue
        if opts['nak_after'] == taken + 1:
            opts['nak_after'] = 0  # once
            say(NAK)
            continue
        taken += 1
        if opts['cancel_after'] == taken:
            say(CAN, CAN)
            return 'cancelled by the device', {'bytes': len(got), 'blocks': taken}
        if opts['silent_after'] == taken:
            return 'went silent', {'bytes': len(got), 'blocks': taken}
        got += data
        say(ACK)
        expected = (expected + 1) % 256


def ymodem(path, opts, line):
    what = take(line, ASK, True, opts['polls'], True)
    if what[0] != 'block':
        return 'no header came', {}
    header = bytes(what[2])
    name, _, after = header.partition(b'\0')
    size = int(after.split()[0]) if after.split() else 0
    say(ACK, ASK)
    got = bytearray()
    expected = 1
    taken = 0
    while len(got) < size:
        what = take(line, ASK, True, opts['polls'], False)
        kind = what[0]
        if kind == 'eot':
            break  # shorter than announced
        if kind in ('eof', 'timeout', 'cancel'):
            return kind, {'bytes': len(got), 'blocks': taken, 'name': name.decode(), 'size': size}
        number, data = what[1], what[2]
        if kind == 'bad' or number != expected:
            say(NAK)
            continue
        if opts['nak_after'] == taken + 1:
            opts['nak_after'] = 0  # once
            say(NAK)
            continue
        taken += 1
        if opts['cancel_after'] == taken:
            say(CAN, CAN)
            return 'cancelled by the device', {'bytes': len(got), 'blocks': taken, 'name': name.decode(), 'size': size}
        if opts['silent_after'] == taken:
            return 'went silent', {'bytes': len(got), 'blocks': taken, 'name': name.decode(), 'size': size}
        got += data
        say(ACK)
        expected = (expected + 1) % 256
    with open(path, 'wb') as file:
        file.write(got[:size])
    facts = {'bytes': min(len(got), size), 'blocks': taken, 'name': name.decode(), 'size': size}
    if opts['stop_at_length']:
        return 'done, then silent', facts
    # U-Boot's end: the first EOT is answered with NAK to have it said again, the second with ACK,
    # and then it asks whether another file follows. A header naming none says no.
    if take(line, ASK, True, opts['polls'], False)[0] != 'eot':
        return 'expected EOT', facts
    say(NAK)
    if take(line, ASK, True, opts['polls'], False)[0] != 'eot':
        return 'expected EOT again', facts
    say(ACK, ASK)
    last = take(line, ASK, True, opts['polls'], False)
    if last[0] != 'block' or last[1] != 0 or last[2].split(b'\0')[0]:
        return 'expected the header that names no file', facts
    say(ACK)
    return 'done', facts


def main():
    argv = sys.argv[1:]
    protocol, path = argv[0], argv[1]
    opts = options(argv[2:])
    if opts['banner']:
        # as U-Boot says it, then more that would read as asking were a 'C' taken for the question
        say(b'## Ready for binary (' + protocol.encode() + b') download to 0x47800000 at 115200 bps...\r\n')
        say(b'Using CRC checks; Continue means go on\r\n')
    result, facts = (xmodem if protocol == 'xmodem' else ymodem)(path, opts, Line())
    sys.stderr.write(json.dumps({'result': result, **facts}) + '\n')
    sys.stderr.flush()
    # the thread reading the line is still held by it: the interpreter cannot be shut down with it
    sys.stdout.buffer.flush()
    os._exit(0)


if __name__ == '__main__':
    main()
