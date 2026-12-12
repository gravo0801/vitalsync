# VitalSync daily workout connection

Endpoint: `https://vitalsync-sigma.vercel.app/api/mcp`

Transport: stateless Streamable HTTP (POST, JSON responses). Authentication:
`Authorization: Bearer <VITALSYNC_GPT_ACTION_KEY>` using the existing production
secret. Do not place that secret in source code, plugin archives, or chat messages.
This endpoint does not implement OAuth. A client must support a securely stored
Bearer header; adding a URL alone to a client that requires OAuth is insufficient.

Tools:

- `get_recent_workouts`: recent completed sessions.
- `get_exercise_history`: exact exercise name, case/spacing insensitive; returns
  strength or cardio history in date order. Distinct exercise names stay distinct.
- `save_confirmed_workout`: append a session after the user approves its summary.
  Use a unique `idempotencyKey` for each session and reuse it for retries. A
  duplicate response returns the originally saved record, without replacing it.

Send the local exercise date explicitly (`YYYY-MM-DD`, Korea time for this user).
Every strength set is a separate array entry. Missing reps default to 15; an
explicit null stays unknown. Unknown loads, speed, duration, distance and incline
remain unknown. `addedWeightPerSideKg` retains plates on each side; machine base
weight must be supplied separately and marked estimated when appropriate.
Keep PT and personal exercise in separate sessions. Never save planned sets.

Existing GPT Actions continue to use `/api/gpt/workout/confirmed` and the existing
OpenAPI schema. They are not automatically converted into an MCP connection.
Likewise, the sample exercise-history plugin is not connected to this server.
Deployment alone does not install the tools into an existing chat.

Server environment: `VITALSYNC_GPT_ACTION_KEY`, `FIREBASE_CLIENT_EMAIL`, and
`FIREBASE_PRIVATE_KEY`. Reads and writes use the service account, independent of
the browser's Firestore permissions. Never loosen Firestore rules for MCP access.

Verification:

```sh
npm test
node --experimental-strip-types --import ./tests/alias-hook.mjs tests/workout-mcp-regression.ts
node --experimental-strip-types --test tests/workoutCsv.test.mjs
npm run build
```

The MCP regression test mocks OAuth and Firestore and never writes real workouts.
After deployment, verify initialize/tools/list using a securely supplied Bearer
header. A real-record write/read test requires an explicitly approved workout;
do not create synthetic production workout records for testing.
