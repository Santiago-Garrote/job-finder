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
            "Delete this search and the jobs it found, with their queued applications? Jobs you've applied to, or that are waiting on you, are kept.",
          ) &&
          start(async () => {
            const { deleted, kept } = await deleteSearch(id);
            toast.success(`Deleted the search and ${deleted} job${deleted === 1 ? "" : "s"}${kept ? `; kept ${kept} you've applied to or that wait on you` : ""}.`);
          })
        }
        aria-label="Delete search"
      >
        <Trash2 className="text-destructive" />
      </Button>
    </>
  );
}
