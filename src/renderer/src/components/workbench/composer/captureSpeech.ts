const constraints = { audio: { channelCount: 1 } }

export function stopTracks(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => track.stop())
}

export function requestMic() {
  return navigator.mediaDevices.getUserMedia(constraints)
}

export function captureSpeech(
  worker: Worker,
  callbacks: {
    started: () => void
    sound: (level: number) => void
    failed: (error: Error) => void
  }
) {
  const audio = new AudioContext()
  let stream: MediaStream | undefined
  let node: AudioWorkletNode | undefined
  let closed = false
  let finishing = false
  let flushTimer = 0

  function close() {
    if (closed) return
    closed = true
    clearTimeout(flushTimer)
    stopTracks(stream)
    if (node) {
      node.port.close()
      node.disconnect()
    }
    void audio.close().catch(() => {})
  }

  function flushed() {
    if (closed) return
    close()
    worker.postMessage({ type: 'finish' })
  }

  function fail(error: Error) {
    if (!closed && !finishing) callbacks.failed(error)
  }

  // Begin both APIs from the tap. A permission prompt can outlive the recording.
  void Promise.all([
    audio.resume(),
    audio.audioWorklet.addModule(new URL('./voice/capture-v1.js', document.baseURI).href),
    requestMic().then((media) => {
      if (closed) stopTracks(media)
      else stream = media
    })
  ])
    .then(() => {
      if (closed || !stream) return
      const source = audio.createMediaStreamSource(stream)
      node = new AudioWorkletNode(audio, 'dictation', {
        channelCount: 1,
        channelCountMode: 'explicit'
      })
      node.onprocessorerror = () => fail(new Error('capture failed'))
      stream.getAudioTracks()[0].onended = () => fail(new Error('microphone interrupted'))
      node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
        if (closed) return
        if (!data) {
          flushed()
          return
        }
        let energy = 0
        for (const sample of data) energy += sample * sample
        callbacks.sound(Math.min(1, Math.sqrt(energy / data.length) * 8))
        worker.postMessage({ type: 'audio', samples: data }, [data.buffer])
      }
      worker.postMessage({ type: 'start', rate: audio.sampleRate })
      source.connect(node).connect(audio.destination)
      callbacks.started()
    })
    .catch(fail)

  return {
    close,
    finish() {
      if (!node || closed || finishing) return
      finishing = true
      stopTracks(stream)
      node.port.postMessage('flush')
      // Some mobile browsers suspend the worklet as soon as the mic closes.
      flushTimer = window.setTimeout(flushed, 250)
    }
  }
}
