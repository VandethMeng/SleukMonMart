import type { FastifyInstance } from 'fastify'
import type { PosService } from '../service.ts'

export interface TenderField {
  name: string
  type: 'text' | 'money' | 'select'
  labelEn: string
  labelKm: string
  options?: string[]
}

export interface TenderExtension {
  id: string
  labelEn: string
  labelKm: string
  permission: string
  fields: TenderField[]
  capture: (service: PosService, input: Record<string, string>) => Promise<unknown> | unknown
}

export interface PromotionExtension {
  id: string
  noteEn?: string
  noteKm?: string
  apply: (lines: { sku: string; qty: string; extendedUsd: string }[]) => { discountUsd: string; noteEn: string; noteKm: string } | null
}

export interface UiSlot {
  id: string
  slot: 'status' | 'tender' | 'report'
  labelEn: string
  labelKm: string
}

export interface ExtensionHost {
  service: PosService
  app: FastifyInstance
  addTender: (tender: TenderExtension) => void
  addPromotion: (promotion: PromotionExtension) => void
  addUiSlot: (slot: UiSlot) => void
  addRoute: (register: (app: FastifyInstance) => void) => void
}

export interface BackendExtension {
  name: string
  register: (host: ExtensionHost) => void | Promise<void>
}
