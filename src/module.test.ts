import { expect, test } from 'bun:test'
import { Module } from './module'

test('scales then offsets the input', () => {
  const m = new Module()
  expect(m.tick(0.5, 2, 0.25)).toBe(1.25)
  expect(m.tick(1, -1, 0)).toBe(-1)
})

test('outputs 0 instead of NaN or infinities', () => {
  const m = new Module()
  expect(m.tick(1, NaN, 0)).toBe(0)
  expect(m.tick(1e308, 10, 0)).toBe(0)
})
