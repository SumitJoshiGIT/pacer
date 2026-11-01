export default function DashboardLoading() {
  return (
    <main className="p-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-32 w-full animate-pulse rounded-xl bg-muted" />
      </div>
    </main>
  );
}
