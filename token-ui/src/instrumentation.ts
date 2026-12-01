// Next.js calls register() once when the server process starts, before
// handling any requests — the right place for a background interval,
// since routes only run on demand and might never be hit at all.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { evaluateAllRules } = await import("@/lib/rules");
  const { pruneOldData } = await import("@/lib/retention");

  const EVALUATE_INTERVAL_MS = 30_000;
  setInterval(() => {
    evaluateAllRules().catch((err) => console.error("[rules] evaluation tick failed:", err));
  }, EVALUATE_INTERVAL_MS);
  console.log(`[rules] evaluating active rules every ${EVALUATE_INTERVAL_MS / 1000}s`);

  const RETENTION_INTERVAL_MS = 60 * 60_000;
  pruneOldData().catch((err) => console.error("[retention] initial prune failed:", err));
  setInterval(() => {
    pruneOldData().catch((err) => console.error("[retention] prune tick failed:", err));
  }, RETENTION_INTERVAL_MS);
  console.log(`[retention] pruning data older than ${process.env.DATA_RETENTION_DAYS ?? 30}d every ${RETENTION_INTERVAL_MS / 60_000}m`);
}
