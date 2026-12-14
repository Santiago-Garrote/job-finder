import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { loadHunts } from "@/server/job-search-queries";
import { NewHunt } from "./new-hunt";

export const metadata: Metadata = { title: "Job search" };

/** Where each hunt stands, as columns; each opens that part of the hunt (see /hunts/[id]). */
const STEPS = [
  { key: "find", label: "Jobs to review", q: "tab=jobs" },
  { key: "send", label: "To send", q: "tab=send" },
  { key: "waiting", label: "Waiting", q: "tab=waiting" },
  { key: "talking", label: "Chats", q: "tab=chats" },
  { key: "closed", label: "Closed", q: "tab=closed" },
] as const;

export default function HuntsPage() {
  return (
    <>
      <PageHeader
        title="Job search"
        description="Your job search, in searches: one per track you're after (a kind of role, full-time or freelance, a country). Each has its own queries, jobs, applications and results."
        actions={<NewHunt />}
      />
      <Suspense fallback={<Loading />}>
        <HuntList />
      </Suspense>
    </>
  );
}

async function HuntList() {
  const hunts = await loadHunts();
  return (
    <Card>
      <CardContent>
        {hunts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No searches yet. Start one with what you&apos;re after, then add its queries.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Search</TableHead>
                {STEPS.map((s) => (
                  <TableHead key={s.key} className="hidden text-right md:table-cell">
                    {s.label}
                  </TableHead>
                ))}
                <TableHead className="text-right">Queries</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {hunts.map((h) => (
                <TableRow key={h.id}>
                  <TableCell className="whitespace-normal">
                    <Link href={`/hunts/${h.id}`} className="font-medium hover:underline">
                      {h.name}
                    </Link>
                    <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                      {h.goal && <span className="line-clamp-1">{h.goal}</span>}
                      {h.paused && <Badge className="bg-muted">paused</Badge>}
                    </div>
                  </TableCell>
                  {STEPS.map((s) => (
                    <TableCell key={s.key} className="hidden text-right tabular-nums md:table-cell">
                      <Link href={`/hunts/${h.id}?${s.q}`} className="hover:underline">
                        {h.steps[s.key] || ""}
                      </Link>
                    </TableCell>
                  ))}
                  <TableCell className="text-right tabular-nums">{h.searches}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
