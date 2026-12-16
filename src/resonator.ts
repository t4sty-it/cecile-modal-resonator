// A modal resonator, in the spirit of Mutable Instruments Elements: a bank of
// up to 64 resonant modes in parallel, all excited by the same input. Each mode
// is a complex one-pole resonator, a state z rotated by ω and scaled by r < 1
// on every sample, which stays stable however fast its frequency is modulated;
// its output is Im(z), so an impulse starts every mode at 0 (no click).
//
// Pure logic, free of AudioWorklet globals so it can be tested on its own:
// `set` is called at control rate, `tick` once per sample.

export const MAX_MODES = 64

// what the input is multiplied by, the same for every mode: a strike is as
// loud whatever the damping, which only sets how long it rings
const INPUT_GAIN = 1
// what the sum of the modes is scaled by, before the limiter
const OUTPUT_GAIN = 0.05
// modes above this fraction of the sample rate are left out
const MAX_MODE_FREQUENCY = 0.45
// T60 at damping 0 and 1, in seconds
const LONGEST_DECAY = 30
const SHORTEST_DECAY = 0.03
// the limiter's release time, in seconds
const LIMITER_RELEASE = 0.3
// added to every mode's input, so that a mode left to decay never reaches the
// subnormal numbers that slow the CPU down
const ANTI_DENORMAL = 1e-25

export type ResonatorParams = {
  frequency: number,  // of the first mode, Hz
  structure: number,  // 0-1: compressed partials, harmonic around 0.3, stretched
  brightness: number, // 0-1: how much faster than the low modes the high ones decay
  damping: number,    // 0-1: from a 30 s decay to a 30 ms one
  position: number,   // 0-1: where the object is listened to, cos(π i p) per mode
}

export const DEFAULTS: ResonatorParams = {
  frequency: 220,
  structure: 0.3,
  brightness: 0.5,
  damping: 0.4,
  position: 0.3,
}

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
const finite = (x: number, fallback: number) => (Number.isFinite(x) ? x : fallback)

// How much the stretch between partials grows from one mode to the next:
// negative compresses them (bells, gongs), 0 is a harmonic series (strings),
// positive stretches them (stiff strings, then bars and plates). There's a
// plateau of exact harmonics around 0.3, so a string is easy to land on.
export function stiffness(structure: number): number {
  const s = clamp(structure, 0, 1)
  if (s < 0.26) return -0.04 * Math.pow((0.26 - s) / 0.26, 1.5)
  if (s <= 0.34) return 0
  return 0.5 * Math.pow((s - 0.34) / 0.66, 2.5)
}

// the frequency of every mode as a multiple of the first one's
export function partials(structure: number, out = new Float64Array(MAX_MODES)): Float64Array {
  let stretch = 1
  let k = stiffness(structure)
  for (let i = 0; i < out.length; i++) {
    out[i] = (i + 1) * stretch
    stretch += k
    // compression fades out faster, so the partials never fold back to 0
    k *= k < 0 ? 0.93 : 0.98
  }
  return out
}

export class Resonator {
  // the modes: their state, their rotation (r cos ω, r sin ω), their output gain
  private readonly re = new Float64Array(MAX_MODES)
  private readonly im = new Float64Array(MAX_MODES)
  private readonly cos = new Float64Array(MAX_MODES)
  private readonly sin = new Float64Array(MAX_MODES)
  private readonly gain = new Float64Array(MAX_MODES)
  private readonly gainStep = new Float64Array(MAX_MODES)
  private readonly gainTarget = new Float64Array(MAX_MODES)
  private readonly inputGain = new Float64Array(MAX_MODES)
  // how many modes `tick` goes through: the last one sounding, or fading out
  private count = 0
  private rampLeft = 0

  private readonly ratios = new Float64Array(MAX_MODES)
  private ratiosFor = NaN
  private last: ResonatorParams | undefined

  private envelope = 0
  private readonly release: number

  // the last sample, also split between the odd modes (1st, 3rd, 5th...) and
  // the even ones; output is always odd + even
  output = 0
  odd = 0
  even = 0

  constructor(private readonly sampleRate: number) {
    this.release = Math.exp(-1 / (LIMITER_RELEASE * sampleRate))
  }

  // Sets the modes for the next `ramp` samples: frequencies and decays change
  // at once, output gains glide there linearly so that moving `position` or
  // `brightness` doesn't click.
  set(params: ResonatorParams, ramp = 1) {
    const p = {
      frequency: clamp(finite(params.frequency, DEFAULTS.frequency), 1, this.sampleRate),
      structure: clamp(finite(params.structure, DEFAULTS.structure), 0, 1),
      brightness: clamp(finite(params.brightness, DEFAULTS.brightness), 0, 1),
      damping: clamp(finite(params.damping, DEFAULTS.damping), 0, 1),
      position: clamp(finite(params.position, DEFAULTS.position), 0, 1),
    }
    const last = this.last
    if (last && last.frequency == p.frequency && last.structure == p.structure &&
        last.brightness == p.brightness && last.damping == p.damping && last.position == p.position)
      return
    this.last = p

    if (p.structure != this.ratiosFor) {
      partials(p.structure, this.ratios)
      this.ratiosFor = p.structure
    }

    const decay = LONGEST_DECAY * Math.pow(SHORTEST_DECAY / LONGEST_DECAY, p.damping)
    const darkness = 1 - p.brightness
    const steps = Math.max(1, Math.floor(ramp))
    const nyquistLimit = MAX_MODE_FREQUENCY * this.sampleRate
    let count = 0

    for (let i = 0; i < MAX_MODES; i++) {
      const ratio = this.ratios[i]
      const f = p.frequency * ratio
      let target = 0

      if (f < nyquistLimit) {
        // high modes decay faster, and start quieter, the darker it is
        const t60 = Math.max(0.001, decay * Math.pow(ratio, -2 * darkness))
        const r = Math.pow(10, -3 / (t60 * this.sampleRate))
        const w = 2 * Math.PI * f / this.sampleRate
        this.cos[i] = r * Math.cos(w)
        this.sin[i] = r * Math.sin(w)
        this.inputGain[i] = INPUT_GAIN
        target = OUTPUT_GAIN * Math.cos(Math.PI * i * p.position) * Math.pow(ratio, -0.5 * darkness)
        count = i + 1
      } else {
        // out of range: no more input, and it fades out at its last frequency
        this.inputGain[i] = 0
      }

      this.gainTarget[i] = target
      this.gainStep[i] = (target - this.gain[i]) / steps
      if (this.gain[i] != 0) count = Math.max(count, i + 1)
    }

    this.count = count
    this.rampLeft = steps
  }

  tick(input: number): void {
    if (!this.last) this.set(DEFAULTS)
    const x = Number.isFinite(input) ? input : 0
    const { re, im, cos, sin, gain, inputGain, count } = this
    const ramping = this.rampLeft > 0

    let odd = 0
    let even = 0
    for (let i = 0; i < count; i++) {
      const zr = re[i]
      const zi = im[i]
      re[i] = cos[i] * zr - sin[i] * zi + x * inputGain[i] + ANTI_DENORMAL
      im[i] = sin[i] * zr + cos[i] * zi
      if (ramping) gain[i] += this.gainStep[i]
      // i counts from 0: mode i is the (i+1)th, so even indices are odd modes
      if (i & 1) even += im[i] * gain[i]
      else odd += im[i] * gain[i]
    }

    if (ramping && --this.rampLeft == 0) this.settle()

    let output = odd + even
    if (!Number.isFinite(output)) {
      this.reset()
      odd = even = output = 0
    }

    // a peak limiter, instant attack: a continuous excitation (noise, a bow)
    // builds up far more than a strike does, and this keeps both within ±1
    // with the same gain on all three outputs, so odd + even stays output
    const peak = Math.max(Math.abs(output), Math.abs(odd), Math.abs(even))
    this.envelope = Math.max(peak, this.envelope * this.release)
    const g = this.envelope > 1 ? 1 / this.envelope : 1

    this.output = output * g
    this.odd = odd * g
    this.even = even * g
  }

  // silences everything: the state of every mode and the limiter
  reset() {
    this.re.fill(0)
    this.im.fill(0)
    this.envelope = 0
  }

  // the end of a ramp: gains land exactly on their target, and the modes that
  // faded out are left out from now on
  private settle() {
    let count = 0
    for (let i = 0; i < this.count; i++) {
      this.gain[i] = this.gainTarget[i]
      this.gainStep[i] = 0
      if (this.gain[i] != 0 || this.inputGain[i] != 0) count = i + 1
    }
    for (let i = count; i < MAX_MODES; i++) this.re[i] = this.im[i] = 0
    this.count = count
  }
}
