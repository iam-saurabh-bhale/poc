import { prisma } from "@/lib/prisma";

// There is no built-in cap on how long Call/Metric/Alert rows live —
// without this, they'd grow forever. Runs on a timer (see
// instrumentation.ts): deletes Call/Metric rows, and resolved Alerts,
// older than DATA_RETENTION_DAYS. Open Alerts are kept regardless of
// age — they represent a still-active issue, not history. Rule and
// Credential/AccessKey rows are config, not time-series data, and are
// never pruned here.

const RETENTION_DAYS = Number(process.env.DATA_RETENTION_DAYS ?? 30);

export async function pruneOldData(): Promise<void> {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const [calls, metrics, alerts] = await Promise.all([
    prisma.call.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    prisma.metric.deleteMany({ where: { timestamp: { lt: cutoff } } }),
    prisma.alert.deleteMany({ where: { status: "resolved", resolvedAt: { lt: cutoff } } }),
  ]);

  if (calls.count || metrics.count || alerts.count) {
    console.log(
      `[retention] pruned ${calls.count} Call, ${metrics.count} Metric, ${alerts.count} resolved Alert row(s) older than ${RETENTION_DAYS}d`
    );
  }
}
