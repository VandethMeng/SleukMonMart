import assert from 'node:assert/strict'
import test from 'node:test'
import { coverOpen, ecrFrame, packMono, paperFromStatus, parseEcrFrame, rasterBands } from './escpos.ts'

test('Epson paper and cover bits', () => {
  assert.equal(paperFromStatus(0x72), 'out')
  assert.equal(paperFromStatus(0x1e), 'near')
  assert.equal(paperFromStatus(0x12), 'ok')
  assert.equal(coverOpen(0x16), true)
  assert.equal(coverOpen(0x12), false)
})

test('mono pack sets MSB for the first black pixel', () => {
  const rgba = new Uint8Array(8 * 4)
  rgba.fill(255)
  rgba[0] = 0
  rgba[1] = 0
  rgba[2] = 0
  rgba[3] = 255
  assert.equal(packMono(8, 1, rgba)[0], 0x80)
})

test('GS v 0 bands stay within 256 rows', () => {
  const packed = new Uint8Array(48 * 300)
  const bands = rasterBands(384, packed, 256)
  assert.equal(bands.length, 2)
  assert.equal(bands[0][0], 0x1d)
  assert.equal(bands[0][1], 0x76)
  assert.equal(bands[0][4], 48)
  assert.equal(bands[0][6], 0)
  assert.equal(bands[0][7], 1)
})

test('ECR frame round-trips and rejects a bad LRC', () => {
  const frame = ecrFrame(['SALE', 'USD', '1050', 'abc'])
  assert.equal(frame[0], 0x02)
  assert.equal(frame[frame.length - 2], 0x03)
  assert.deepEqual(parseEcrFrame(frame), ['SALE', 'USD', '1050', 'abc'])
  const bad = new Uint8Array(frame)
  bad[bad.length - 1] ^= 0xff
  assert.equal(parseEcrFrame(bad), null)
})
