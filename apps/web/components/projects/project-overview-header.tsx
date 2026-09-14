"use client";

import { useOrgsPicker } from "@/lib/use-orgs-picker";
import { useProject } from "@/lib/use-project";
import { StatusChip, type Status } from "@/components/status-chip";
import { ApiError } from "@/lib/api-client";
import type { ProjectStatus } from "@/lib/projects-api";

const PROJECT_STATUS_CHIP: Record<ProjectStatus, { status: Status; label: string }> = {
  draft: { status: "warning", label: "Draft" },
  active: { status: "success", label: "Active" },
  archived: { status: "neutral", label: "Archived" },
};

function toErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/**
 * Name/status/org/description for a project — shown once, on the project
 * dashboard tab only (not repeated across every tab; see project-shell.tsx,
 * which used to render this on every route under [projectId]/*).
 */
export function ProjectOverviewHeader({ projectId }: { projectId: string }) {
  const orgsPicker = useOrgsPicker();
  const orgs = orgsPicker.data?.items ?? [];
  const query = useProject(projectId);

  if (query.isLoading) {
    return (
      <div className="space-y-1.5">
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return <p className="text-sm text-destructive">{query.error ? toErrorMessage(query.error) : "Project not found."}</p>;
  }

  const project = query.data;
  const org = orgs.find((o) => o.id === project.orgId);
  const chip = PROJECT_STATUS_CHIP[project.status];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{project.name}</h1>
        <StatusChip status={chip.status} label={chip.label} />
      </div>
      <p className="text-sm text-muted-foreground">{org?.name ?? project.orgId}</p>
      {project.description && <p className="max-w-2xl text-sm text-muted-foreground">{project.description}</p>}
    </div>
  );
}
