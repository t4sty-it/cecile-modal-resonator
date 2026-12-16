import { DEFAULTS, Resonator, ResonatorParams } from './resonator'

// Inputs and outputs by index, in the order of the `cecile` field of
// package.json: inputs 0 input; outputs 0 output, 1 odd, 2 even. Number params
// arrive in `parameters` by name. The parameter descriptors come from the
// manifest: Cécile declares them.

// how often, in samples, the modes follow the params
const CONTROL_RATE = 16

class ModalResonatorProcessor extends AudioWorkletProcessor {
  private resonator = new Resonator(sampleRate)
  private readonly params: ResonatorParams = { ...DEFAULTS }

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    // a disconnected input is an empty array
    const input = inputs[0]?.[0]
    const [output, odd, even] = outputs
    const length = output?.[0]?.length ?? 128
    const { resonator, params } = this

    for (let i = 0; i < length; i++) {
      if (i % CONTROL_RATE == 0) {
        params.frequency = at(parameters.frequency, i, DEFAULTS.frequency)
        params.structure = at(parameters.structure, i, DEFAULTS.structure)
        params.brightness = at(parameters.brightness, i, DEFAULTS.brightness)
        params.damping = at(parameters.damping, i, DEFAULTS.damping)
        params.position = at(parameters.position, i, DEFAULTS.position)
        resonator.set(params, CONTROL_RATE)
      }
      resonator.tick(input?.[i] ?? 0)
      write(output, i, resonator.output)
      write(odd, i, resonator.odd)
      write(even, i, resonator.even)
    }

    // Cécile stops the processor when the node is deleted
    return true
  }
}

// a param is one value per block (k-rate) or one per sample (a-rate, when patched)
function at(param: Float32Array | undefined, i: number, fallback: number): number {
  if (!param || param.length == 0) return fallback
  return param.length > 1 ? param[i] : param[0]
}

function write(output: Float32Array[] | undefined, i: number, value: number) {
  if (!output) return
  for (let ch = 0; ch < output.length; ch++) output[ch][i] = value
}

// the same name as `processor` in the manifest
registerProcessor('modal-resonator', ModalResonatorProcessor)
