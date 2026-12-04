import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { QuickCommand } from '../src/api'
// The panel is an Angular component; its decorators are the framework's own, which loads here as it
// is. A panel is driven through its methods, with a fake service behind it.
import { QuickCommandsPanelComponent } from '../src/quick/quickCommandsPanel.component'

// what the panel touches of the window and the document around it
const globals = globalThis as Record<string, unknown>
globals.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    localStorage: { getItem: () => null, setItem: () => undefined },
}
globals.document = { querySelector: () => null }

const command = (overrides: Partial<QuickCommand> = {}): QuickCommand => ({ name: 'ls', command: 'ls -la', addNewLine: true, ...overrides })

/** The service behind the panel, as far as running and deleting quick commands go: it notes what it is asked, and does what the asking dialog is told to answer */
class FakeTools {
    commands: QuickCommand[] = []
    deletedOne: QuickCommand[] = []
    deletedMany: QuickCommand[][] = []
    ran: QuickCommand[] = []
    /** What the asking dialog answers: 0 deletes, 1 keeps */
    answer = 0

    quickCommands (): QuickCommand[] { return this.commands }
    quickCommandsFor (): QuickCommand[] { return this.commands }
    getFocusedTerminalTab (): unknown { return null }
    async sendQuickCommand (quickCommand: QuickCommand): Promise<void> { this.ran.push(quickCommand) }
    showQuickCommandMenu (): void { }
    async deleteQuickCommandAsked (_tab: unknown, quickCommand: QuickCommand): Promise<void> {
        if (this.answer === 0) {
            this.takeOut([quickCommand])
            this.deletedOne.push(quickCommand)
        }
    }
    async deleteQuickCommandsAsked (_tab: unknown, quickCommands: QuickCommand[]): Promise<number> {
        this.deletedMany.push(quickCommands)
        return this.answer === 0 ? this.takeOut(quickCommands) : 0
    }
    private takeOut (quickCommands: QuickCommand[]): number {
        const gone = new Set(quickCommands)
        const before = this.commands.length
        this.commands = this.commands.filter(x => !gone.has(x))
        return before - this.commands.length
    }
}

type Panel = QuickCommandsPanelComponent

const pressed = (name: string): { key: string, isComposing: boolean, preventDefault: () => void } =>
    ({ key: name, isComposing: false, preventDefault: () => undefined })

function panelWith (commands: QuickCommand[]): { panel: Panel, tools: FakeTools } {
    const tools = new FakeTools()
    tools.commands = [...commands]
    const panel: Panel = new QuickCommandsPanelComponent(
        { nativeElement: null } as never,
        tools as never,
        {} as never,
        {} as never,
        { detectChanges: () => undefined } as never,
        { run: (fn: () => void) => fn() } as never,
    )
    return { panel, tools }
}

const names = (commands: QuickCommand[]): string[] => commands.map(x => x.name)

test('a click on a row runs the quick command, and picks out nothing', async () => {
    const a = command({ name: 'a' })
    const { panel, tools } = await panelWith([a])
    panel.itemClicked(a)
    assert.deepEqual(names(tools.ran), ['a'])
    assert.equal(panel.selecting, false)
    assert.equal(panel.selectedCount, 0)
})

test('quick commands are picked out for a deletion together by a click, which unpicks them the next time; the count is of every one picked out, shown by the filter or not', async () => {
    const a = command({ name: 'wifi status' })
    const b = command({ name: 'disk usage' })
    const { panel, tools } = await panelWith([a, b])
    panel.startSelecting()
    assert.equal(panel.selecting, true)
    panel.itemClicked(a)
    panel.itemClicked(b)
    assert.equal(panel.selectedCount, 2)
    assert.equal(panel.isSelected(a), true)
    // nothing runs meanwhile
    assert.deepEqual(tools.ran, [])
    // a click again unpicks
    panel.itemClicked(b)
    assert.equal(panel.selectedCount, 1)
    panel.itemClicked(b)
    // the filter shows one of the two: both stay picked out, and the count says so
    panel.filter = 'disk'
    panel.onFilterChange()
    assert.deepEqual(names(panel.filteredCommands), ['disk usage'])
    assert.equal(panel.selectedCount, 2)
    assert.equal(panel.allShownSelected, true)
})

test('with no quick command to pick out, there is no picking out to start', async () => {
    const { panel } = await panelWith([])
    panel.startSelecting()
    assert.equal(panel.selecting, false)
})

test('"select all" goes over the rows the filter shows, and the next click on it unpicks those alone, leaving what is picked out beside them', async () => {
    const wifi1 = command({ name: 'wifi 1' })
    const wifi2 = command({ name: 'wifi 2' })
    const disk = command({ name: 'disk' })
    const { panel } = await panelWith([wifi1, wifi2, disk])
    panel.startSelecting()
    panel.filter = 'wifi'
    panel.onFilterChange()
    panel.toggleSelectAll()
    assert.equal(panel.allShownSelected, true)
    assert.equal(panel.selectedCount, 2)
    // the filter gone, the third shows and is not picked out; all of the list is not picked out
    panel.filter = ''
    panel.onFilterChange()
    assert.equal(panel.allShownSelected, false)
    assert.equal(panel.isSelected(disk), false)
    // back to the two, unpicked by "select all" again
    panel.filter = 'wifi'
    panel.onFilterChange()
    panel.toggleSelectAll()
    assert.equal(panel.selectedCount, 0)
    // and one picked out beside them is left alone by it
    panel.itemClicked(disk)
    panel.toggleSelectAll()
    assert.equal(panel.selectedCount, 3)
    panel.toggleSelectAll()
    assert.deepEqual(names(panel.selectedCommands), ['disk'])
})

test('what is picked out is deleted together after one asking, every one of it, and the picking ends with it', async () => {
    const a = command({ name: 'a' })
    const b = command({ name: 'b' })
    const c = command({ name: 'c' })
    const { panel, tools } = await panelWith([a, b, c])
    panel.startSelecting()
    panel.itemClicked(a)
    panel.itemClicked(c)
    panel.filter = 'c'
    panel.onFilterChange()
    await panel.deleteSelected()
    // asked once, over both, the one the filter hides too
    assert.equal(tools.deletedMany.length, 1)
    assert.deepEqual(names(tools.deletedMany[0]), ['a', 'c'])
    assert.deepEqual(names(tools.commands), ['b'])
    // the picking is over, and nothing is picked out
    assert.equal(panel.selecting, false)
    assert.equal(panel.selectedCount, 0)
})

test('nothing being picked out, the asking is not even made', async () => {
    const { panel, tools } = await panelWith([command({ name: 'a' })])
    panel.startSelecting()
    await panel.deleteSelected()
    assert.equal(tools.deletedMany.length, 0)
    assert.equal(panel.selecting, true)
})

test('kept by the asking dialog, what is picked out stays picked out and the picking goes on', async () => {
    const a = command({ name: 'a' })
    const { panel, tools } = await panelWith([a, command({ name: 'b' })])
    panel.startSelecting()
    panel.itemClicked(a)
    tools.answer = 1
    await panel.deleteSelected()
    assert.equal(tools.deletedMany.length, 1)
    assert.deepEqual(names(tools.commands), ['a', 'b'])
    assert.equal(panel.selecting, true)
    assert.equal(panel.selectedCount, 1)
})

test('"cancel" ends the picking with nothing deleted, and nothing picked out left', async () => {
    const { panel, tools } = await panelWith([command({ name: 'a' })])
    panel.startSelecting()
    panel.itemClicked(panel.allCommands[0])
    panel.stopSelecting()
    assert.equal(panel.selecting, false)
    assert.equal(panel.selectedCount, 0)
    assert.deepEqual(names(tools.commands), ['a'])
})

test('a quick command is deleted from its row by an asking of its own, and the last one gone ends the picking', async () => {
    const a = command({ name: 'a' })
    const { panel, tools } = await panelWith([a])
    // kept by the dialog
    tools.answer = 1
    await panel.deleteOne(a)
    assert.deepEqual(names(tools.commands), ['a'])
    // deleted
    tools.answer = 0
    panel.startSelecting()
    panel.itemClicked(a)
    await panel.deleteOne(a)
    assert.deepEqual(names(tools.commands), [])
    assert.equal(panel.selecting, false)
    assert.equal(panel.selectedCount, 0)
    // the row the keyboard is on stays on a command
    assert.equal(panel.selectedIndex, 0)
})

test('the keyboard while picking out: Enter picks the row out, Delete deletes what is picked out unless the box has text to edit, and Escape leaves the filter before the picking', async () => {
    const a = command({ name: 'a' })
    const b = command({ name: 'b' })
    const { panel, tools } = await panelWith([a, b])
    panel.startSelecting()
    // Enter picks out the row the keyboard is on, and runs nothing
    panel.onSearchKeydown(pressed('Enter'))
    assert.deepEqual(names(panel.selectedCommands), ['a'])
    assert.deepEqual(tools.ran, [])
    panel.onSearchKeydown(pressed('ArrowDown'))
    panel.onSearchKeydown(pressed('Enter'))
    assert.equal(panel.selectedCount, 2)
    // Delete with text in the box edits the text: nothing is deleted
    panel.filter = 'a'
    panel.onFilterChange()
    panel.onSearchKeydown(pressed('Delete'))
    assert.equal(tools.deletedMany.length, 0)
    // Escape clears the filter first, and leaves the picking the next time
    panel.onSearchKeydown(pressed('Escape'))
    assert.equal(panel.filter, '')
    assert.equal(panel.selecting, true)
    assert.equal(panel.selectedCount, 2)
    panel.onSearchKeydown(pressed('Escape'))
    assert.equal(panel.selecting, false)
    assert.equal(panel.selectedCount, 0)
    // Delete in an empty box deletes what is picked out, after the asking; the keyboard is still on the row it was
    panel.startSelecting()
    assert.equal(panel.selectedIndex, 1)
    panel.onSearchKeydown(pressed('Enter'))
    panel.onSearchKeydown(pressed('Delete'))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(tools.deletedMany.length, 1)
    assert.deepEqual(names(tools.commands), ['a'])
    assert.equal(panel.selecting, false)
})

test('the keyboard otherwise: the arrows choose the row and Enter runs it; Escape blurs an empty box, or clears a filter', async () => {
    const { panel, tools } = await panelWith([command({ name: 'a' }), command({ name: 'b' })])
    panel.onSearchKeydown(pressed('ArrowDown'))
    panel.onSearchKeydown(pressed('Enter'))
    assert.deepEqual(names(tools.ran), ['b'])
    assert.equal(panel.selecting, false)
    panel.filter = 'zzz'
    panel.onFilterChange()
    panel.onSearchKeydown(pressed('Escape'))
    assert.equal(panel.filter, '')
    // what was typed is being composed: no key is taken
    const composing = { ...pressed('Enter'), isComposing: true }
    panel.onSearchKeydown(composing)
    assert.deepEqual(names(tools.ran), ['b'])
})
