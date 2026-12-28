import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance } from 'fastify'
import type { PosService } from '../service.ts'
import type { BackendExtension, PromotionExtension, TenderExtension, UiSlot } from './types.ts'
import { builtinExtension } from './builtin.ts'

export class ExtensionRegistry {
  tenders = new Map<string, TenderExtension>()
  promotions: PromotionExtension[] = []
  uiSlots: UiSlot[] = []
  routeHooks: Array<(app: FastifyInstance) => void> = []

  constructor(private service: PosService) {}

  host(app: FastifyInstance): import('./types.ts').ExtensionHost {
    return {
      service: this.service,
      app,
      addTender: (tender) => this.tenders.set(tender.id, tender),
      addPromotion: (promotion) => {
        this.promotions.push(promotion)
        this.service.promotionPlugins = this.promotions
      },
      addUiSlot: (slot) => this.uiSlots.push(slot),
      addRoute: (register) => this.routeHooks.push(register)
    }
  }

  async load(app: FastifyInstance, extensionsDir: string): Promise<string[]> {
    const loaded: string[] = []
    const host = this.host(app)
    await builtinExtension.register(host)
    loaded.push(builtinExtension.name)
    let files: string[] = []
    try {
      files = await readdir(extensionsDir)
    } catch {
      return loaded
    }
    for (const file of files) {
      if (!file.endsWith('.ts') && !file.endsWith('.js') && !file.endsWith('.mjs')) continue
      if (file.startsWith('_') || file.endsWith('.d.ts')) continue
      const mod = (await import(pathToFileURL(join(extensionsDir, file)).href)) as { default?: BackendExtension }
      if (!mod.default?.register) continue
      await mod.default.register(host)
      loaded.push(mod.default.name)
    }
    return loaded
  }

  catalog() {
    return {
      tenders: [...this.tenders.values()].map(({ capture: _capture, ...rest }) => rest),
      promotions: this.promotions.map((p) => p.id),
      uiSlots: this.uiSlots
    }
  }
}
