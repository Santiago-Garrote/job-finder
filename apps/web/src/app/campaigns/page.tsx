import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KIND_LABEL, STAGE, STAGES } from "@/lib/outreach";
import { loadCampaigns } from "@/server/outreach-queries";
import { NewCampaign } from "./new-campaign";

export const metadata: Metadata = { title: "Prospecting" };

export default function CampaignsPage() {
  return (
    <>
      <PageHeader
        title="Prospecting"
        description="Find people who might want what you offer and write to them: who it's for, who they are, what each one gets, and where each conversation stands."
        actions={<NewCampaign />}
      />
      <Suspense fallback={<Loading />}>
        <CampaignList />
      </Suspense>
    </>
  );
}

async function CampaignList() {
  const rows = await loadCampaigns();
  return (
    <Card>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No campaigns yet. Start one with what you offer and who it&apos;s for.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campaign</TableHead>
                {STAGES.map((s) => (
                  <TableHead key={s} className="hidden text-right md:table-cell">
                    {STAGE[s]!.label}
                  </TableHead>
                ))}
                <TableHead className="text-right">Targets</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>
                    <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                      {c.name}
                    </Link>
                    <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                      {KIND_LABEL[c.kind]}
                      {c.paused && <Badge className="bg-muted">paused</Badge>}
                      {c.dryRun && <Badge className="bg-muted">dry run</Badge>}
                    </div>
                  </TableCell>
                  {STAGES.map((s) => (
                    <TableCell key={s} className="hidden text-right tabular-nums md:table-cell">
                      {c.byStage[s] || ""}
                    </TableCell>
                  ))}
                  <TableCell className="text-right tabular-nums">{c.total}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
