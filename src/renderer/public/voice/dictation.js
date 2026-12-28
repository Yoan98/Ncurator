// Main verifies each chunk before handing ownership to this worker.
self.onmessage = ({ data }) => {
  if (data.type !== 'load') return
  const parts = data.parts
  self.loadParts = () => ({
    count: parts.length,
    read(index) {
      const bytes = parts[index]
      parts[index] = null
      return bytes
    }
  })
  self.importScripts('./bilingual-v1/recognizer.js')
}
