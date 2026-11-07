import { KpiCard } from "../components/kpi-card";
import { PlanComparisonTable } from "../components/plan-comparison-table";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { HomeHeroCta } from "../components/home-hero-cta";
import { ParticleSea } from "../components/particle-sea";
import { ProjectGraphCanvasSection } from "../components/projects/project-graph-canvas-section";
import type { Ownership, ProjectGraph } from "../lib/graph-api";
import { ArrowRight, BarChart3, Bot, Database, GitBranch, ListChecks, MessageSquare, Network, ShieldCheck } from "lucide-react";

const productFlow = [
  {
    step: "01",
    label: "INPUTS",
    title: "Ingest live work signals",
    body: "Pacer listens to the systems where engineering work and team decisions actually happen.",
    icon: Network,
    items: ["GitHub App: pushes, PRs, issues, reviews, and comments", "Slack agent Ada: threads, questions, and decisions"]
  },
  {
    step: "02",
    label: "PROCESSING",
    title: "Index one knowledge layer",
    body: "Events become connected, searchable context instead of isolated activity scattered across tools.",
    icon: Database,
    items: ["Postgres graph: repository → commit → file → symbol → dependency", "pgvector embeddings for code, PRs, issues, reviews, and chat"]
  },
  {
    step: "03",
    label: "INTELLIGENCE",
    title: "Expose risk and momentum",
    body: "The same context becomes measurable signals for leaders, engineering managers, and delivery teams.",
    icon: BarChart3,
    items: ["Bus factor, knowledge islands, ownership, and explainable impact", "Ticket timelines, due dates, delivery risk, and team health"]
  },
  {
    step: "04",
    label: "ACTION",
    title: "Ask Ada. Act in Slack.",
    body: "Ada is the team-facing agent that turns the indexed context into answers and next steps.",
    icon: Bot,
    items: ["Cited answers across code, commits, tickets, and conversations", "Status updates, clarification requests, and task actions"]
  }
];

// Illustrative figures for the marketing preview, labelled as such on the page.
const previewKpis = [
  {
    title: "Connected Repositories",
    value: "2",
    hint: "Across your projects",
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
    hint: "7-day free trial",
    status: { status: "warning" as const, label: "Trial" }
  }
];

const plans = [
  { name: "Starter", price: "₹2,499/mo", blurb: "2M AI tokens a month, or bring your own model key." },
  { name: "Growth", price: "₹6,499/mo", blurb: "6M AI tokens a month, or bring your own model key." },
  { name: "Team", price: "₹12,499/mo", blurb: "15M AI tokens a month, or bring your own model key." }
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
    }),
    // The canvas demo only reads `files`; these keep the shape honest.
    directories: [],
    project: { path: ".", fileCount: demoPaths.length, knowledgeIslandCount: 2, busFactor: 2, owners: [] }
  }
};

export default function HomePage() {
  return (
    <main>
      <section className="relative min-h-[calc(100svh-3.5rem)] overflow-hidden bg-[#03060a]">
        <ParticleSea className="absolute inset-0 size-full" />
        {/* Keeps the copy readable over the water and lets the sea sink into the page below it. */}
        <div aria-hidden="true" className="hero-sea-scrim pointer-events-none absolute inset-0" />
        <div className="relative mx-auto flex min-h-[calc(100svh-3.5rem)] max-w-6xl items-center px-6 py-20 sm:px-8 sm:py-24">
          <div className="max-w-3xl text-left hero-copy">
            <p className="hero-copy__eyebrow text-sm font-medium uppercase tracking-[0.18em] text-primary">Clarity for teams that move the business</p>
            <h1 className="hero-copy__title mt-5 max-w-4xl text-5xl font-semibold tracking-tight text-balance sm:text-6xl">
              Lead with the full picture.
            </h1>
            <p className="hero-copy__body mt-6 max-w-2xl text-base leading-7 text-muted-foreground sm:text-lg">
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

      <section className="mx-auto max-w-6xl px-6 py-12 sm:px-8 sm:py-16">
        <div className="mb-8 max-w-2xl">
          <p className="text-sm font-medium uppercase tracking-[0.16em] text-primary">How Pacer works</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">From GitHub and Slack signals to Ada-powered action.</h2>
          <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
            A four-stage operating loop for engineering intelligence: ingest, index, understand, and act.
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-4 md:gap-0">
          {productFlow.map((stage, index) => {
            const Icon = stage.icon;
            return (
              <div key={stage.step} className="relative flex md:min-h-[270px] md:pr-7">
                {index < productFlow.length - 1 ? (
                  <ArrowRight className="absolute -right-2 top-12 z-10 hidden size-5 text-primary md:block" aria-hidden="true" />
                ) : null}
                <div className="group w-full rounded-xl border border-border/80 bg-card/60 p-5 transition-colors hover:border-primary/50 hover:bg-card">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold tracking-[0.16em] text-primary">{stage.step} / {stage.label}</span>
                    <Icon className="size-5 text-muted-foreground transition-colors group-hover:text-primary" aria-hidden="true" />
                  </div>
                  <h3 className="mt-8 text-lg font-semibold tracking-tight">{stage.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{stage.body}</p>
                  <div className="mt-5 space-y-3 border-t border-border/70 pt-4">
                    {stage.items.map((item) => (
                      <div key={item} className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary/80" aria-hidden="true" />
                        <span>{item}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-5 grid gap-3 rounded-xl border border-border/70 bg-background/40 p-4 sm:grid-cols-3 sm:p-5">
          <div className="flex items-center gap-3">
            <GitBranch className="size-4 text-primary" aria-hidden="true" />
            <span className="text-sm font-medium">GitHub events</span>
            <span className="text-xs text-muted-foreground">Code, commits, PRs, issues</span>
          </div>
          <div className="flex items-center gap-3">
            <MessageSquare className="size-4 text-primary" aria-hidden="true" />
            <span className="text-sm font-medium">Slack context</span>
            <span className="text-xs text-muted-foreground">Threads, decisions, Ada</span>
          </div>
          <div className="flex items-center gap-3">
            <ListChecks className="size-4 text-primary" aria-hidden="true" />
            <span className="text-sm font-medium">Actionable output</span>
            <span className="text-xs text-muted-foreground">Graph, vector search, alerts</span>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-8 py-8">
        <h2 className="text-xl font-semibold tracking-tight">Preview</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Sample data, to show the kind of signals you get once repositories are connected.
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
