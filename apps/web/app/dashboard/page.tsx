"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { KpiCard } from "../../components/kpi-card";
import { QueryError } from "../../components/query-error";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { listOrgs, orgKeys } from "../../lib/orgs-api";
import { listProjects, projectKeys } from "../../lib/projects-api";

const onboardingSteps = [
  "Create an organization and a project",
  "Install the GitHub App from the project's settings",
  "Connect a repository; indexing starts on its own",
  "Ownership history and discussions follow once the tree is ready",
];

export default function DashboardPage() {
  const orgsQuery = useQuery({ queryKey: orgKeys.list(), queryFn: () => listOrgs() });
  const projectsQuery = useQuery({ queryKey: projectKeys.list(), queryFn: () => listProjects() });
  const failed = orgsQuery.isError || projectsQuery.isError;
  const count = (total: number | undefined) => (total === undefined ? "—" : String(total));

  return (
    <main className="p-8">
      <div className="mx-auto max-w-7xl space-y-8">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Your organizations and projects on Pacer.</p>
        </header>

        {failed ? (
          <QueryError
            what="your overview"
            onRetry={() => {
              void orgsQuery.refetch();
              void projectsQuery.refetch();
            }}
          />
        ) : (
          <section className="grid gap-4 md:grid-cols-2">
            <KpiCard title="Organizations" value={count(orgsQuery.data?.total)} hint="You're a member of" />
            <KpiCard title="Projects" value={count(projectsQuery.data?.total)} hint="You can open" />
          </section>
        )}

        <section className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Recent projects</CardTitle>
            </CardHeader>
            <CardContent>
              {projectsQuery.data?.items.length ? (
                <ul className="space-y-1.5 text-sm">
                  {projectsQuery.data.items.slice(0, 5).map((project) => (
                    <li key={project.id}>
                      <Link href={`/dashboard/projects/${project.id}`} className="hover:underline">
                        {project.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No projects yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Getting started</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="list-inside list-decimal space-y-2 text-sm text-muted-foreground">
                {onboardingSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}
