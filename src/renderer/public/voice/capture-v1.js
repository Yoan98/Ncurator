// Batch audio on the rendering thread. The output stays silent.
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Float32Array(Math.round(sampleRate / 16))
    this.used = 0
    this.done = false
    this.port.onmessage = () => {
      this.done = true
      this.flush()
      this.port.postMessage(null)
    }
  }
  flush() {
    if (!this.used) return
    const chunk = this.samples.slice(0, this.used)
    this.port.postMessage(chunk, [chunk.buffer])
    this.used = 0
  }
  process(inputs) {
    if (this.done) return false
    const input = inputs[0]?.[0]
    if (input) {
      let offset = 0
      while (offset < input.length) {
        const count = Math.min(this.samples.length - this.used, input.length - offset)
        this.samples.set(input.subarray(offset, offset + count), this.used)
        this.used += count
        offset += count
        if (this.used === this.samples.length) this.flush()
      }
    }
    return true
  }
}

registerProcessor('dictation', DictationCapture)
