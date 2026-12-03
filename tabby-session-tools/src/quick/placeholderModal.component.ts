import { Component, ElementRef, Input, OnInit, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

export interface PlaceholderModalResult {
    value: string
    remember: boolean
}

/** Asks for a quick command placeholder value with an explicit label and a remember toggle */
@Component({
    templateUrl: './placeholderModal.component.pug',
})
export class PlaceholderModalComponent implements OnInit {
    @Input() prompt = ''
    @Input() value = ''
    @Input() remember = true

    @ViewChild('valueInput') valueInput?: ElementRef<HTMLInputElement>

    constructor (private modal: NgbActiveModal) { }

    ngOnInit (): void {
        setTimeout(() => {
            const el = this.valueInput?.nativeElement
            if (el) {
                el.focus()
                el.select()
            }
        })
    }

    onKeydown (event: KeyboardEvent): void {
        if (event.isComposing) {
            return
        }
        if (event.key === 'Enter') {
            event.preventDefault()
            this.ok()
        } else if (event.key === 'Escape') {
            event.preventDefault()
            this.cancel()
        }
    }

    ok (): void {
        this.modal.close({
            value: this.value,
            remember: this.remember,
        } as PlaceholderModalResult)
    }

    cancel (): void {
        this.modal.close(null)
    }
}
