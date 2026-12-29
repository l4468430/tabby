# End-to-end checks

These check the app as a user sees it. Each suite starts the app once, with a profile of its own and its window kept out of sight (a corner of one pixel until its page is up, then off the screen; the `tab-recovery` suite starts it twice in the same profile, for what a tab keeps across that), and drives it with real mouse clicks and real keystrokes, sent through the DevTools protocol. It reads what the app shows and what it holds, and says `PASS` or `FAIL` for each thing checked.

They were written for what this fork adds to Tabby: the session tools (the compose bar, quick commands, logging and its viewer, output triggers, the AI terminal bridge with its MCP server), the serial plugin (with its lists of the ports following the devices as they are plugged in and out, and a port shared over the network or used from another machine, as RFC 2217 says), the find dialog (also on a stream with no line end in it, found more times than are kept, while output keeps coming in), scrolling back to read under output, clearing the terminal from its menu, the menus of a tab and of its terminal asked for at once on a right click, a right click on another tab while a menu is open opening that tab's menu, the history of a tab kept across the app being started again, the status bar, the search of the settings, and the Chinese catalogs.

The user's own instance is not touched: another profile, another folder, ports of their own, and the session logs of an instance in a folder of its profile (`logs` under it), not among the user's own logs in the Documents folder. A serial port another program has open gives way to the next one, and with no serial port to use the serial suites say `SKIP` and pass.

## What it takes

- The app built in this checkout: `npm run build` (or the webpack build of the plugins a suite goes through). The suites talk to the app's own code and templates, not to a packaged one. A run says at its start which bundles are older than the newest of their sources, and ends with the code 1 for them: what it tried is then not what is in the sources. Build the plugin again; a file only written again with nothing changed in it is taken so too, and the build leaves its bundle as it was.
- Node 22 or newer: the suites use `fetch` and `WebSocket` as Node gives them.
- Windows. The serial suites need COM ports, and some checks read a `cmd` prompt. On another system the suites that do not say `SKIP` may fail for what the shell does differently.
- One run at a time: two would start their instances on the same ports.

## Running

```
npm run e2e                      # every suite, each in an instance of its own
npm run e2e -- serial find       # the suites whose names begin so
npm run e2e -- --list            # the names, with what each suite checks
```

A whole run takes about eighteen minutes. It ends with one line per run, the skipped ones with why, and the failing checks with what was found. The profiles, the screenshots (`shots/<run>/*.png`) and the full logs (`logs/<run>.log`) of a run are kept together in a folder under the system's temporary one; its path is printed at the end. The exit code is 0 when nothing failed, 1 otherwise.

One suite by hand, in an instance kept where you say:

```
node e2e/run.mjs 9333 C:/tmp/e2e-profile C:/tmp/e2e-shots e2e/suites/find-dialog.e2e.mjs
```

## The packaged app

The suites run against the development build. What an installer installs is another build: minified, and without what the suites lean on (`ng`, and the way to its window through the debug port). It has a check of its own, which reads only what the interface shows:

```
build-release.bat          # or the steps of HACKING.md, "Building an installer"
npm run e2e:packaged
```

It starts `dist/win-unpacked/Tabby.exe` with a profile of its own, takes its window off the screen through the app's own remote module, and checks that it comes up in the system's language, that a command typed for real runs and is found by the find dialog, that a serial port opens through the picker (the first of those the picker lists that will open), and that the MCP server of the bridge is up from a cold start and answers over HTTP. Without a serial port it says `SKIP`. It takes under a minute, and the exit code is 0 when nothing failed.

### What can be set

| Variable | What it does |
|---|---|
| `TABBY_TEST_LANG` | The language of the interface, `zh-CN` by default. The `language` suite is run once without it, for the system's own language, and once with `en-US`. |
| `TABBY_TEST_CDP_PORT` | The first of the ports the instances are listened to on, 9333 by default; each run takes the next one. A port that answers already is refused, not used. |
| `TABBY_TEST_MCP_PORT`, `TABBY_TEST_COLD_PORT`, `TABBY_TEST_AUDIT_PORT` | The ports the AI terminal bridge is asked on: 18442, 18431 and 18429 by default. |
| `TABBY_TEST_TELNET_PORT` | The port of the telnet server the `tab-recovery` suite starts for its tab, on 127.0.0.1: 18599 by default. Something else on it has that run skipped. |
| `TABBY_TEST_SERIAL_SKIP` | Serial ports not to use, comma-separated (`COM11,COM12`): those another program has open. |
| `TABBY_TEST_SERIAL_BUSY` | A serial port another program has open (`COM11`), for the message for a port in use. Without it that message is read off a port the run itself holds. |
| `TABBY_TEST_SERIAL_CONTROL_PORT` | The port whose DTR and RTS lines the `bridge-serial` suite sets, and on which it holds Break: `COM1` by default, the port of the motherboard, to which usually nothing is wired. A line that drops may reset a device, so it is not one of the adapter ports. A port named in `TABBY_TEST_SERIAL_SKIP` is never used. |
| `TABBY_SYSTEM_LANG` | What to expect of the `language` suite and of `e2e:packaged` when no language is chosen, instead of the language Node reads off the system. |
| `TABBY_TEST_SHARE_PORT` | The port the `serial-share` suite shares a COM port on, between its two instances: 18597 by default, on 127.0.0.1 only. |
| `TABBY_TEST_PEER_PORT` | The debug port of the second instance the `serial-share` suite starts, in a profile of its own next to the first one's: the port of the run and 500 more by default. |
| `TABBY_TEST_PACKAGED_PORT` | The port the bridge is asked on in `e2e:packaged`: 18444 by default. |
| `TABBY_TEST_PACKAGED_CDP_PORT` | The port `e2e:packaged` listens to the packaged app on: 9395 by default. |
| `TABBY_TEST_SSH_SILENT_PORT` | The port the `password-eye` suite listens on itself and says nothing from, on 127.0.0.1 only: the SSH profile of its instance connects there, and stays connecting. 18596 by default. Something else on it has that run skipped. |
| `VERBOSE` | Print what was found for the checks that passed too. |

## What cannot be driven

A context menu and a message box are the system's own windows, which nothing sent through the DevTools protocol reaches. So:

- a suite makes the **right-click that asks for a menu for real**, and takes down what the menu would hold in place of showing it, then sets each entry going as clicking it would. How long after the click the page asked for the menu is read there too, and is what the `menu-at-once` suite checks;
- for what goes on while a menu is open, the `menu-elsewhere` suite lets the app pop the menu up as it does and shows it in the system's place, closing it as a user would have, and sends the click made meanwhile as the page gets it on Linux: the press nowhere, for the menu takes it, and the release where the click was made.
- a suite **sets the answer** a message box gives (Cancel unless it says otherwise), and reads what it asked.

Whether the system's menu itself is drawn right is not checked here.

## Writing a suite

A suite is `e2e/suites/<what>.e2e.mjs`, run as `node <suite> <port> <shotDir>`:

```js
import { connect, sleep } from '../cdp-lib.mjs'

const [port, shotDir] = process.argv.slice(2)
const page = await connect(port)

let failures = 0
const expect = (label, actual, ok) => {
  const passed = typeof ok === 'function' ? ok(actual) : JSON.stringify(actual) === JSON.stringify(ok)
  if (!passed) failures++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`)
  if (!passed || process.env.VERBOSE) console.log(`        ${typeof actual === 'string' ? actual : JSON.stringify(actual)}`)
}

// a slow start leaves the page without its `ng` for a while: ask until the app is up
for (let i = 0; i < 80; i++) {
  const up = await page.evaluate(`(() => { try { const el = document.querySelector('app-root'); return !!(window.ng && el && ng.getComponent(el)?.ready) } catch { return false } })()`).catch(() => false)
  if (up) break
  await sleep(300)
}
```

Then what the suite checks, and at its end:

```js
await page.shot(`${shotDir}/<name>.png`)
page.close()
console.log(`\ndone: ${failures} failed`)
process.exitCode = failures ? 1 : 0
```

- Print one `PASS` or `FAIL` line per check, with what was found under a failing one. `e2e/regress.mjs` counts them, and the `PAGE-ERROR` lines too: what the app threw and nothing caught, or what Angular's handler of errors said, while the suite ran. `connect` keeps them and says them as the suite ends, so nothing is to be done for them in the suite; a check that passes while the app throws is no pass.
- Say `SKIP  <why>` and exit with 0 when the machine lacks what the suite takes.
- Give the suite a line in the table of `e2e/regress.mjs`, with the config its instance is to start with. The config may be made for the run (`config: ({ out, key }) => ...`), naming files under the run's folder; and what must stand before the instance starts is put there by `beforeStart ({ out, key })`, as the logs older than the setting keeps that `log-retention` finds removed at the start.
- For what a tab keeps across the app being started again, give the line `env: { TABBY_TEST_LAUNCHES: '2' }`: the app is started twice in the one profile, the suite running in each start and told which by `TABBY_TEST_LAUNCH`. The profile is made anew before the first start only. The first start is ended by the suite itself, as the user ends it: `ng.getComponent(document.querySelector('app-root')).app.closeWindow()`, then waited until the port for the suites no longer answers.
- To read what the app holds, `ng.getComponent(element)` gives the component of an element (`ng.getComponent(document.querySelector('app-root')).config`, `...app`, and so on down).
- Code run through `page.evaluate` is outside Angular's zone: nothing is redrawn because of it. What a user does with a real click or a key is. After a change made from `page.evaluate`, make a real click before reading what is shown.
- A tab is not there when what opened it returns: the button of the toolbar does not wait for the tab it opens, and a tab is in front a moment before anything in it has the focus, when `activeTab.getFocusedTab()` is null. Wait for the tab itself: one more in `app.tabs` than there were, and the one in front with its session open and its frontend. That the tab in front has its session open says nothing: the one that was in front before has its open all the same.
- A click is sent as the mouse moving to the middle of the element and the button going down and up (`Input.dispatchMouseEvent`); a key as `Input.dispatchKeyEvent` going down and up, and a key that types with what it types in the going down (`keyDown` with `text`), as a key pressed for real is. Sent apart, a list that the key closes gives the focus back to what had it before in between, and what the key types lands there: on the button that opened the list, it opened the list again. Pick the element by what it shows, in the language of the interface or in either language, not by its place.
- `e2e/cdp-lib.mjs` has `prepare(page)`, which opens a terminal tab and waits until its session is up, if none is; `type`, `enter` and `focusTerminal`; `TAB`, an expression for the terminal tab a compose bar is shown for; and `closeTab(page, title)`, which closes the tab whose header is named so with a real click on the close button of its header. A tab the app is asked to close through its own `closeTab` has to be among the app's own tabs, which a tab inside a split is not: so asked, nothing is closed.
- To tell a tab left behind from one let go of, the `tab-memory` suite asks the page what it holds once the garbage is collected (`HeapProfiler.collectGarbage`, then `Runtime.getHeapUsage` and `Memory.getDOMCounters`). The first tabs opened warm the caches of the page, and a few of the nodes of the last tab closed wait for the page's own collecting: what is kept is read over the batches after the first, and a little is allowed.
- A suite may start what it needs for itself, listening on 127.0.0.1 only. `e2e/telnet-echo-server.mjs` and `e2e/rfc2217-echo-server.mjs` are servers of the suite's own, the second written from the RFC alone, as this machine has no serial server to test against. The `serial-share` suite starts a second instance of the app with `e2e/run.mjs`, in a profile next to its own, and the two are told what to do through files in a folder both read, as they cannot talk to each other. What those print comes out with the run's own output, and is counted with it.
- A field shown as typed where it hid what was typed is read by its `type`, and by the caret: the kind of a field changed, its selection is lost, so type a character after the eye was clicked and see where it lands. A tip bound as `this ? "that" : "the other"|translate` is translated in the one case only: the question is put in brackets, before the pipe.
- No SSH server is on this machine to ask for a password. The `password-eye` suite listens and says nothing, and an SSH tab that connects there stays connecting; the suite then puts a question on the tab as the handler of its session's questions does, and the tab shows the panel. The question is the suite's own: the panel, and what it does with what is typed, are the app's.
- A password the app keeps goes into the keychain of the machine, under the name of the connection: no folder of the instance, and still there once the instance is gone. A suite stands in for what keeps it, as `password-eye` does for the passwords of SSH profiles, reached through the editor of a profile, and reads what the stand-in was asked to keep.

## The pictures of the README

`node e2e/readme-shots.mjs` takes the pictures under `docs/fork/`: one instance per language, `zh-CN` and `en-US`, each started by `e2e/run.mjs` off the screen with a config that has what the pictures show. What is typed is typed for real, and what a device prints is sample text, let into a serial session on `COM1`. The exit code is 0 when every picture was taken. `SHOTS_LANG` names one language only, and `SHOTS_ONLY` the pictures, apart by commas, that are put under `docs/fork/`. The bridge of the instance is on `18423` as it is by default; where that port is in use already, as by the bridge of the user's own Tabby, it goes on another one, and `SHOTS_BRIDGE_PORT` names one.
