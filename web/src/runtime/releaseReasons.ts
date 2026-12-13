export const releaseReasons: Record<string, string> = {
  'runtime.release_missing': '该 Agent 的目标或附加观察缺少已部署的发布凭据，无法启动远程规划。',
  'runtime.release_evidence': '需要一份已经完成且带有最终摘要的远程模型对照报告。',
  'runtime.release_criteria': '未满足发布条件。请核对不同输入数、候选通过率、Token 与费用记录。',
  'runtime.release_scope': '工具范围、授权版本或调用地址与发布凭据不符。请用当前配置重新评估。',
  'runtime.release_coverage': '预期选择需覆盖本次工具图的每个工具。请补充未验证的步骤。',
  'runtime.release_integrity': '无法核实发布报告、来源和审计记录的一致性。',
  'runtime.release_expired': '对照报告超出有效期。请检查服务时间或使用新报告。',
  'runtime.release_route': '当前模型、价格或模型地址与已审核的候选不一致。',
}
