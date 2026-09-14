import { KpiCard } from "../components/kpi-card";
import { PlanComparisonTable } from "../components/plan-comparison-table";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { HomeHeroCta } from "../components/home-hero-cta";
import { ProjectGraphCanvasSection } from "../components/projects/project-graph-canvas-section";
import type { Ownership, ProjectGraph } from "../lib/graph-api";

const features = [
  {
    title: "GitHub ingestion",
    body: "Install the GitHub App, pick repositories, and every push/PR/issue event flows into a live codebase graph."
  },
  {
    title: "Deterministic worker updates",
    body: "Changed-file tree hashes drive incremental re-indexing — no full re-scan on every commit."
  },
  {
    title: "Entitlement-gated billing",
    body: "Plan limits (repositories, index jobs, embeddings) are enforced per organization, not per seat."
  }
];

// Same values as apps/web/app/dashboard/page.tsx's KPI row — this preview
// should look like the real dashboard, not a simplified stand-in for it.
const previewKpis = [
  {
    title: "Connected Repositories",
    value: "2",
    hint: "Startup plan limit: 5 repositories",
    comparison: "+1 this month",
    trend: [1, 1, 2, 2, 2]
  },
  {
    title: "Webhook Queue Lag",
    value: "12s",
    hint: "p95 webhook-to-processed target: under 60s",
    comparison: "-3s vs last hour",
    trend: [18, 15, 14, 16, 12],
    status: { status: "success" as const, label: "Healthy" }
  },
  {
    title: "Worker Throughput",
    value: "186/min",
    hint: "Push + PR + issues events",
    comparison: "+12% vs yesterday",
    trend: [150, 162, 170, 180, 186]
  },
  {
    title: "Billing Status",
    value: "Trialing",
    hint: "14 days remaining in trial period",
    status: { status: "warning" as const, label: "Trial" }
  }
];

const plans = [
  { name: "Free", price: "$0", blurb: "1 repository, community support." },
  { name: "Startup", price: "$—/mo", blurb: "5 repositories, priority indexing." },
  { name: "Enterprise", price: "Contact us", blurb: "Unlimited repositories, SSO, dedicated support." }
];

const demoPaths = [
  "src/integrations/github/webhooks.ts",
  "src/integrations/github/commits.ts",
  "src/integrations/github/issues.ts",
  "src/integrations/slack/events.ts",
  "src/integrations/slack/threads.ts",
  "src/ingestion/normalize-event.ts",
  "src/ingestion/embed-knowledge.ts",
  "src/ingestion/index-graph.ts",
  "src/delivery/sprint-timeline.ts",
  "src/delivery/ticket-tracker.ts",
  "src/delivery/risk-signals.ts",
  "src/delivery/status-report.ts",
  "src/insights/bus-factor.ts",
  "src/insights/team-health.ts",
  "src/insights/ownership-map.ts",
  "src/insights/commit-activity.ts",
  "src/agent/slack-context.ts",
  "src/agent/answer.ts",
  "src/agent/action-tools.ts",
  "src/agent/escalation.ts",
  "src/shared/permissions.ts",
  "src/shared/search.ts",
  "src/shared/time.ts",
  "src/shared/types.ts"
];

const demoOwners = [
  { name: "Maya Chen", email: "maya@example.com" },
  { name: "Noah Williams", email: "noah@example.com" },
  { name: "Ava Patel", email: "ava@example.com" },
  { name: "Liam Brown", email: "liam@example.com" }
];

const demoGraphData: { graph: ProjectGraph; ownership: Ownership } = {
  graph: {
    nodes: demoPaths.map((path, index) => ({
      path,
      nodeType: "file",
      nodeHash: `demo-${index}`,
      metrics: null,
      discussionCount: (index * 3) % 7
    })),
    symbols: [
      { path: "src/integrations/github/webhooks.ts", symbolName: "ingestWebhook", kind: "function", startLine: 14, endLine: 42 },
      { path: "src/integrations/slack/threads.ts", symbolName: "captureThreadContext", kind: "function", startLine: 9, endLine: 38 },
      { path: "src/ingestion/normalize-event.ts", symbolName: "normalizeEvent", kind: "function", startLine: 11, endLine: 47 },
      { path: "src/ingestion/embed-knowledge.ts", symbolName: "embedKnowledge", kind: "function", startLine: 18, endLine: 56 },
      { path: "src/delivery/sprint-timeline.ts", symbolName: "buildDeliveryTimeline", kind: "function", startLine: 18, endLine: 44 },
      { path: "src/delivery/risk-signals.ts", symbolName: "detectDeliveryRisk", kind: "function", startLine: 7, endLine: 35 },
      { path: "src/insights/bus-factor.ts", symbolName: "calculateBusFactor", kind: "function", startLine: 12, endLine: 36 },
      { path: "src/insights/team-health.ts", symbolName: "summarizeTeamHealth", kind: "function", startLine: 8, endLine: 29 },
      { path: "src/agent/slack-context.ts", symbolName: "retrieveContext", kind: "function", startLine: 15, endLine: 43 },
      { path: "src/agent/answer.ts", symbolName: "answerWithContext", kind: "function", startLine: 21, endLine: 58 },
      { path: "src/agent/action-tools.ts", symbolName: "updateTicket", kind: "function", startLine: 24, endLine: 49 }
    ],
    edges: [
      { fromPath: "src/integrations/github/webhooks.ts", toPath: "src/ingestion/normalize-event.ts", edgeType: "imports" },
      { fromPath: "src/integrations/github/commits.ts", toPath: "src/ingestion/normalize-event.ts", edgeType: "imports" },
      { fromPath: "src/integrations/github/issues.ts", toPath: "src/delivery/ticket-tracker.ts", edgeType: "imports" },
      { fromPath: "src/integrations/slack/events.ts", toPath: "src/integrations/slack/threads.ts", edgeType: "imports" },
      { fromPath: "src/integrations/slack/threads.ts", toPath: "src/ingestion/normalize-event.ts", edgeType: "imports" },
      { fromPath: "src/ingestion/normalize-event.ts", toPath: "src/ingestion/index-graph.ts", edgeType: "imports" },
      { fromPath: "src/ingestion/normalize-event.ts", toPath: "src/ingestion/embed-knowledge.ts", edgeType: "imports" },
      { fromPath: "src/ingestion/index-graph.ts", toPath: "src/shared/types.ts", edgeType: "imports" },
      { fromPath: "src/delivery/ticket-tracker.ts", toPath: "src/delivery/sprint-timeline.ts", edgeType: "imports" },
      { fromPath: "src/delivery/ticket-tracker.ts", toPath: "src/delivery/status-report.ts", edgeType: "imports" },
      { fromPath: "src/delivery/sprint-timeline.ts", toPath: "src/delivery/risk-signals.ts", edgeType: "imports" },
      { fromPath: "src/delivery/risk-signals.ts", toPath: "src/insights/team-health.ts", edgeType: "imports" },
      { fromPath: "src/insights/bus-factor.ts", toPath: "src/insights/team-health.ts", edgeType: "imports" },
      { fromPath: "src/insights/ownership-map.ts", toPath: "src/insights/bus-factor.ts", edgeType: "imports" },
      { fromPath: "src/insights/commit-activity.ts", toPath: "src/insights/team-health.ts", edgeType: "imports" },
      { fromPath: "src/agent/slack-context.ts", toPath: "src/shared/search.ts", edgeType: "imports" },
      { fromPath: "src/agent/slack-context.ts", toPath: "src/agent/answer.ts", edgeType: "imports" },
      { fromPath: "src/agent/answer.ts", toPath: "src/agent/action-tools.ts", edgeType: "imports" },
      { fromPath: "src/agent/action-tools.ts", toPath: "src/delivery/ticket-tracker.ts", edgeType: "imports" },
      { fromPath: "src/agent/answer.ts", toPath: "src/insights/team-health.ts", edgeType: "uses", fromSymbol: "answerWithContext", toSymbol: "summarizeTeamHealth" },
      { fromPath: "src/agent/slack-context.ts", toPath: "src/ingestion/embed-knowledge.ts", edgeType: "uses", fromSymbol: "retrieveContext", toSymbol: "embedKnowledge" },
      { fromPath: "src/delivery/risk-signals.ts", toPath: "src/insights/bus-factor.ts", edgeType: "uses", fromSymbol: "detectDeliveryRisk", toSymbol: "calculateBusFactor" },
      { fromPath: "src/integrations/github/webhooks.ts", toPath: "src/ingestion/normalize-event.ts", edgeType: "uses", fromSymbol: "ingestWebhook", toSymbol: "normalizeEvent" }
    ]
  },
  ownership: {
    knowledgeIslandCount: 2,
    files: demoPaths.map((path, index) => {
      const owner = demoOwners[index % demoOwners.length];
      return {
        path,
        owners: [{ authorName: owner.name, authorEmail: owner.email, share: 0.58 + (index % 4) * 0.1 }],
        isKnowledgeIsland: path.includes("bus-factor") || path.includes("slack-context")
      };
    })
  }
};

export default function HomePage() {
  return (
    <main>
      <section className="relative min-h-[calc(100svh-3.5rem)] overflow-hidden bg-[linear-gradient(135deg,#050505_0%,#111111_52%,#050505_100%)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 opacity-70"
          style={{
            background: "radial-gradient(ellipse 760px 520px at 8% 18%, rgba(255,255,255,0.07), transparent 68%)"
          }}
        />
        <div className="mx-auto flex min-h-[calc(100svh-3.5rem)] max-w-6xl items-center px-6 py-20 sm:px-8 sm:py-24">
          <div className="max-w-3xl text-left">
            <p className="text-sm font-medium uppercase tracking-[0.18em] text-primary">Clarity for teams that move the business</p>
            <h1 className="mt-5 max-w-4xl text-5xl font-semibold tracking-tight text-balance sm:text-6xl">
              Lead with the full picture.
            </h1>
            <p className="mt-6 max-w-2xl text-base leading-7 text-muted-foreground sm:text-lg">
              Pacer brings together the conversations, code, and delivery signals across Slack and GitHub so leaders
              can see team health, keep commitments on track, and give every teammate an intelligent answer when it
              matters.
            </p>
            <HomeHeroCta />
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-12 sm:px-8 sm:py-16">
        <div className="mb-5 max-w-2xl">
          <p className="text-sm font-medium uppercase tracking-[0.16em] text-primary">A living view of delivery</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight">See how your people, work, and systems connect.</h2>
        </div>
        <div className="h-[620px] sm:h-[700px]">
          <ProjectGraphCanvasSection projectId="homepage-demo" demoData={demoGraphData} />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-8 py-8">
        <div className="grid gap-4 md:grid-cols-3">
          {features.map((feature) => (
            <Card key={feature.title} className="transition-colors hover:ring-foreground/20">
              <CardHeader>
                <CardTitle>{feature.title}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{feature.body}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-8 py-8">
        <h2 className="text-xl font-semibold tracking-tight">Preview</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          What your control plane looks like once repositories are connected.
        </p>
        <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {previewKpis.map((kpi) => (
            <KpiCard
              key={kpi.title}
              title={kpi.title}
              value={kpi.value}
              hint={kpi.hint}
              comparison={kpi.comparison}
              trend={kpi.trend}
              status={kpi.status}
            />
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-8 py-8 pb-24">
        <h2 className="text-xl font-semibold tracking-tight">Plans</h2>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {plans.map((plan) => (
            <Card key={plan.name} className="transition-colors hover:ring-foreground/20">
              <CardHeader>
                <CardTitle>{plan.name}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold tracking-tight">{plan.price}</p>
                <p className="mt-2 text-sm text-muted-foreground">{plan.blurb}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="mt-6">
          <PlanComparisonTable />
        </div>
      </section>
    </main>
  );
}
