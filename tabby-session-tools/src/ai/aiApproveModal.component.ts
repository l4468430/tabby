import { Component, ElementRef, Input, OnDestroy, OnInit, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

/** Auto-denies unattended AI approval requests after 60 seconds */
const APPROVAL_TIMEOUT_MS = 60_000

/** Asks the user to approve or deny a command that an AI MCP client wants to run in a terminal */
@Component({
    templateUrl: './aiApproveModal.component.pug',
})
export class AiApproveModalComponent implements OnInit, OnDestroy {
    @Input() sessionName = ''
    @Input() toolName = 'run_command'
    @Input() command = ''
    @Input() highRisk = false
    @Input() riskReason = ''

    @ViewChild('denyBtn') denyBtn?: ElementRef<HTMLButtonElement>

    private timeoutTimer: ReturnType<typeof setTimeout> | null = null

    constructor (private modal: NgbActiveModal) { }

    ngOnInit (): void {
        setTimeout(() => {
            this.denyBtn?.nativeElement.focus()
        })
        this.timeoutTimer = setTimeout(() => {
            this.deny()
        }, APPROVAL_TIMEOUT_MS)
    }

    ngOnDestroy (): void {
        if (this.timeoutTimer) {
            clearTimeout(this.timeoutTimer)
            this.timeoutTimer = null
        }
    }

    allow (): void {
        this.modal.close(true)
    }

    deny (): void {
        this.modal.close(false)
    }
}
