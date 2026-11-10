"use client";

import { Loader2, Upload } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { answerQuestionWithFile } from "@/server/actions";

/**
 * Answer an upload question (transcripts, a certificate) with a file. It's stored once and
 * reused for every form that asks for the same document.
 */
export function DocumentUpload({
  questionId,
  inputId,
  onSaved,
}: {
  questionId: string;
  inputId: string;
  onSaved: (answer: string, restarted: number) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [saving, start] = useTransition();
  const save = () =>
    start(async () => {
      if (!file) return;
      const fd = new FormData();
      fd.set("id", questionId);
      fd.set("file", file);
      const res = await answerQuestionWithFile(fd);
      if (!res.ok) return void toast.error(res.error);
      toast.success(
        res.requeued
          ? `Uploaded. ${res.requeued} application${res.requeued === 1 ? "" : "s"} waiting on it will start again within a minute.`
          : "Uploaded; it'll be used whenever a form asks for it",
      );
      onSaved(res.answer, res.requeued);
    });
  return (
    <div className="flex flex-wrap gap-2">
      <Input
        id={inputId}
        type="file"
        className="max-w-md"
        accept=".pdf,.doc,.docx,.rtf,.txt,.csv,.png,.jpg,.jpeg"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      <Button type="button" size="sm" disabled={saving || !file} onClick={save}>
        {saving ? <Loader2 className="animate-spin" /> : <Upload />} Upload
      </Button>
    </div>
  );
}
