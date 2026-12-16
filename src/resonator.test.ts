import { describe, expect, test } from 'bun:test'
import { DEFAULTS, MAX_MODES, partials, Resonator, ResonatorParams } from './resonator'

const SR = 48000
const CONTROL = 16

type Run = { output: Float64Array, odd: Float64Array, even: Float64Array }

// runs a resonator for `samples`, setting its params at control rate the way
// the processor does; `params` can change over time
function run(
  samples: number,
  excite: (n: number) => number,
  params: Partial<ResonatorParams> | ((n: number) => Partial<ResonatorParams>) = {},
  r = new Resonator(SR),
): Run {
  const out = { output: new Float64Array(samples), odd: new Float64Array(samples), even: new Float64Array(samples) }
  for (let n = 0; n < samples; n++) {
    if (n % CONTROL == 0) r.set({ ...DEFAULTS, ...(typeof params == 'function' ? params(n) : params) }, CONTROL)
    r.tick(excite(n))
    out.output[n] = r.output
    out.odd[n] = r.odd
    out.even[n] = r.even
  }
  return out
}

const impulse = (n: number) => (n == 0 ? 0.5 : 0)
const noise = () => Math.random() * 2 - 1

const rms = (a: Float64Array, from = 0, to = a.length) => {
  let s = 0
  for (let i = from; i < to; i++) s += a[i] * a[i]
  return Math.sqrt(s / (to - from))
}
const peak = (a: Float64Array, from = 0, to = a.length) => {
  let m = 0
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(a[i]))
  return m
}
const upwardCrossings = (a: Float64Array, from: number, to: number) => {
  let z = 0
  for (let i = from + 1; i < to; i++) if (a[i - 1] < 0 && a[i] >= 0) z++
  return z
}
// the magnitude of one frequency in a, normalized by length (Goertzel)
const magnitude = (a: Float64Array, f: number) => {
  const k = 2 * Math.cos(2 * Math.PI * f / SR)
  let s1 = 0, s2 = 0
  for (const x of a) { const s0 = x + k * s1 - s2; s2 = s1; s1 = s0 }
  return Math.sqrt(s1 * s1 + s2 * s2 - k * s1 * s2) / a.length
}

// the rms of the first difference against the rms: a crude measure of how bright
const brightness = (a: Float64Array, from: number, to: number) => {
  let d = 0
  for (let i = from + 1; i < to; i++) d += (a[i] - a[i - 1]) ** 2
  return Math.sqrt(d / (to - from)) / rms(a, from, to)
}

describe('partials', () => {
  test('are a harmonic series on the plateau around 0.3', () => {
    for (const s of [0.27, 0.3, 0.34])
      expect(Array.from(partials(s).slice(0, 8))).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  test('compress below it and stretch above it', () => {
    expect(partials(0)[1]).toBeLessThan(2)
    expect(partials(0)[7]).toBeLessThan(8)
    expect(partials(0.7)[1]).toBeGreaterThan(2)
    expect(partials(1)[7]).toBeGreaterThan(partials(0.7)[7])
  })

  test('stay above the fundamental', () => {
    for (const s of [0, 0.1, 0.2, 0.5, 1])
      for (const ratio of partials(s).slice(1)) expect(ratio).toBeGreaterThan(1)
  })
})

describe('resonator', () => {
  test('is silent without input', () => {
    const { output } = run(4800, () => 0)
    expect(peak(output)).toBeLessThan(1e-12)
  })

  test('rings at its frequency after a strike', () => {
    // dark and listened to at the end, the fundamental dominates
    const { output } = run(SR, impulse, { frequency: 220, brightness: 0, damping: 0.2, position: 0 })
    // 110 cycles in half a second, ±1 for where the window cuts them
    expect(Math.abs(upwardCrossings(output, SR / 2, SR) - 110)).toBeLessThanOrEqual(1)
  })

  test('the frequency follows changes while it rings', () => {
    const p = (n: number) => ({ frequency: n < SR / 2 ? 220 : 330, brightness: 0, damping: 0.1, position: 0 })
    const { output } = run(SR, impulse, p)
    expect(upwardCrossings(output, SR / 2 + 2400, SR)).toBeCloseTo(330 * (SR / 2 - 2400) / SR, -1)
  })

  test('damping sets how long it rings', () => {
    const long = run(SR, impulse, { damping: 0.1 }).output
    const short = run(SR, impulse, { damping: 0.7 }).output
    expect(rms(long, SR / 2, SR)).toBeGreaterThan(0.01)
    expect(rms(short, SR / 2, SR)).toBeLessThan(1e-6)
  })

  test('brightness keeps the high modes', () => {
    const dark = run(SR, impulse, { brightness: 0, damping: 0.3 }).output
    const bright = run(SR, impulse, { brightness: 1, damping: 0.3 }).output
    expect(brightness(bright, 4800, 9600)).toBeGreaterThan(2 * brightness(dark, 4800, 9600))
  })

  test('output is odd + even', () => {
    const { output, odd, even } = run(4800, noise, { structure: 0.8 })
    for (let i = 0; i < output.length; i++) expect(output[i]).toBeCloseTo(odd[i] + even[i], 12)
  })

  test('at position 0.5 the even modes are silent', () => {
    const { odd, even } = run(SR / 4, impulse, { position: 0.5 })
    expect(rms(odd, 1000)).toBeGreaterThan(0.001)
    expect(peak(even, CONTROL)).toBeLessThan(1e-9)
  })

  test('position changes what is already ringing, without a click', () => {
    // struck at 0, the even modes ring; moving to 0.5 silences them within a ramp
    const p = (n: number) => ({ position: n < 4800 ? 0 : 0.5, damping: 0.1 })
    const { even } = run(9600, impulse, p)
    expect(rms(even, 4000, 4800)).toBeGreaterThan(0.001)
    expect(peak(even, 4800 + CONTROL + 1)).toBeLessThan(1e-9)
    // the glide: no step bigger than the signal's own movement
    let jump = 0
    for (let i = 4790; i < 4830; i++) jump = Math.max(jump, Math.abs(even[i] - even[i - 1]))
    let usual = 0
    for (let i = 4000; i < 4790; i++) usual = Math.max(usual, Math.abs(even[i] - even[i - 1]))
    expect(jump).toBeLessThanOrEqual(usual * 1.01)
  })

  test('the limiter keeps a loud continuous input within ±1', () => {
    const { output, odd, even } = run(SR, n => 10 * noise(), { damping: 0 })
    for (const o of [output, odd, even]) expect(peak(o)).toBeLessThanOrEqual(1 + 1e-9)
    // and still lets it through
    expect(rms(output, SR / 2)).toBeGreaterThan(0.1)
  })

  test('a soft strike goes through untouched', () => {
    const quiet = run(SR / 4, n => (n == 0 ? 0.01 : 0)).output
    const loud = run(SR / 4, n => (n == 0 ? 0.1 : 0)).output
    expect(peak(loud)).toBeLessThan(1)
    for (let i = 0; i < quiet.length; i += 97) expect(loud[i]).toBeCloseTo(quiet[i] * 10, 9)
  })

  test('leaves out the modes above Nyquist', () => {
    const { output } = run(4800, noise, { frequency: SR })
    expect(peak(output)).toBeLessThan(1e-12)
  })

  test('modes going past Nyquist fade out instead of aliasing', () => {
    // a fast sweep up: every mode leaves, and the output ends in silence
    const p = (n: number) => ({ frequency: 200 * Math.pow(2, n / 2400), damping: 0 })
    const { output } = run(SR, n => (n < 2400 ? noise() : 0), p)
    expect(output.every(Number.isFinite)).toBe(true)
    expect(peak(output, SR - 4800)).toBeLessThan(1e-9)
  })

  test('survives NaN and infinities', () => {
    const r = new Resonator(SR)
    const bad = { frequency: NaN, structure: Infinity, brightness: -Infinity, damping: NaN, position: NaN }
    const { output } = run(4800, n => (n % 100 == 0 ? NaN : n % 50 == 0 ? Infinity : noise()), bad, r)
    expect(output.every(Number.isFinite)).toBe(true)
  })

  test('uses every mode for a low note, and no more', () => {
    // 64 harmonics of 40 Hz fit under Nyquist: the 64th rings, a 65th doesn't
    const p = { frequency: 40, brightness: 1, position: 0, damping: 0 }
    const { output } = run(SR, impulse, p)
    const between = magnitude(output, 63.5 * 40)
    expect(MAX_MODES).toBe(64)
    expect(magnitude(output, 64 * 40)).toBeGreaterThan(20 * between)
    // only the leakage of the 64th is left there
    expect(magnitude(output, 65 * 40)).toBeLessThan(magnitude(output, 64 * 40) / 20)
  })
})
