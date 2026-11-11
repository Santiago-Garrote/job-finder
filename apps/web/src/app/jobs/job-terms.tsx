import type { Engagement, Pay } from "@jf/core";
import { Badge } from "@/components/ui/badge";
import { formatPay } from "@/lib/format";
import { ENGAGEMENT_LABEL } from "../searches/search-value";

/** Kind of work (full-time is the usual case, so it isn't shown) and stated pay. */
export function JobTerms({ engagement, pay }: { engagement: Engagement[]; pay: Pay | null }) {
  const shown = engagement.filter((e) => e !== "full_time" || engagement.length > 1);
  return (
    <>
      {shown.map((e) => (
        <Badge key={e} variant="outline">
          {ENGAGEMENT_LABEL[e]}
        </Badge>
      ))}
      {pay && <span title={pay.maxUsd ?? pay.minUsd ? `≈ $${Math.round(pay.maxUsd ?? pay.minUsd ?? 0)} USD` : undefined}>{formatPay(pay)}</span>}
    </>
  );
}
