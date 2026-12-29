import { writeFile } from 'node:fs/promises'
import {
  addBlankSlide,
  addSlideTextBox,
  createPresentation,
  emu,
  savePresentation
} from '@office-kit/pptx'

export const writeTextSlides = async (filePath: string, ...titles: string[]) => {
  const presentation = createPresentation()
  for (const text of titles) {
    addSlideTextBox(addBlankSlide(presentation), {
      x: emu(914400),
      y: emu(914400),
      w: emu(8 * 914400),
      h: emu(914400),
      text
    })
  }
  await writeFile(filePath, Buffer.from(await savePresentation(presentation)))
}
