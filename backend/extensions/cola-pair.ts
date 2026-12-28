import type { BackendExtension } from '../src/extensions/types.ts'

/** Example extension. Drop another file in this folder to add a promotion, tender, or route. */
const extension: BackendExtension = {
  name: 'cola-pair',
  register(host) {
    host.addPromotion({
      id: 'cola-pair',
      apply(lines) {
        const qty = lines.filter((line) => line.sku === 'COLA-330').reduce((sum, line) => sum + Number(line.qty), 0)
        const pairs = Math.floor(qty / 2)
        if (pairs < 1) return null
        return {
          discountUsd: (pairs * 0.05).toFixed(4),
          noteEn: '2 colas save $0.05',
          noteKm: 'កូកា ២ បញ្ចុះ $0.05'
        }
      }
    })
    host.addUiSlot({
      id: 'cola-pair',
      slot: 'status',
      labelEn: 'Cola pair promo on',
      labelKm: 'ប្រូម៉ូសិនកូកាបើក'
    })
  }
}

export default extension
