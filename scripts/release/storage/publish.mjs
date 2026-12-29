import path from 'node:path'
import process from 'node:process'
import { resolveReleaseStorageConfig } from './config.mjs'
import { fetchWithRetry } from '../shared/http.mjs'
import {
  isReleaseChannelCurrent,
  verifyPublicReleaseFragment,
  verifyReleaseStorageFragment
} from '../shared/live-tag.mjs'

export const prepareReleaseStoragePublication = async (
  fragment,
  environment = process.env,
  fetchImpl = fetchWithRetry
) => {
  const config = resolveReleaseStorageConfig(environment)
  return {
    config,
    current: await isReleaseChannelCurrent(fragment, config.publicBaseUrl, fetchImpl)
  }
}

export const publishReleaseStorage = async (
  verified,
  { config, current },
  { root = process.cwd(), run, awsExecutable }
) => {
  const { fragment, directory, fragmentPath } = verified
  if (config.target !== 'cos') throw new Error('Unexpected release storage target')
  const options = {
    cwd: root,
    env: process.env
  }
  if (!current) {
    await run(
      process.execPath,
      [
        path.join(root, 'scripts', 'release', 'cos', 'upload-fragment.mjs'),
        directory,
        fragmentPath
      ],
      options
    )
    await run(
      process.execPath,
      [path.join(root, 'scripts', 'release', 'cos', 'finalize.mjs'), '--tag', fragment.tag],
      options
    )
  }
  await verifyPublicReleaseFragment(fragment, config.publicBaseUrl)
  await verifyReleaseStorageFragment(fragment, awsExecutable, config)
  if (!(await isReleaseChannelCurrent(fragment, config.publicBaseUrl))) {
    throw new Error(`public ${config.label} release channel does not match the candidate`)
  }
  process.stdout.write(`[release] ${fragment.tag} verified on ${config.label}\n`)
}
