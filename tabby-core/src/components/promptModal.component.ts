import { Component, Input, ViewChild, ElementRef } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { keepCaretWhile } from '../utils'

/** @hidden */
@Component({
    templateUrl: './promptModal.component.pug',
})
export class PromptModalComponent {
    @Input() value: string
    @Input() prompt: string|undefined
    @Input() password: boolean
    @Input() remember: boolean
    @Input() showRememberCheckbox: boolean
    @ViewChild('input') input: ElementRef
    /** Whether a password is shown as typed; the dialog opens with it hidden */
    showPassword = false

    constructor (
        private modalInstance: NgbActiveModal,
    ) { }

    ngOnInit (): void {
        setTimeout(() => {
            this.input.nativeElement.focus()
        })
    }

    /** Shows a password as typed, or hides it again; the caret stays where it was, to type on */
    togglePassword (): void {
        keepCaretWhile(this.input.nativeElement, () => {
            this.showPassword = !this.showPassword
        })
    }

    ok (): void {
        this.modalInstance.close({
            value: this.value,
            remember: this.remember,
        })
    }

    cancel (): void {
        this.modalInstance.close(null)
    }
}
