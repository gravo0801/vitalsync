import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import { POST, GET } from "@/app/api/mcp/route";
import { setLoadLabel, summarizeSets } from "@/lib/workoutCalculations";

const env = { ...process.env };
const originalFetch = globalThis.fetch;
const records = new Map<string, unknown>();
let writes = 0;
const calls: string[] = [];
process.env.VITALSYNC_GPT_ACTION_KEY = "mcp-test-key";
process.env.FIREBASE_CLIENT_EMAIL = "test@example.invalid";
process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

globalThis.fetch = async (input, init) => {
  const url = String(input);
  calls.push(url);
  if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "test-token", expires_in: 3600 });
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
  if (url.includes(":runQuery")) return Response.json([...records.values()].map(document => ({ document })));
  const id = new URL(url).pathname.split("/").pop()!;
  if (init?.method === "PATCH") {
    writes++;
    const document = { name: `projects/test/databases/(default)/documents/workouts/${id}`, ...JSON.parse(String(init.body)) };
    records.set(id, document);
    return Response.json(document);
  }
  return records.has(id) ? Response.json(records.get(id)) : new Response(null, { status: 404 });
};

async function rpc(method: string, params = {}, options: { token?: string; origin?: string } = {}) {
  return POST(new NextRequest("https://vitalsync-sigma.vercel.app/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      authorization: `Bearer ${options.token ?? "mcp-test-key"}`,
      ...(options.origin ? { origin: options.origin } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
}

async function main() {
  assert.equal((await rpc("tools/list", {}, { token: "wrong" })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await rpc("tools/list", {}, { origin: "https://evil.invalid" })).status, 403);
  assert.equal(GET().status, 405);
  const initialized = await (await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } })).json();
  assert.equal(initialized.result.serverInfo.name, "vitalsync");
  const listed = await (await rpc("tools/list")).json();
  assert.equal(listed.result.tools.length, 3);
  const payload = {
    date: "2026-12-12", confirmedByUser: true, idempotencyKey: "session-one", category: "personal",
    exercises: [{ name: "Leg press", sets: [{ addedWeightPerSideKg: 20 }, { addedWeightPerSideKg: 20, reps: 12 }] }],
    cardioExercises: [{ name: "러닝머신", durationMin: 30 }],
  };
  for (const invalid of [{ ...payload, confirmedByUser: false }, { ...payload, date: "2026-02-30" }, { ...payload, exercises: [], cardioExercises: [] }]) {
    const rejected = await (await rpc("tools/call", { name: "save_confirmed_workout", arguments: invalid })).json();
    assert.equal(rejected.result.isError, true);
    assert.equal(writes, 0);
  }
  const saved = await (await rpc("tools/call", { name: "save_confirmed_workout", arguments: payload })).json();
  assert.equal(saved.result.structuredContent.status, "created");
  const workout = saved.result.structuredContent.workout;
  assert.equal(workout.exercises[0].sets[0].reps, 15);
  assert.equal(workout.exercises[0].sets[1].reps, 12);
  assert.equal(workout.exercises[0].sets[0].addedWeightPerSideKg, 20);
  assert.equal(workout.exercises[0].sets[0].weightKg, null);
  assert.equal(workout.cardioExercises[0].speedKmh, null);
  assert.match(setLoadLabel(workout.exercises[0].sets[0]), /양쪽 각각 20kg/);
  assert.equal(summarizeSets([{ weightKg: null, reps: 15, addedWeightPerSideKg: 10 }, { weightKg: null, reps: 15, addedWeightPerSideKg: 20 }]).split(" / ").length, 2);
  const duplicate = await (await rpc("tools/call", { name: "save_confirmed_workout", arguments: payload })).json();
  assert.equal(duplicate.result.structuredContent.status, "duplicate");
  assert.equal(writes, 1);
  const history = await (await rpc("tools/call", { name: "get_exercise_history", arguments: { exercise: "leg press" } })).json();
  assert.equal(history.result.structuredContent.history[0].exercise.sets[0].addedWeightPerSideKg, 20);
  const cardio = await (await rpc("tools/call", { name: "get_exercise_history", arguments: { exercise: "러닝머신" } })).json();
  assert.equal(cardio.result.structuredContent.history[0].exercise.durationMin, 30);
  const recent = await (await rpc("tools/call", { name: "get_recent_workouts", arguments: {} })).json();
  assert.equal(recent.result.structuredContent.sessions.length, 1);
  console.log("PASS MCP initialize, tools, authorization, origin, validation, confirmed save, defaults, per-side load, retry, strength/cardio history and recent sessions");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  globalThis.fetch = originalFetch;
  for (const key of ["VITALSYNC_GPT_ACTION_KEY", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"]) {
    if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
  }
});
