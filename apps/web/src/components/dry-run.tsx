import { loadDryRuns } from "@/server/queries";
import { DryRunStrip } from "./dry-run-strip";

export async function DryRun() {
  const items = await loadDryRuns();
  return items.length ? <DryRunStrip items={items} /> : null;
}
