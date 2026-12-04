import { ApplicationRef, ComponentFactoryResolver, ComponentRef, Injectable, Injector, OnDestroy } from '@angular/core'
import { Subscription } from 'rxjs'

import { SessionToolsService } from '../sessionTools.service'
import { QuickCommandsPanelComponent } from './quickCommandsPanel.component'

/**
 * Owns the single floating / right-dockable Quick Commands panel attached to the application DOM.
 */
@Injectable()
export class QuickCommandsPanelService implements OnDestroy {
    private ref: ComponentRef<QuickCommandsPanelComponent> | null = null
    private subscription: Subscription

    constructor (
        private appRef: ApplicationRef,
        private componentFactoryResolver: ComponentFactoryResolver,
        private injector: Injector,
        tools: SessionToolsService,
    ) {
        this.subscription = tools.quickCommandsRequested$.subscribe(() => this.openOrFocus())
    }

    /** Shows the panel, or puts it away when it is showing */
    toggle (): void {
        this.ensureMounted().toggle()
    }

    /** Shows the panel, or brings the search box of the showing one to the front */
    openOrFocus (): void {
        this.ensureMounted().openOrFocus()
    }

    private ensureMounted (): QuickCommandsPanelComponent {
        if (!this.ref) {
            const factory = this.componentFactoryResolver.resolveComponentFactory(QuickCommandsPanelComponent)
            const ref = factory.create(this.injector)
            this.appRef.attachView(ref.hostView)
            document.body.appendChild(ref.location.nativeElement as HTMLElement)
            ref.changeDetectorRef.detectChanges()
            this.ref = ref
        }
        return this.ref.instance
    }

    ngOnDestroy (): void {
        this.subscription.unsubscribe()
        if (this.ref) {
            this.appRef.detachView(this.ref.hostView)
            this.ref.destroy()
            this.ref = null
        }
    }
}
