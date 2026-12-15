
import { Injectable } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'

import { SelectorModalComponent } from '../components/selectorModal.component'
import { SelectorOption } from '../api/selector'

@Injectable({ providedIn: 'root' })
export class SelectorService {
    private current: NgbModalRef|null = null

    get active (): boolean {
        return !!this.current
    }

    /** @hidden */
    private constructor (
        private ngbModal: NgbModal,
    ) { }

    show <T> (name: string, options: SelectorOption<T>[]): Promise<T> {
        const modal = this.ngbModal.open(SelectorModalComponent)
        this.current = modal
        const clearCurrent = () => {
            if (this.current === modal) {
                this.current = null
            }
        }
        modal.result.then(clearCurrent, clearCurrent)
        const instance: SelectorModalComponent<T> = modal.componentInstance
        instance.name = name
        instance.options = options
        return modal.result as Promise<T>
    }

    /**
     * Replaces what a list opened by `show` offers while it is open - for a list that follows what
     * it lists, as one of serial ports follows the devices plugged in and out. `opened` is the
     * promise `show` gave for that list. Nothing is done once the list is closed, or when another
     * list has taken its place.
     */
    setOptions<T> (opened: Promise<T>, options: SelectorOption<T>[]): void {
        const modal = this.current
        if (!modal || modal.result !== opened) {
            return
        }
        modal.componentInstance.setOptions(options)
    }
}
