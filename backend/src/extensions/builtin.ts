import type { BackendExtension } from './types.ts'

export const builtinExtension: BackendExtension = {
  name: 'builtin-tenders',
  register(host) {
    host.addTender({
      id: 'cash',
      labelEn: 'Cash',
      labelKm: 'សាច់ប្រាក់',
      permission: 'tender.cash',
      fields: [
        { name: 'amount', type: 'money', labelEn: 'Tendered', labelKm: 'ប្រាក់ទទួល' },
        { name: 'currency', type: 'select', labelEn: 'Currency', labelKm: 'រូបិយប័ណ្ណ', options: ['USD', 'KHR'] }
      ],
      capture: (service, input) => service.payCash(input.amount, input.currency === 'KHR' ? 'KHR' : 'USD', input.idempotencyKey)
    })
    host.addTender({
      id: 'card-manual',
      labelEn: 'Card slip',
      labelKm: 'កាតដោយដៃ',
      permission: 'tender.card_manual',
      fields: [
        { name: 'amount', type: 'money', labelEn: 'Amount USD', labelKm: 'ចំនួន USD' },
        { name: 'brand', type: 'select', labelEn: 'Brand', labelKm: 'ប្រភេទកាត', options: ['VISA', 'MASTERCARD', 'UNIONPAY', 'JCB', 'ABA'] },
        { name: 'rrn', type: 'text', labelEn: 'RRN', labelKm: 'RRN' },
        { name: 'auth', type: 'text', labelEn: 'Auth code', labelKm: 'លេខអនុម័ត' }
      ],
      capture: (service, input) =>
        service.payCardManual({
          amount: input.amount,
          rrn: input.rrn,
          auth: input.auth,
          brand: input.brand || 'CARD',
          idempotencyKey: input.idempotencyKey
        })
    })
    host.addTender({
      id: 'card-edc',
      labelEn: 'Card terminal',
      labelKm: 'ម៉ាស៊ីនកាត',
      permission: 'tender.card_edc',
      fields: [{ name: 'amount', type: 'money', labelEn: 'Amount USD', labelKm: 'ចំនួន USD' }],
      capture: (service, input) => service.payCardEdc({ amount: input.amount, idempotencyKey: input.idempotencyKey })
    })
    host.addTender({
      id: 'khqr',
      labelEn: 'KHQR',
      labelKm: 'KHQR',
      permission: 'tender.khqr',
      fields: [],
      capture: (service, input) => service.startKhqr(input.idempotencyKey)
    })
  }
}
