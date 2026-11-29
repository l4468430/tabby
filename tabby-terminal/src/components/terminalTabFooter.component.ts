import { Component, ComponentFactoryResolver, Inject, Injector, Input, OnDestroy, Optional, ViewChild, ViewContainerRef } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { TerminalTabFooterContent, TerminalTabFooterProvider } from '../api/footerProvider'

/** @hidden */
@Component({
    selector: 'terminal-tab-footer',
    template: '<ng-template #placeholder></ng-template>',
    styles: [`
        :host {
            display: block;
            flex: none;
        }
    `],
})
export class TerminalTabFooterComponent implements OnDestroy {
    @Input() tab: BaseTerminalTabComponent<any>
    @ViewChild('placeholder', { read: ViewContainerRef }) placeholder: ViewContainerRef

    private destroyed = false

    constructor (
        private componentFactoryResolver: ComponentFactoryResolver,
        private injector: Injector,
        private config: ConfigService,
        @Optional() @Inject(TerminalTabFooterProvider) private providers: TerminalTabFooterProvider[]|null,
    ) { }

    ngAfterViewInit (): void {
        // run after the change detection finishes
        setImmediate(() => {
            if (this.destroyed) {
                return
            }
            const providers = (this.config.enabledServices(this.providers ?? []) as TerminalTabFooterProvider[])
                .sort((a, b) => a.weight - b.weight)
            for (const provider of providers) {
                const componentFactory = this.componentFactoryResolver.resolveComponentFactory(provider.getComponentType())
                const componentRef = componentFactory.create(this.injector)
                ;(componentRef.instance as TerminalTabFooterContent).tab = this.tab
                this.placeholder.insert(componentRef.hostView)
            }
        })
    }

    ngOnDestroy (): void {
        this.destroyed = true
    }
}
