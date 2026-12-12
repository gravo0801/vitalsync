import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { listWorkoutRecords, saveConfirmedWorkout, workoutApiPayload } from "@/lib/workoutRepository";

const metric = z.number().finite().nonnegative().nullable().optional();
const strengthSet = z.object({
  weightKg: metric.describe("Confirmed total load only; omit if unknown."),
  reps: z.number().int().positive().nullable().optional().describe("Omitted means 15 reps; null means explicitly unrecorded."),
  addedWeightPerSideKg: metric.describe("Plate weight on EACH side. Do not convert it into total machine weight."),
  addedWeightKg: metric.describe("Total added plates, only when explicitly given as a total."),
  machineBaseWeightKg: metric,
  machineBaseWeightEstimated: z.boolean().optional(),
  estimated: z.boolean().optional(),
  notes: z.string().max(2000).optional(),
});

export const confirmedWorkoutSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Use a real calendar date"),
  confirmedByUser: z.literal(true).describe("Only true AFTER the user approves the completed session summary. Plans are not completed workouts."),
  idempotencyKey: z.string().trim().min(1).max(160).describe("Stable unique key for this session; reuse on retries, use a new key for a different session."),
  category: z.enum(["PT", "personal"]),
  type: z.string().max(100).optional(),
  duration: metric,
  durationEstimated: z.boolean().optional(),
  ptNumber: z.number().int().positive().optional(),
  notes: z.string().max(10000).optional(),
  exercises: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    sets: z.array(strengthSet).min(1).max(100),
    notes: z.string().max(2000).optional(),
  })).max(100).default([]),
  cardioExercises: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    durationMin: metric,
    speedKmh: metric,
    distanceKm: metric,
    inclinePercent: metric,
    estimated: z.boolean().optional(),
    notes: z.string().max(2000).optional(),
  })).max(100).default([]),
}).refine(value => value.exercises.length + value.cardioExercises.length > 0, "Include at least one completed exercise");

function result(value: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value };
}

function exerciseKey(name: string) {
  return name.toLowerCase().replace(/[\s_-]+/g, "");
}

export function createWorkoutMcpServer(origin: string) {
  const server = new McpServer({ name: "vitalsync", version: "1.0.0" }, {
    instructions: "실제 VitalSync 운동기록입니다. 종목을 들으면 먼저 get_exercise_history로 마지막 기록을 안내하세요. 반복수 생략은 15회, 나머지 미기록 값은 추정하지 마세요. 양쪽 각각 중량과 PT/개인을 구분하세요. 예정과 완료를 구분하고 종료 요약 후 사용자 저장 확인을 받은 뒤에만 save_confirmed_workout을 호출하세요. 서버 응답이 성공하기 전에는 저장됐다고 말하지 마세요.",
  });

  server.registerTool("get_recent_workouts", {
    description: "실제 VitalSync 최근 운동 세션 조회. 운동 시작 시 기존 기록 확인에 사용합니다.",
    inputSchema: { limit: z.number().int().min(1).max(20).default(5) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ limit }) => {
    try {
      const workouts = await listWorkoutRecords();
      return result({ ok: true, sessions: workouts.slice(0, limit).map(workout => workoutApiPayload(workout, origin)) });
    } catch { return { ...result({ ok: false, message: "운동기록 조회에 실패했습니다." }), isError: true }; }
  });

  server.registerTool("get_exercise_history", {
    description: "종목명을 입력받으면 실제 서버에서 최신 중량·횟수·세트와 날짜를 먼저 조회합니다. fixed pulldown, lat pulldown 등 다른 종목을 합치지 마세요.",
    inputSchema: { exercise: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(20).default(5) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ exercise, limit }) => {
    try {
      const workouts = await listWorkoutRecords();
      const key = exerciseKey(exercise);
      const history = workouts.flatMap(workout => [
        ...(workout.exercises ?? []).filter(item => exerciseKey(item.name) === key).map(item => ({ date: workout.date, category: workout.category, workoutId: workout.id, exercise: item })),
        ...(workout.cardioExercises ?? []).filter(item => exerciseKey(item.name) === key).map(item => ({ date: workout.date, category: workout.category, workoutId: workout.id, exercise: item })),
      ]).slice(0, limit);
      return result({ ok: true, exercise, found: history.length > 0, history });
    } catch { return { ...result({ ok: false, message: "종목 이력 조회에 실패했습니다." }), isError: true }; }
  });

  server.registerTool("save_confirmed_workout", {
    description: "사용자가 종료 요약을 확인하고 저장에 동의한 실제 완료 운동만 VitalSync에 누적합니다. 예정 세트는 저장하지 않습니다. 누락 반복수만 15회로 적용하며 나머지는 추정하지 않습니다. 재시도에는 동일 idempotencyKey를 사용합니다.",
    inputSchema: confirmedWorkoutSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (payload) => {
    try {
      const saved = await saveConfirmedWorkout({
        ...payload,
        source: "chatgpt-mcp",
        exercises: payload.exercises.map((exercise, index) => ({
          ...exercise,
          id: `strength-${index + 1}`,
          sets: exercise.sets.map((set, setIndex) => ({ ...set, weightKg: set.weightKg ?? null, reps: set.reps === undefined ? 15 : set.reps, setNumber: setIndex + 1 })),
        })),
      }, payload.idempotencyKey);
      return result({ ok: true, status: saved.status, workout: workoutApiPayload(saved.workout, origin) });
    } catch { return { ...result({ ok: false, message: "운동기록을 저장하지 못했습니다. 저장 완료로 처리하지 말고 동일 키로 재시도하세요." }), isError: true }; }
  });
  return server;
}
