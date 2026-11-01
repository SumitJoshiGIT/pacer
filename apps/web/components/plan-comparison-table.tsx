import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

// Mirrors the plans seeded in infra/postgres/init.sql, the prices BillingService
// actually charges. Update both together. Total is base + token price; BYOM
// drops the token price.
const plans = [
  { name: "Starter", price: "₹2,499", byomPrice: "₹2,349", tokens: "2M" },
  { name: "Growth", price: "₹6,499", byomPrice: "₹6,099", tokens: "6M" },
  { name: "Team", price: "₹12,499", byomPrice: "₹11,499", tokens: "15M" },
];

const rows = [
  { feature: "Monthly price", value: (plan: (typeof plans)[number]) => plan.price },
  { feature: "With your own model key", value: (plan: (typeof plans)[number]) => plan.byomPrice },
  { feature: "AI tokens included per month", value: (plan: (typeof plans)[number]) => plan.tokens },
  { feature: "Free trial", value: () => "7 days" },
];

export function PlanComparisonTable() {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40">
            <TableHead>Feature</TableHead>
            {plans.map((plan) => (
              <TableHead key={plan.name}>{plan.name}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.feature}>
              <TableCell className="font-medium">{row.feature}</TableCell>
              {plans.map((plan) => (
                <TableCell key={plan.name}>{row.value(plan)}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
