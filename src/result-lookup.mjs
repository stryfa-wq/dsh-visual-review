import { skip } from './outcomes.mjs'
import { readPersistedResult, validJobId } from './results.mjs'

export function createResultLookup({ ctx, config, active, results, warn }) {
  return async function result(rawJobId, exec) {
    const jobId = validJobId(rawJobId)
    if (jobId === null) {
      return skip('invalid_input', 'job_id 格式无效；应使用 visual_review_submit 返回的 job_id')
    }
    if (results.has(jobId)) return results.get(jobId)
    if (active.has(jobId)) {
      return {
        status: 'running',
        job_id: jobId,
        page: active.get(jobId)?.page,
        message: '评审仍在运行；请继续本地工作，稍后再读取',
      }
    }
    const persisted = await readPersistedResult(config, jobId)
    if (persisted !== null) {
      results.set(jobId, persisted)
      while (results.size > 20) results.delete(results.keys().next().value)
      return persisted
    }
    const jobs = ctx.get?.('jobs') ?? ctx.jobs
    if (jobs && typeof jobs.get === 'function') {
      try {
        const view = jobs.get(jobId, exec?.agent?.id)
        if (view?.status === 'running' || view?.status === 'stopping') {
          return { status: 'running', job_id: jobId, job_state: view.status, message: '评审仍在运行；请继续本地工作' }
        }
        if (view !== undefined) {
          return skip('result_unavailable', '任务已结束但结果未找到；请查看 outputDir 或 job_output', {
            job_id: jobId,
            job_state: view.status,
          })
        }
      } catch (error) {
        warn(`could not query job ${jobId}`, error)
      }
    }
    return skip('result_unavailable', '找不到该评审任务结果；请确认 job_id 或检查 outputDir', { job_id: jobId })
  }
}
