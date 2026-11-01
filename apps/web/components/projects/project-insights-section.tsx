"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { KpiCard } from "@/components/kpi-card";
import { getEvents, getRepository, githubKeys } from "@/lib/github-api";
import { getOwnership, graphKeys } from "@/lib/graph-api";
import { listProjectTasks, taskKeys } from "@/lib/tasks-api";
import { EVENTS_SAMPLE, ProjectActivitySection } from "./project-activity-section";
import { ProjectBlastRadiusSection } from "./project-blast-radius-section";
import { ProjectDebtHeatmapSection } from "./project-debt-heatmap-section";
import { ProjectImpactSection } from "./project-impact-section";
import { ProjectOwnershipSection } from "./project-ownership-section";

const TREND_DAYS = 14;

/** Deliveries per day over the last two weeks, oldest first — the sparkline on the events card. */
export function eventsPerDay(events: { receivedAt: string }[], now = new Date(), days = TREND_DAYS): number[] {
  const counts = new Array<number>(days).fill(0);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (const event of events) {
    const day = new Date(event.receivedAt);
    const index = days - 1 - Math.floor((today - Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())) / 86_400_000);
    if (index >= 0 && index < days) counts[index] += 1;
  }
  return counts;
}

function busFactorStatus(busFactor: number, hasHistory: boolean): { status: "warning" | "neutral" | "success"; label: string } {
  if (!hasHistory) return { status: "neutral", label: "No history" };
  if (busFactor <= 1) return { status: "warning", label: "Fragile" };
  if (busFactor === 2) return { status: "neutral", label: "Moderate" };
  return { status: "success", label: "Healthy" };
}

/**
 * The project's one analytics screen — Insights and Analytics merged. Four
 * KPI cards (Chapter 11's cap), then each FR-3/FR-5 view in turn, every
 * entry linking into the Graph tab so this is a lens on one graph, not a
 * second tool (FR-5.4). The KPI row reuses the sections' own query keys, so
 * nothing is fetched twice.
 */
export function ProjectInsightsSection({ projectId }: { projectId: string }) {
  const [authorFilter, setAuthorFilter] = useState<string | null>(null);

  // Same key the Dashboard tab's GitHub section uses. Every graph route 404s
  // for a project with no repository, so without this check a brand-new
  // project would show four "couldn't load" cards for a normal state.
  const repository = useQuery({ queryKey: githubKeys.repository(projectId), queryFn: () => getRepository(projectId) });
  const hasRepository = repository.data != null;

  const ownership = useQuery({ queryKey: graphKeys.ownership(projectId), queryFn: () => getOwnership(projectId), enabled: hasRepository });
  const tasks = useQuery({ queryKey: taskKeys.list(projectId), queryFn: () => listProjectTasks(projectId) });
  const events = useQuery({ queryKey: githubKeys.events(projectId), queryFn: () => getEvents(projectId, EVENTS_SAMPLE) });

  const openTasks = useMemo(() => (tasks.data ?? []).filter((task) => task.status !== "done").length, [tasks.data]);
  const doneTasks = (tasks.data?.length ?? 0) - openTasks;
  const trend = useMemo(() => eventsPerDay(events.data ?? []), [events.data]);

  const showFilesFor = useCallback((author: string) => {
    setAuthorFilter(author);
    document.getElementById("ownership")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const loading = repository.isLoading || (hasRepository && ownership.isLoading) || tasks.isLoading || events.isLoading;
  const fileCount = ownership.data?.files.length ?? 0;
  const islands = ownership.data?.knowledgeIslandCount ?? 0;
  const busFactor = ownership.data?.project.busFactor ?? 0;

  return (
    <div className="space-y-6">
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key metrics">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-28 w-full animate-pulse rounded-xl bg-muted" />)
        ) : (
          <>
            <KpiCard
              title="Knowledge islands"
              value={String(islands)}
              hint={fileCount > 0 ? `of ${fileCount} file${fileCount === 1 ? "" : "s"} with history have one owner` : hasRepository ? "No commits ingested yet" : "Connect a repository first"}
              status={islands > 0 ? { status: "warning", label: "Bus-factor risk" } : fileCount > 0 ? { status: "success", label: "Shared" } : undefined}
            />
            <KpiCard
              title="Bus factor"
              value={fileCount > 0 ? String(busFactor) : "—"}
              hint="owners needed to cover half the codebase"
              status={busFactorStatus(busFactor, fileCount > 0)}
            />
            <KpiCard
              title="Open tasks"
              value={String(openTasks)}
              hint={tasks.data && tasks.data.length > 0 ? `${doneTasks} done of ${tasks.data.length}` : "No tasks yet"}
              status={openTasks > 0 ? { status: "processing", label: "In flight" } : undefined}
            />
            <KpiCard
              title="GitHub events"
              value={String(events.data?.length ?? 0)}
              hint={`most recent deliveries, up to ${EVENTS_SAMPLE}`}
              comparison={`${trend.reduce((a, b) => a + b, 0)} in the last ${TREND_DAYS} days`}
              trend={trend}
            />
          </>
        )}
      </section>

      {repository.isLoading ? (
        <div className="h-40 w-full animate-pulse rounded-xl bg-muted" />
      ) : !hasRepository ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <GitBranch className="size-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Knowledge distribution, the debt heatmap, blast radius and impact all come from the code graph. Connect a GitHub
              repository on the Dashboard tab to fill them in.
            </p>
            <Button asChild variant="outline" size="sm">
              <Link href={`/dashboard/projects/${projectId}`}>Go to Dashboard</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <section id="ownership" className="scroll-mt-6">
            <ProjectOwnershipSection projectId={projectId} authorFilter={authorFilter} onAuthorFilterChange={setAuthorFilter} />
          </section>
          <section id="debt">
            <ProjectDebtHeatmapSection projectId={projectId} />
          </section>
          <section id="blast-radius">
            <ProjectBlastRadiusSection projectId={projectId} />
          </section>
          <section id="impact">
            <ProjectImpactSection projectId={projectId} onShowFiles={showFilesFor} />
          </section>
        </>
      )}
      <section id="activity">
        <ProjectActivitySection projectId={projectId} />
      </section>
    </div>
  );
}
