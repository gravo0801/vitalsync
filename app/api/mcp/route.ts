import { NextRequest } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createWorkoutMcpServer } from "@/lib/workoutMcp";
import { isWorkoutApiAuthorized, workoutApiUnauthorizedResponse } from "@/lib/workoutApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!isWorkoutApiAuthorized(request)) return workoutApiUnauthorizedResponse(request);
  const origin = request.headers.get("origin");
  if (origin && ![request.nextUrl.origin, "https://chatgpt.com"].includes(origin)) {
    return Response.json({ error: "Origin is not allowed" }, { status: 403 });
  }
  // Stateless transport: every call works across separate Vercel function instances.
  const server = createWorkoutMcpServer(request.nextUrl.origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

export const DELETE = GET;
