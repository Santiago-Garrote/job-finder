import { runGithub } from "@/server/runs";
import { streamRun } from "@/server/stream";

export async function POST(req: Request) {
  const formData = await req.formData();
  return streamRun((emit) => runGithub(formData, emit));
}
