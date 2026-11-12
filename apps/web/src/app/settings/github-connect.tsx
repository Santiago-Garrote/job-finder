"use client";

import { Copy, ExternalLink, GitBranch, Loader2, Unplug } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { checkGithubConnect, connectGithub, disconnectGithub } from "@/server/github-actions";

type Pending = { userCode: string; verificationUri: string; interval: number; expiresAt: string };

/** Connect GitHub: a code to type at github.com/login/device, checked every few seconds until you have. */
export function GithubConnect({ login }: { login: string | null }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [pending, setPending] = useState<Pending | null>(null);
  const interval = useRef(5);

  useEffect(() => {
    if (!pending) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      const r = await checkGithubConnect();
      if (stop) return;
      if (!r.ok) {
        toast.error(r.error);
        return setPending(null);
      }
      if (r.state === "connected") {
        toast.success(`GitHub connected as ${r.login}`);
        setPending(null);
        return router.refresh();
      }
      if (r.state !== "pending") {
        toast.error(r.state === "denied" ? "You declined on GitHub." : "The code expired; start again.");
        return setPending(null);
      }
      if (r.interval) interval.current = r.interval;
      timer = setTimeout(tick, interval.current * 1000);
    };
    timer = setTimeout(tick, interval.current * 1000);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pending, router]);

  if (login) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Connected as <span className="font-medium">{login}</span>
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            start(async () => {
              await disconnectGithub();
              toast.success("GitHub disconnected here. Revoke it on GitHub too if you want it cut off there.");
              router.refresh();
            })
          }
        >
          <Unplug /> Disconnect
        </Button>
      </div>
    );
  }

  if (pending) {
    return (
      <div className="grid gap-2 rounded-lg border p-3">
        <p>
          Open{" "}
          <a href={pending.verificationUri} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
            {pending.verificationUri.replace(/^https:\/\//, "")} <ExternalLink className="inline size-3.5" />
          </a>{" "}
          and type this code:
        </p>
        <div className="flex items-center gap-2">
          <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-lg tracking-widest">{pending.userCode}</code>
          <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(pending.userCode).then(() => toast.success("Copied"))}>
            <Copy /> Copy
          </Button>
        </div>
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Waiting for you on GitHub (the code works until{" "}
          {new Date(pending.expiresAt).toLocaleTimeString()})…
        </p>
      </div>
    );
  }

  return (
    <Button
      size="sm"
      className="w-fit"
      disabled={busy}
      onClick={() =>
        start(async () => {
          const r = await connectGithub();
          if (!r.ok) return void toast.error(r.error);
          interval.current = r.interval;
          setPending(r);
          window.open(r.verificationUri, "_blank", "noreferrer");
        })
      }
    >
      {busy ? <Loader2 className="animate-spin" /> : <GitBranch />} Connect GitHub
    </Button>
  );
}
