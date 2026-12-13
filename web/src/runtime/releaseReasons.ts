import { byLocale, tr } from '../i18n'
export const releaseReasons = byLocale<Record<string, string>>(() => ({
  'runtime.release_missing': tr(
    'Remote planning needs deployed release evidence for this agent, target and extra observations.',
  ),
  'runtime.release_evidence': tr('A completed remote comparison with a final digest is required.'),
  'runtime.release_criteria': tr(
    'Release criteria missed. Check distinct inputs, candidate pass rate, tokens and cost records.',
  ),
  'runtime.release_scope': tr(
    'Tool scope, grant version or endpoint differs from release evidence. Evaluate the current setup.',
  ),
  'runtime.release_coverage': tr(
    'Expected choices must cover every tool in the graph. Add the missing steps.',
  ),
  'runtime.release_integrity': tr(
    'Cannot verify agreement between the release report, sources and audit trail.',
  ),
  'runtime.release_expired': tr(
    'Comparison report outside its validity window. Check service time or use a new report.',
  ),
  'runtime.release_route': tr('The current model, pricing or endpoint differs from the reviewed candidate.'),
}))
