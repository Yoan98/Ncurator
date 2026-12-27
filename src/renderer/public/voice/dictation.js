// The host verifies both compressed files before transferring them to this worker.
;(function () {
  const assets = './zh-v1/'
  let recognizer
  let stream
  let rate

  async function load(parts) {
    const [model, runtime] = await Promise.all(parts.map(bytes =>
      new Response(new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    ))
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
      importScripts(assets + 'asr.js', assets + 'loader.js')
    })
    recognizer = createOnlineRecognizer(self.Module, {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        zipformer2Ctc: { model: '/model.int8.onnx' },
        tokens: '/tokens.txt', numThreads: 1, provider: 'cpu', debug: 0,
      },
      decodingMethod: 'greedy_search', enableEndpoint: 0,
    })
    if (!recognizer.handle) throw new Error('Failed to load recognizer')
    for (const path of ['/model.int8.onnx', '/tokens.txt']) self.Module.FS_unlink(path)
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

  let ready
  self.onmessage = async ({ data }) => {
    try {
      if (data.type === 'load') {
        ready = load(data.parts)
        ready.catch(fail)
        return
      }
      await ready
      if (data.type === 'start') {
        stream = recognizer.createStream()
        rate = data.rate
      } else if (data.type === 'audio' && stream) {
        stream.acceptWaveform(rate, data.samples)
        decode()
      } else if (data.type === 'finish' && stream) {
        stream.acceptWaveform(rate, new Float32Array(Math.round(rate * 0.7)))
        stream.inputFinished()
        decode()
        const text = recognizer.getResult(stream).text.trim()
        stream.free()
        stream = undefined
        postMessage({ type: 'draft', text })
      }
    } catch {
      fail()
    }
  }
})()
