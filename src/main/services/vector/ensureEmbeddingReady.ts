import { ModelService } from '../model/ModelService'
import { EmbeddingService } from './EmbeddingService'

export const EMBEDDING_MODEL_NOT_INSTALLED_ERROR =
  '向量模型尚未安装或下载不完整。请先在设置中完成模型下载，再使用知识库。'

export const ensureEmbeddingReady = async (input: {
  embeddingService: EmbeddingService
  modelService?: ModelService
}): Promise<void> => {
  const repoId = input.embeddingService.getModelName()

  if (!input.embeddingService.isRemote()) {
    const modelService = input.modelService || ModelService.getInstance()
    if (!modelService.isModelDownloaded(repoId)) {
      throw new Error(EMBEDDING_MODEL_NOT_INSTALLED_ERROR)
    }
  }

  await input.embeddingService.initialize()

  if (input.embeddingService.getStatus() === 'ready') {
    return
  }

  throw new Error(
    `向量模型尚未就绪：${repoId}（${input.embeddingService.getStatus()}）`
  )
}
