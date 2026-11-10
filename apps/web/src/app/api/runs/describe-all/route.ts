import { runFetchAll } from "@/server/runs";
import { streamRun } from "@/server/stream";

export async function POST(req: Request) {
  const formData = await req.formData();
  return streamRun((emit) => runFetchAll(formData, emit, "descriptions"));
}
