import assert from 'node:assert/strict'
import test from 'node:test'
import { formatKhr, grandUsd, khrExactFromUsd, quoteCash, roundKhr100, taxInclusive } from './money.ts'
import Decimal from 'decimal.js'

test('KHR cash rounds remainder 50 up and 49 down', () => {
  assert.equal(roundKhr100(new Decimal(4120)).toFixed(0), '4100')
  assert.equal(roundKhr100(new Decimal(4150)).toFixed(0), '4200')
  assert.equal(roundKhr100(new Decimal(4100)).toFixed(0), '4100')
  assert.equal(roundKhr100(new Decimal(50)).toFixed(0), '100')
  assert.equal(roundKhr100(new Decimal(49)).toFixed(0), '0')
})

test('grand USD rounds half up to cents', () => {
  assert.equal(grandUsd('1.005'), '1.01')
  assert.equal(grandUsd('1.004'), '1.00')
})

test('KHR due is one conversion of the USD total', () => {
  assert.equal(khrExactFromUsd('1.00', '4100'), '4100')
  assert.equal(khrExactFromUsd('1.01', '4100'), '4141')
})

test('USD cash does not apply riel rounding', () => {
  const q = quoteCash('1.0100', '2', 'USD', '4100')
  assert.equal(q.completes, true)
  assert.equal(q.appliedUsd, '1.0100')
  assert.equal(q.changeCurrency, 'USD')
  assert.equal(q.roundingVarianceKhr, '0.0000')
  assert.equal(q.change, '0.9900')
})

test('KHR tender below the rounded due stays partial', () => {
  const q = quoteCash('1.0100', '4099', 'KHR', '4100')
  assert.equal(q.completes, false)
  assert.equal(q.dueKhrCash, '4100')
  assert.equal(q.roundingVarianceKhr, '0.0000')
  assert.equal(q.change, '0.0000')
})

test('KHR settlement records rounding variance once', () => {
  const q = quoteCash('1.0100', '5000', 'KHR', '4100')
  assert.equal(q.completes, true)
  assert.equal(q.dueKhrExact, '4141')
  assert.equal(q.dueKhrCash, '4100')
  assert.equal(q.roundingVarianceKhr, '-41.0000')
  assert.equal(q.change, '900')
  assert.equal(q.appliedUsd, '1.0100')
})

test('tax inclusive 10% extracts from the gross line', () => {
  assert.equal(taxInclusive('2.0000', '0.10'), '0.1818')
  assert.equal(taxInclusive('2.0000', '0'), '0.0000')
})

test('KHR formatter groups thousands', () => {
  assert.equal(formatKhr('1234567'), '1,234,567៛')
  assert.equal(formatKhr('-50'), '-50៛')
})
