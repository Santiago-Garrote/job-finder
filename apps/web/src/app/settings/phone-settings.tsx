"use client";

import { Bell, Smartphone, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { pairPhone, sendPhoneTest, unpairPhone } from "@/server/phone-actions";

export interface PhoneRow {
  id: string;
  name: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  connected: boolean;
}

/** "Pair a phone": a QR code for the phone's camera, valid 10 minutes. */
export function PhonePairing() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [pairing, setPairing] = useState<Awaited<ReturnType<typeof pairPhone>> | null>(null);
  return (
    <div className="grid gap-3">
      <Button
        size="sm"
        variant="outline"
        className="w-fit"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setPairing(await pairPhone());
            // The new phone shows up in the list once it pairs.
            setTimeout(() => router.refresh(), 30_000);
          })
        }
      >
        <Smartphone /> {pairing ? "New code" : "Pair a phone"}
      </Button>
      {pairing && (
        <div className="flex flex-wrap items-start gap-4 rounded-lg border p-3">
          <img src={pairing.qr} alt="Pairing QR code" width={240} height={240} className="rounded bg-white" />
          <div className="grid gap-1 text-sm">
            <p>Scan it with the phone&apos;s camera; it opens the app, which pairs by itself.</p>
            <p className="text-muted-foreground">
              Or enter it by hand: server <code className="font-mono text-xs">{pairing.url}</code>, code{" "}
              <code className="font-mono text-xs font-semibold">{pairing.code}</code>
            </p>
            <p className="text-xs text-muted-foreground">Valid until {new Date(pairing.expiresAt).toLocaleTimeString()}, for one phone.</p>
          </div>
        </div>
      )}
    </div>
  );
}

const ago = (d: Date | null) => {
  if (!d) return "never";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  return min < 1 ? "just now" : min < 60 ? `${min} min ago` : new Date(d).toLocaleString();
};

export function PhoneList({ phones }: { phones: PhoneRow[] }) {
  const [pending, start] = useTransition();
  if (!phones.length) return <p className="text-muted-foreground">No phones paired yet.</p>;
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1">
        {phones.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
            <span>
              <span className="font-medium">{p.name}</span>{" "}
              <span className={p.connected ? "text-success" : "text-muted-foreground"}>
                · {p.connected ? "connected" : `last seen ${ago(p.lastSeenAt)}`}
              </span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                if (!confirm(`Unpair ${p.name}? It stops getting notes until it's paired again.`)) return;
                start(async () => {
                  await unpairPhone(p.id);
                  toast.success(`${p.name} unpaired`);
                });
              }}
            >
              <Trash2 /> Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="outline"
        className="w-fit"
        disabled={pending}
        onClick={() =>
          start(async () => {
            await sendPhoneTest();
            toast.success("Test sent: connected phones get it within a few seconds.");
          })
        }
      >
        <Bell /> Send test
      </Button>
    </div>
  );
}
