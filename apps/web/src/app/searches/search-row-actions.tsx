"use client";

import { Pause, Play, Trash2 } from "lucide-react";
import { useTransition } from "react";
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
        onClick={() => confirm("Delete this search? Jobs it found are kept.") && start(() => deleteSearch(id))}
        aria-label="Delete search"
      >
        <Trash2 className="text-destructive" />
      </Button>
    </>
  );
}
