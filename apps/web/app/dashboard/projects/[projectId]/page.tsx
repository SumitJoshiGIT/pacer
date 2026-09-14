import { ProjectOverviewHeader } from "@/components/projects/project-overview-header";
import { ProjectGithubSection } from "@/components/projects/project-github-section";

export default async function ProjectDashboardPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  return (
    <div className="space-y-6">
      <ProjectOverviewHeader projectId={projectId} />
      <ProjectGithubSection projectId={projectId} />
    </div>
  );
}
