import { createCanvas, loadImage } from '@napi-rs/canvas'
import fs from 'node:fs/promises'
import path from 'node:path'

const pixels = async (bytes: Buffer, size: number) => {
  const image = await loadImage(bytes)
  if (image.width !== size || image.height !== size) throw Error('Unexpected image dimensions')
  const ctx = createCanvas(size, size).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, size, size).data
}

export async function runDrawingLive(directory: string, run: (message: string) => Promise<void>) {
  const first = path.join(directory, 'cat.png')
  const next = path.join(directory, 'cat-orange.png')
  const reference = path.join(directory, 'reference.png')
  const avatar = path.join(directory, 'avatar.png')
  const start = Date.now()
  await run(
    `画一张 512×512 的像素风插画，黄昏的城市屋顶，黑猫背对着我坐在左侧，蓝色的长尾巴伸向画面右半边。保存到 ${first}，保留可编辑源稿。`
  )
  const original = await fs.readFile(first)
  const before = await pixels(original, 512)
  const firstRoundMs = Date.now() - start
  await run(`只把 ${first} 里猫的蓝尾巴改成橙色，画面其他部分保持原样。另存为 ${next}。`)
  const after = await pixels(await fs.readFile(next), 512)
  let changed = 0,
    recolored = 0
  for (let i = 0; i < before.length; i += 4) {
    if (Math.max(...[0, 1, 2, 3].map((c) => Math.abs(before[i + c] - after[i + c]))) < 12) continue
    changed++
    if (
      before[i + 2] > before[i] + 20 &&
      after[i] > after[i + 1] + 20 &&
      after[i + 1] > after[i + 2] + 10
    )
      recolored++
  }

  const canvas = createCanvas(256, 256)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#24587b'
  ctx.fillRect(0, 0, 256, 256)
  ctx.fillStyle = '#ffcb98'
  ctx.beginPath()
  ctx.ellipse(128, 136, 77, 92, 0, 0, 2 * Math.PI)
  ctx.fill()
  ctx.fillStyle = '#be4936'
  ctx.fillRect(48, 35, 159, 56)
  ctx.fillRect(50, 78, 188, 20)
  ctx.fillStyle = '#1d2837'
  ctx.fillRect(93, 123, 11, 18)
  ctx.fillRect(152, 123, 11, 18)
  ctx.fillRect(108, 182, 40, 6)
  const originalReference = canvas.toBuffer('image/png')
  await fs.writeFile(reference, originalReference)
  await run(
    `参考 ${reference} 画一张 256×256 像素风头像，保留红帽子和蓝色背景，给人物加一副亮绿色的头戴式耳机，保存到 ${avatar}。`
  )
  const rendered = await fs.readFile(avatar)
  const portrait = await pixels(rendered, 256)
  const refPixels = await pixels(originalReference, 256)
  let red = 0,
    blue = 0,
    green = 0,
    difference = 0
  for (let i = 0; i < portrait.length; i += 4) {
    if (
      portrait[i] > portrait[i + 2] + 60 &&
      portrait[i] > portrait[i + 1] + 50 &&
      i < portrait.length / 2
    )
      red++
    if (portrait[i + 2] > portrait[i] + 30) blue++
    if (portrait[i + 1] > Math.max(portrait[i], portrait[i + 2]) + 35) green++
    if (portrait[i] !== refPixels[i]) difference++
  }
  return {
    checks: {
      protectedOriginal:
        original.equals(await fs.readFile(first)) &&
        originalReference.equals(await fs.readFile(reference)),
      tailRecolored: recolored > 100 && recolored > changed * 0.45,
      otherRegions: changed < 512 * 512 * 0.15,
      referenceFeatures: red > 1000 && blue > 5000 && green > 100 && difference > 100
    },
    firstRoundMs,
    outputs: [first, next, reference, avatar]
  }
}
