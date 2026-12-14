"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createHunt } from "@/server/hunt-actions";

/** A name is enough; what it's after and its searches are set on its page. */
export function NewHunt() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!open)
    return (
      <Button onClick={() => setOpen(true)}>
        <Plus /> New search
      </Button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createHunt(name);
          if (!r.ok) return void toast.error(r.error);
          router.push(`/hunts/${r.id}?tab=setup`);
        });
      }}
    >
      <Input autoFocus placeholder="e.g. Freelance contracts" value={name} onChange={(e) => setName(e.target.value)} className="w-56" />
      <Button type="submit" disabled={pending || !name.trim()}>
        Create
      </Button>
    </form>
  );
}
