import os from 'node:os'
import path from 'node:path'
import { ModelService } from '../../../src/main/services/model/ModelService'

export const E2E_MODEL_REPO_ID = 'jinaai/jina-embeddings-v2-base-zh'

export const resolveSharedE2EModelsPath = (): string =>
  path.join(os.homedir(), '.ncurator', 'test-models')

export const ensureE2EModelReady = async (): Promise<string> => {
  const modelsPath = resolveSharedE2EModelsPath()
  process.env.NCURATOR_MODELS_PATH = modelsPath
  const modelService = ModelService.getInstance()
  if (!modelService.isModelDownloaded(E2E_MODEL_REPO_ID)) {
    await modelService.downloadModel(E2E_MODEL_REPO_ID)
  }
  return modelsPath
}
