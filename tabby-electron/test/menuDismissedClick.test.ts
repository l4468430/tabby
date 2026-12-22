import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CLOSED_JUST_NOW_MS, MenuDismissedClick, type PagePoint } from '../src/services/menuDismissedClick.ts'

const at = (x: number): PagePoint => ({ clientX: x, clientY: 100 })

/** A clock begun at zero and moved on by hand */
function clock (): { now: () => number, advance: (ms: number) => void } {
    let time = 0
    return { now: () => time, advance: ms => { time += ms } }
}

/** The knower with its clock, and where it said the dismissed clicks ended */
function knower (): { click: MenuDismissedClick, time: ReturnType<typeof clock>, said: PagePoint[] } {
    const time = clock()
    const said: PagePoint[] = []
    return { click: new MenuDismissedClick(point => said.push(point), time.now), time, said }
}

describe('MenuDismissedClick', () => {
    it('says nothing of a release that a press in the page began, menu or no menu', () => {
        const { click, time, said } = knower()
        click.press()
        click.release(at(10))
        click.menuOpened()
        click.menuClosed()
        time.advance(100)
        click.press()
        click.release(at(20))
        assert.deepEqual(said, [])
    })

    it('says where the right button came up, begun by no press, once a menu was closed just before', () => {
        const { click, time, said } = knower()
        click.press()
        click.release(at(10))
        click.menuOpened()
        click.menuClosed()
        time.advance(100)
        click.release(at(200))
        assert.deepEqual(said, [at(200)])
    })

    it('says it once for a menu closed: the release of the click that comes of it begins nothing', () => {
        const { click, time, said } = knower()
        click.menuOpened()
        click.menuClosed()
        click.release(at(200))
        // the click made there: its press is seen, its menu opens, its release may be taken by that menu
        click.press()
        click.menuOpened()
        click.release(at(200))
        time.advance(20)
        click.release(at(200))
        assert.deepEqual(said, [at(200)])
    })

    it('says nothing where no menu was closed just before', () => {
        const { click, time, said } = knower()
        click.release(at(10))
        time.advance(1000)
        click.release(at(20))
        assert.deepEqual(said, [])

        // closed longer ago than a click lasts
        click.menuOpened()
        click.menuClosed()
        time.advance(CLOSED_JUST_NOW_MS + 1)
        click.release(at(30))
        assert.deepEqual(said, [])
    })

    it('says it as long after the closing as a click lasts at most', () => {
        const { click, time, said } = knower()
        click.menuOpened()
        click.menuClosed()
        time.advance(CLOSED_JUST_NOW_MS)
        click.release(at(40))
        assert.deepEqual(said, [at(40)])
    })

    it('takes the release of the click that opened a menu for no dismissed click, wherever it comes', () => {
        const { click, time, said } = knower()
        click.press()
        click.menuOpened()
        // late: after the menu was opened, before it is closed
        click.release(at(10))
        click.menuClosed()
        time.advance(100)
        assert.deepEqual(said, [])

        // the next click, made elsewhere while that menu is open, closes it: said where it ends
        click.release(at(50))
        assert.deepEqual(said, [at(50)])
    })

    it('forgets a menu closed once another is opened', () => {
        const { click, said } = knower()
        click.menuOpened()
        click.menuClosed()
        click.menuOpened()
        click.release(at(60))
        assert.deepEqual(said, [])
    })

    it('is told of a menu closed with no click following: says nothing', () => {
        const { click, time, said } = knower()
        click.menuOpened()
        click.menuClosed()
        time.advance(2000)
        click.menuClosed()
        assert.deepEqual(said, [])
    })
})
