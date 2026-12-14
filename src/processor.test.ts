import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Runs the built bundle the way Cécile does: as plain source (no imports or
// exports), in a scope that provides AudioWorkletProcessor, sampleRate and
// registerProcessor. Generic checks first; add the module's own below.

type Processor = {
  process(i: Float32Array[][], o: Float32Array[][], p: Record<string, Float32Array>): boolean
  onParam?(name: string, value: string): void
}
type Param = { name: string, type: string, dataType: string, value?: number | string }

const root = join(import.meta.dir, '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).cecile as {
  processor: string, main: string, params: Param[]
}
const signals = (type: string) => manifest.params.filter(p => p.type == type && p.dataType == 'signal')
const numbers = manifest.params.filter(p => p.dataType == 'number')

let Ctor: new () => Processor
let name = ''
const SAMPLE_RATE = 48000

beforeAll(async () => {
  await Bun.$`bun run build`.cwd(root).quiet()
  const source = readFileSync(join(root, manifest.main), 'utf8')
  expect(source).not.toMatch(/^\s*(import|export)\b/m)
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    class {},
    (n: string, C: typeof Ctor) => { name = n; Ctor = C },
    SAMPLE_RATE,
  )
})

const BLOCK = 128

// one block: `inputs` by inlet index, padded with zeros; stereo outputs
function block(inputs: number[][] = []) {
  const pad = (xs: number[] = []) => Float32Array.from({ length: BLOCK }, (_, i) => xs[i] ?? 0)
  return {
    inputs: signals('input').map((_, k) => [pad(inputs[k])]),
    outputs: signals('output').map(() => [new Float32Array(BLOCK), new Float32Array(BLOCK)]),
  }
}

// the manifest's defaults, or the given values, as k-rate params
const params = (values: Record<string, number> = {}) => Object.fromEntries(
  numbers.map(p => [p.name, Float32Array.of(values[p.name] ?? Number(p.value ?? 0))]))

test('registers under the manifest name', () => {
  expect(name).toBe(manifest.processor)
})

test('runs with nothing connected', () => {
  const p = new Ctor()
  const outputs = signals('output').map(() => [new Float32Array(BLOCK)])
  expect(p.process(signals('input').map(() => []), outputs, params())).toBe(true)
  expect(outputs.every(o => o[0].every(Number.isFinite))).toBe(true)
})

test('writes every channel the same, and finite values', () => {
  const p = new Ctor()
  const { inputs, outputs } = block(signals('input').map(() => Array.from({ length: BLOCK }, (_, i) => Math.sin(i / 8))))
  p.process(inputs, outputs, params())
  for (const [left, right] of outputs) {
    expect(Array.from(right)).toEqual(Array.from(left))
    expect(left.every(Number.isFinite)).toBe(true)
  }
})

test('survives edge values of its params', () => {
  for (const v of [0, -1, 1e6, NaN]) {
    const p = new Ctor()
    const { inputs, outputs } = block()
    expect(p.process(inputs, outputs, params(Object.fromEntries(numbers.map(n => [n.name, v]))))).toBe(true)
  }
})

// module-specific tests: drive `process` over a few blocks and check outputs

test('scales and offsets the input', () => {
  const p = new Ctor()
  const { inputs, outputs } = block([[0, 0.5, 1, -1]])
  p.process(inputs, outputs, params({ amount: 2, offset: 0.5 }))
  expect(Array.from(outputs[0][0].slice(0, 4))).toEqual([0.5, 1.5, 2.5, -1.5])
})

test('reads its params at audio rate when patched', () => {
  const p = new Ctor()
  const { inputs, outputs } = block([Array(BLOCK).fill(1)])
  const amount = Float32Array.from({ length: BLOCK }, (_, i) => (i < 64 ? 1 : 3))
  p.process(inputs, outputs, { amount, offset: Float32Array.of(0) })
  expect(outputs[0][0][0]).toBe(1)
  expect(outputs[0][0][64]).toBe(3)
})
