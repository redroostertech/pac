/**
 * Hardcoded mirror of the system agent templates that PAC surfaces in the
 * AGENTS rail.
 *
 * Source of truth lives in the backend at
 * `LANA-AI/@agents/src/templates/index.js` — each entry's `id` MUST match a
 * registered template's `slug` so the worker can dispatch the run when PAC
 * POSTs `/api/v1/agents/invocations`. When a new template ships server-side,
 * add one more entry to `AGENT_TEMPLATES` below; this is the only place in
 * PAC that learns about new templates.
 */

import type { ArtifactKind } from './useAgentInvocations';

export interface AgentTemplate {
  /** Matches the backend slug in @agents/src/templates/index.js. */
  id: string;
  /** Display label for the template card and the runs list header. */
  label: string;
  /** Short description rendered under the label (2-line clamp in the rail). */
  description: string;
  /** Artifact kinds this template produces. Surfaced in the templates list. */
  artifactKinds: ArtifactKind[];
}

/**
 * PAC v1 only surfaces the Roadmap Architect template; the rest of the
 * system registry (matter-architect, automation-drafter, …) targets matter
 * documents rather than meeting recordings, so they are not relevant here yet.
 *
 * Adding a new template: append one entry with the backend slug as `id`.
 */
export const AGENT_TEMPLATES: ReadonlyArray<AgentTemplate> = [
  {
    id: 'roadmap-architect',
    label: 'Roadmap Architect',
    description:
      'Extracts ideas, decisions, action items, and open questions from a meeting transcript. Produces a meeting summary, a PRD draft, action items, and open questions.',
    artifactKinds: ['meeting_summary', 'prd_draft', 'action_item', 'open_question'],
  },
];

/**
 * Resolve an `id` (or template_id from an invocation row) to its template
 * descriptor. Returns null for unknown ids so the navigator can render a
 * graceful fallback row (the id itself) instead of crashing.
 */
export function templateById(id: string | null | undefined): AgentTemplate | null {
  if (!id) return null;
  return AGENT_TEMPLATES.find((t) => t.id === id) ?? null;
}

/**
 * Human-friendly label for an artifact kind. Centralised here (rather than
 * inside the templates list) so the navigator's "Produces:" line and any
 * future shared surfaces agree on wording.
 */
export function artifactKindLabel(kind: ArtifactKind): string {
  switch (kind) {
    case 'meeting_summary':
      return 'Meeting summary';
    case 'prd_draft':
      return 'PRD draft';
    case 'action_item':
      return 'Action items';
    case 'open_question':
      return 'Open questions';
  }
}
