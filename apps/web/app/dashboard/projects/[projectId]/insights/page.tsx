import { ProjectInsightsSection } from "@/components/projects/project-insights-section";

export default async function ProjectInsightsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  return <ProjectInsightsSection projectId={projectId} />;
}
