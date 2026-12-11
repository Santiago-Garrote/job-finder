"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KIND_LABEL } from "@/lib/outreach";
import { createCampaign } from "@/server/outreach-actions";

export const selectClass =
  "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

/** A name and a kind; everything else is filled in on the campaign's page. */
export function NewCampaign() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("sales");
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!open)
    return (
      <Button onClick={() => setOpen(true)}>
        <Plus /> New campaign
      </Button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createCampaign({ name, kind });
          if (!r.ok) return void toast.error(r.error);
          router.push(`/campaigns/${r.id}`);
        });
      }}
    >
      <Input autoFocus placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} className="w-48" />
      <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)}>
        {Object.entries(KIND_LABEL)
          .filter(([k]) => k !== "job_search")
          .map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
      </select>
      <Button type="submit" disabled={pending || !name.trim()}>
        Create
      </Button>
    </form>
  );
}
