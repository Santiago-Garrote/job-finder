"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

type TextProps = Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  label: string;
  hint?: string;
  value: string | undefined;
  onChange: (v: string) => void;
};

export function TextField({ label, hint, value, onChange, className, ...rest }: TextProps) {
  return (
    <Field label={label} hint={hint} className={className}>
      {(id) => <Input id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...rest} />}
    </Field>
  );
}

export function TextAreaField({
  label,
  hint,
  value,
  onChange,
  rows = 3,
  className,
}: {
  label: string;
  hint?: string;
  value: string | undefined;
  onChange: (v: string) => void;
  rows?: number;
  className?: string;
}) {
  return (
    <Field label={label} hint={hint} className={className}>
      {(id) => <Textarea id={id} rows={rows} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

/**
 * Comma-separated list. Keeps the raw text while typing (so "Spring Boot" can be
 * typed) and commits the parsed list on blur.
 */
export function TagInput({
  label,
  hint,
  value,
  onChange,
  placeholder,
  className,
}: {
  label: string;
  hint?: string;
  value: string[] | undefined;
  onChange: (v: string[]) => void;
  placeholder?: string;
  className?: string;
}) {
  const joined = (value ?? []).join(", ");
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field label={label} hint={hint} className={className}>
      {(id) => (
        <Input
          id={id}
          placeholder={placeholder}
          value={draft ?? joined}
          onFocus={() => setDraft(joined)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== null) {
              onChange([...new Set(draft.split(",").map((s) => s.trim()).filter(Boolean))]);
            }
            setDraft(null);
          }}
        />
      )}
    </Field>
  );
}

/** Reorder / remove buttons for one item of a list. */
export function ItemControls({
  index,
  count,
  onMove,
  onRemove,
  what,
}: {
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onRemove: () => void;
  what: string;
}) {
  return (
    <div className="flex shrink-0 gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={index === 0}
        onClick={() => onMove(index, index - 1)}
        aria-label={`Move ${what} up`}
      >
        <ArrowUp />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={index === count - 1}
        onClick={() => onMove(index, index + 1)}
        aria-label={`Move ${what} down`}
      >
        <ArrowDown />
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" onClick={onRemove} aria-label={`Remove ${what}`}>
        <Trash2 className="text-destructive" />
      </Button>
    </div>
  );
}

export function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onClick} className="w-fit">
      <Plus /> {children}
    </Button>
  );
}

export function move<T>(list: T[], from: number, to: number): void {
  const [item] = list.splice(from, 1);
  if (item !== undefined) list.splice(to, 0, item);
}
