import { Badge } from "@/components/ui/badge";

/** "Easy Apply" or "Company site" for LinkedIn jobs; nothing until the page has been checked. */
export function ApplyMethodBadge({ method }: { method: string | null }) {
  if (method === "easy_apply") return <Badge variant="secondary">Easy Apply</Badge>;
  if (method === "offsite") return <Badge variant="outline">Company site</Badge>;
  return null;
}
