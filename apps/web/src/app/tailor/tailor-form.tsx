"use client";

import { Loader2, Wand2 } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { tailorAction } from "@/server/actions";

export function TailorForm() {
  const [state, action, pending] = useActionState(tailorAction, {});
  return (
    <Card>
      <CardContent>
        <form action={action} className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="company">Company</Label>
            <Input id="company" name="company" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="title">Job title</Label>
            <Input id="title" name="title" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="url">Posting URL (optional)</Label>
            <Input id="url" name="url" type="url" placeholder="https://…" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lang">CV language</Label>
            <select
              id="lang"
              name="lang"
              defaultValue="en"
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30"
            >
              <option value="en">English</option>
              <option value="es">Español</option>
            </select>
            <p className="text-xs text-muted-foreground">Section headings and dates. Content stays in your profile&apos;s language.</p>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="description">Job description</Label>
            <Textarea id="description" name="description" required minLength={100} className="min-h-72" />
          </div>
          {state.error && (
            <p role="alert" className="text-sm text-destructive sm:col-span-2">
              {state.error}
            </p>
          )}
          <Button type="submit" disabled={pending} className="w-fit">
            {pending ? <Loader2 className="animate-spin" /> : <Wand2 />}
            {pending ? "Tailoring… (about a minute)" : "Tailor CV"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
