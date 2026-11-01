"use client";

import { Button } from "../../components/ui/button";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">This page hit an unexpected error.</p>
      <Button size="sm" onClick={reset}>
        Try again
      </Button>
    </main>
  );
}
