import { auth } from "@/lib/auth";
import { createOctokit } from "@/lib/github";
import { fetchGoodFirstIssues } from "@/lib/github/issues";
import { z } from "zod";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

// Only initialize if Redis env vars are present (to allow local dev without Redis if needed)
const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
const ratelimit = redisUrl && redisToken
  ? new Ratelimit({
      redis: new Redis({
        url: redisUrl,
        token: redisToken,
      }),
      limiter: Ratelimit.fixedWindow(10, "10 s"),
    })
  : null;

const requestSchema = z.object({
  languages: z.array(z.string()),
  page: z.number().int().positive().optional().default(1)
});

export async function POST(req: Request) {
  // Rate limiting based on IP or a generic token
  if (ratelimit) {
    const ip = req.headers.get("x-forwarded-for") ?? "127.0.0.1";
    const { success } = await ratelimit.limit(ip);
    if (!success) {
      return Response.json({ error: "Too many requests" }, { status: 429 });
    }
  }

  const session = await auth();
  if (!session?.accessToken) {
    return Response.json({ issues: [], reposWithIssues: 0 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parseResult = requestSchema.safeParse(body);
  if (!parseResult.success) {
    return Response.json({ error: "Invalid request payload", details: parseResult.error.format() }, { status: 400 });
  }

  const { languages, page } = parseResult.data;

  const octokit = createOctokit(session.accessToken);
  const feed = await fetchGoodFirstIssues(octokit, languages, { page }).catch(
    () => ({ issues: [], reposWithIssues: 0 })
  );

  return Response.json(feed);
}
