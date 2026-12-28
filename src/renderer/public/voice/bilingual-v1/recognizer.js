;(function () {
  const assets = './bilingual-v1/'
  let recognizer
  let stream
  let rate

  async function load() {
    const parts = await self.loadParts()
    let index = 0
    const compressed = new ReadableStream({
      async pull(controller) {
        controller.enqueue(await parts.read(index++))
        if (index === parts.count - 1) controller.close()
      }
    })
    const reader = compressed.pipeThrough(new DecompressionStream('gzip')).getReader()
    const model = new ArrayBuffer(169227953)
    const output = new Uint8Array(model)
    let offset = 0
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      output.set(value, offset)
      offset += value.length
    }
    if (offset !== model.byteLength) throw Error('Incomplete model')
    const runtime = await new Response(new Response(await parts.read(index)).body
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    postMessage({ type: 'initializing' })
    await new Promise((resolve, reject) => {
      self.Module = {
        getPreloadedPackage: () => model,
        wasmBinary: new Uint8Array(runtime),
        onRuntimeInitialized: resolve,
        onAbort: reject,
        print: () => {},
        printErr: () => {},
      }
      self.importScripts(assets + 'asr.js', assets + 'loader.js')
    })
    recognizer = self.createOnlineRecognizer(self.Module, {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: '/encoder.int8.onnx', decoder: '/decoder.onnx', joiner: '/joiner.int8.onnx' },
        tokens: '/tokens.txt', numThreads: 1, provider: 'cpu', debug: 0,
      },
      decodingMethod: 'greedy_search', enableEndpoint: 0,
    })
    if (!recognizer.handle) throw new Error('Failed to load recognizer')
    for (const path of ['/encoder.int8.onnx', '/decoder.onnx', '/joiner.int8.onnx', '/tokens.txt']) self.Module.FS_unlink(path)
    delete self.Module.getPreloadedPackage
    delete self.Module.wasmBinary
    self.wasmBinary = undefined
    postMessage({ type: 'ready' })
  }

  function fail() {
    postMessage({ type: 'error' })
    self.close()
  }

  function decode() {
    while (recognizer.isReady(stream)) recognizer.decode(stream)
  }

  function format(text) {
    const han = /\p{Script=Han}/u.test(text)
    const result = text.trim().replace(/\s+/g, ' ')
      .replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1')
      .replace(/ +([，。！？、；：,.!?;:])/g, '$1')
      .replace(/([，。！？、；：]) +/g, '$1')
      .replace(/\b[A-Z](?: [A-Z]){1,}\b/g, word => word.replaceAll(' ', ''))
    if (!result || !/[\p{L}\p{N}]/u.test(result)) return ''
    if (/[。！？.!?…]$/.test(result)) return result
    if (/[吗么呢]$/.test(result)) return result + '？'
    return result.replace(/[,，]$/, '') + (han ? '。' : '.')
  }

  const ready = load()
  ready.catch(fail)
  self.onmessage = async ({ data }) => {
    try {
      await ready
      if (data.type === 'start') {
        stream = recognizer.createStream()
        rate = data.rate
      } else if (data.type === 'audio' && stream) {
        stream.acceptWaveform(rate, data.samples)
        decode()
      } else if (data.type === 'finish' && stream) {
        stream.acceptWaveform(rate, new Float32Array(Math.round(rate * 2)))
        stream.inputFinished()
        decode()
        const text = format(recognizer.getResult(stream).text)
        stream.free()
        stream = undefined
        postMessage({ type: 'draft', text })
      }
    } catch {
      fail()
    }
  }
})()
