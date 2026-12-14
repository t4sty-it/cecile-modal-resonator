// The module's logic, one sample at a time and free of AudioWorklet globals, so
// it can be tested on its own. Replace it with yours; keep any state here (a
// counter, the last input for edge detection...), not in the processor.

export class Module {
  tick(input: number, amount: number, offset: number): number {
    const value = input * amount + offset
    // a NaN or an infinity would spread through the whole patch
    return Number.isFinite(value) ? value : 0
  }
}
