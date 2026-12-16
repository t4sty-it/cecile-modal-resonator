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

// runs blocks of the processor, the first one with a strike, and returns
// each outlet's left channel
function strike(p: Processor, blocks: number, values: Record<string, number> = {}) {
  const outs = signals('output').map(() => [] as number[])
  for (let b = 0; b < blocks; b++) {
    const { inputs, outputs } = block(b == 0 ? [[0.5]] : [])
    p.process(inputs, outputs, params(values))
    outputs.forEach((o, k) => outs[k].push(...o[0]))
  }
  return outs
}

test('rings after a strike, on all three outlets', () => {
  const [output, odd, even] = strike(new Ctor(), 40)
  const late = (xs: number[]) => Math.max(...xs.slice(-BLOCK).map(Math.abs))
  expect(late(output)).toBeGreaterThan(0.001)
  expect(late(odd)).toBeGreaterThan(0.001)
  expect(late(even)).toBeGreaterThan(0.001)
  output.forEach((x, i) => expect(x).toBeCloseTo(odd[i] + even[i], 6))
})

test('is silent with nothing to excite it', () => {
  const p = new Ctor()
  const { inputs, outputs } = block()
  for (let b = 0; b < 4; b++) p.process(inputs, outputs, params())
  expect(outputs.every(o => o[0].every(x => Math.abs(x) < 1e-9))).toBe(true)
})

test('reads its params at audio rate when patched', () => {
  // the frequency jumps above Nyquist mid-block: every mode leaves at once
  const p = new Ctor()
  strike(p, 4)
  const { inputs, outputs } = block()
  const frequency = Float32Array.from({ length: BLOCK }, (_, i) => (i < 64 ? 220 : SAMPLE_RATE))
  p.process(inputs, outputs, { ...params(), frequency })
  const next = block()
  p.process(next.inputs, next.outputs, { ...params(), frequency: Float32Array.of(SAMPLE_RATE) })
  expect(Math.abs(outputs[0][0][40])).toBeGreaterThan(1e-6)
  expect(next.outputs[0][0].every(x => Math.abs(x) < 1e-9)).toBe(true)
})
