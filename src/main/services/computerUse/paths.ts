import path from 'node:path'
import components from './components.json'

export function computerUseResources(
  resources: string,
  variant: keyof typeof components,
  platform = process.platform
) {
  const { directory, title } = components[variant]
  const dir = path.join(resources, directory)
  const executable =
    platform === 'darwin' ? title + '.app/Contents/MacOS/NCuratorComputerUse' : title + '.exe'
  return { dir, helper: path.join(dir, 'native', executable) }
}
