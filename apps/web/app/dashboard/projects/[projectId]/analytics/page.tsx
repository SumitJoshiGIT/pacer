import { redirect } from "next/navigation";

// Analytics and Insights merged into one page (see project-insights-section.tsx)
// — this route only redirects old bookmarks, the same way /code-graph does.
export default async function ProjectAnalyticsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  redirect(`/dashboard/projects/${projectId}/insights`);
}
