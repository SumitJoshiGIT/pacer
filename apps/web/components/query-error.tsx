import { Card, CardContent } from "./ui/card";
import { Button } from "./ui/button";

/** For a failed query, so a 500 doesn't read as "nothing here yet". */
export function QueryError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <Card>
      <CardContent className="flex items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">Couldn&apos;t load {what}.</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </CardContent>
    </Card>
  );
}
