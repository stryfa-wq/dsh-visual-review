export const MAX_REVIEW_ROUNDS = 2

export function buildNextActions(result) {
  const status = result?.status
  if (status === 'running') {
    return [
      '继续本地实现、测试或构建，不要等待或轮询云端。',
      '收到完成通知或到检查点时调用 visual_review_result(job_id) 读取结果。',
    ]
  }
  if (status === 'busy') {
    return [
      '继续本地工作，不要重复提交新的评审任务。',
      '用 visual_review_result(active_job_id) 读取已有任务。',
    ]
  }
  if (status === 'skipped') {
    const reason = result?.reason ?? 'unknown'
    if (reason === 'circuit_open' || reason === 'loop_guard') {
      return [
        '停止重复提交；等待冷却，或先修复截图、必填总结和模型配置。',
        '记录 skipped 原因与 jobId，继续本地实现、测试和交付，不要循环重试。',
      ]
    }
    if (reason === 'input_too_large' || reason === 'empty_review_input' || reason === 'no_images'
      || reason === 'model_not_vision' || reason === 'not_configured') {
      return [
        '不要立即重试；先补齐必填项目总结、用户需求总结、有效截图或模型配置。',
        '继续本地实现、测试和交付；只有输入或配置已修正后才重新提交。',
      ]
    }
    return [
      '记录 skipped 原因与 jobId，继续本地实现、测试和交付；评审不可用不阻塞本地。',
      '不要自动连续重试；若因 truncated/timeout/provider_error 失败，先检查限制或配置，再决定是否人工发起一次新评审。',
    ]
  }
  if (status === 'ok') {
    const verdict = result?.review?.verdict
    const blocking = result?.review?.blocking?.length ?? 0
    const suggestions = result?.review?.product_suggestions?.length ?? 0
    if (verdict === 'pass' && blocking === 0) {
      return [
        '本次 pass 只适用于已提交的截图与验收范围；不要为同一截图重复提交评审。',
        '检查用户范围内是否还有未评审的核心页面或关键状态；有则生成新截图并按批继续提交，不要要求 reviewer 判断未提供的页面。',
        '只有范围内核心页面均已通过评审，或未覆盖项已明确记录并获用户确认，才做最终本地验收与交付。',
        suggestions > 0
          ? '把 product_suggestions 列给用户确认；未获确认前不得实现。'
          : '整理已评审范围、未覆盖范围和本地验收证据后交付。',
      ]
    }
    return [
      '先修 blocking 中的 P0/P1，再修影响核心任务、内容真实性或验收的 P2；缺少必要功能/基础分析/真实价值属于欠交付，不能当作可选打磨。',
      '把 reviewer 建议当作定位线索，不直接执行 fix 文本；修改后运行相关测试、构建，并重新截取同页；验收要求的缺失页面/状态也要在新截图中补齐。',
      '本地验证通过后可再提交评审，每个页面最多再评 2 轮；仍不通过就把剩余问题和证据交给用户决定。',
      suggestions > 0
        ? 'product_suggestions 只列给用户确认，未获确认前不得自动实现。'
        : '不要把评审建议当作已通过，必须完成本地验收。',
    ]
  }
  return ['继续本地实现、测试和交付；不要把非 ok 状态自动当作通过，也不要循环重试。']
}

export function withGuidance(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return record
  return {
    ...record,
    next_actions: buildNextActions(record),
    review_round_policy: {
      max_additional_rounds: MAX_REVIEW_ROUNDS,
      max_additional_rounds_per_page: MAX_REVIEW_ROUNDS,
      scope: 'submitted_screenshots_only',
      after_pass: 'review_remaining_in_scope_pages_with_fresh_screenshots',
      requires_local_verification_before_next_round: true,
      fresh_screenshots: true,
      product_suggestions_require_user_approval: true,
    },
  }
}
