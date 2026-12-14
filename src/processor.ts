import { Module } from './module'

// Inputs and outputs by index, in the order of the `cecile` field of
// package.json: inputs 0 input; outputs 0 output. Number params arrive in
// `parameters` by name. The parameter descriptors come from the manifest:
// Cécile declares them.
class ModuleProcessor extends AudioWorkletProcessor {
  private module = new Module()

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    // a disconnected input is an empty array
    const input = inputs[0]?.[0]
    const [out] = outputs
    const { amount, offset } = parameters
    const length = out?.[0]?.length ?? 128

    for (let i = 0; i < length; i++) {
      const value = this.module.tick(
        input?.[i] ?? 0,
        at(amount, i),
        at(offset, i),
      )
      write(out, i, value)
    }

    // Cécile stops the processor when the node is deleted
    return true
  }
}

// a param is one value per block (k-rate) or one per sample (a-rate, when patched)
function at(param: Float32Array, i: number): number {
  return param.length > 1 ? param[i] : param[0]
}

function write(output: Float32Array[] | undefined, i: number, value: number) {
  if (!output) return
  for (let ch = 0; ch < output.length; ch++) output[ch][i] = value
}

// the same name as `processor` in the manifest
registerProcessor('modal-resonator', ModuleProcessor)
