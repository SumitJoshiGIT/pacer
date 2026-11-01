# apps/web — domain context

Vocabulary for the project dashboard. Fold-level terms (share, bus factor, churn, impact window) are defined in [`packages/shared/CONTEXT.md`](../../packages/shared/CONTEXT.md).

| Term | Meaning here | Not |
| --- | --- | --- |
| **Insights** | The one analytics screen per project, `/dashboard/projects/{id}/insights` (`components/projects/project-insights-section.tsx`): KPI row, knowledge distribution, debt heatmap, blast radius, impact by section, activity. `/analytics` only redirects here. | A second "Analytics" tab |
| **Support volume** | Review threads anchored to a file (`tree_node_discussions` count). The y-axis of the debt heatmap. | Slack questions, issues |
| **Debt heatmap** | Churn × support volume per file; the top-right corner is the debt. Files only, so no ranking concern. | A calendar heatmap |
| **Blast radius** | Everything that imports a chosen file, directly (depth 1) or through other files, nearest first, plus what it imports. | Runtime call graph |
| **Activity** | Tasks by status and GitHub deliveries by type — the part of the old Analytics tab that wasn't about the code graph. | |

Rules: every file named on Insights links to `/graph?path=` (FR-5.4) — don't add a file reference without that link. Never render a person's score without its components, and never sort people by score (NFR-4.1). Author filters are per-page state, not URL state.
