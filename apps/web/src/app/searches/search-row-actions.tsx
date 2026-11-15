"use client";

import { Pause, Play, Trash2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { deleteSearch, setSearchEnabled } from "@/server/search-actions";

export function SearchRowActions({ id, enabled }: { id: string; enabled: boolean }) {
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={pending}
        onClick={() => start(() => setSearchEnabled(id, !enabled))}
        aria-label={enabled ? "Pause schedule" : "Resume schedule"}
        title={enabled ? "Pause schedule" : "Resume schedule"}
      >
        {enabled ? <Pause /> : <Play />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={pending}
        onClick={() =>
          confirm(
            "Delete this search and everything it found that was never sent: its jobs, and their applications that are queued, waiting on you, unconfirmed, failed or dry runs, with their screenshots? Applications that were sent, or that a company replied about, are kept.",
          ) &&
          start(async () => {
            const { deleted, kept, applications } = await deleteSearch(id);
            toast.success(
              `Deleted the search, ${deleted} job${deleted === 1 ? "" : "s"} and ${applications} unsent application${applications === 1 ? "" : "s"}${kept ? `; kept ${kept} that went out` : ""}.`,
            );
          })
        }
        aria-label="Delete search"
      >
        <Trash2 className="text-destructive" />
      </Button>
    </>
  );
}
