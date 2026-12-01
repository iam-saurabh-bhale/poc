import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [totalCalls, recentCalls, errorCalls, tokenSum, costSum, latencyAvg, byKey] = await Promise.all([
    prisma.call.count({ where: { createdAt: { gte: since24h } } }),
    prisma.call.findMany({
      take: 25,
      orderBy: { createdAt: "desc" },
      include: { accessKey: { select: { owner: true, credential: { select: { name: true, provider: true } } } } },
    }),
    prisma.call.count({ where: { createdAt: { gte: since24h }, status: "error" } }),
    prisma.metric.aggregate({ where: { name: "tokens", timestamp: { gte: since24h } }, _sum: { value: true } }),
    prisma.metric.aggregate({ where: { name: "cost_usd", timestamp: { gte: since24h } }, _sum: { value: true } }),
    prisma.metric.aggregate({ where: { name: "latency_ms", timestamp: { gte: since24h } }, _avg: { value: true } }),
    prisma.call.groupBy({
      by: ["accessKeyId"],
      where: { createdAt: { gte: since24h } },
      _count: { _all: true },
    }),
  ]);

  const accessKeys = await prisma.accessKey.findMany({
    where: { id: { in: byKey.map((k) => k.accessKeyId) } },
    select: { id: true, owner: true, credential: { select: { name: true, provider: true } } },
  });
  const accessKeyById = new Map(accessKeys.map((k) => [k.id, k]));

  const perKey = byKey
    .map((k) => ({
      accessKeyId: k.accessKeyId,
      owner: accessKeyById.get(k.accessKeyId)?.owner ?? "unknown",
      credentialName: accessKeyById.get(k.accessKeyId)?.credential.name ?? "unknown",
      provider: accessKeyById.get(k.accessKeyId)?.credential.provider ?? "unknown",
      calls: k._count._all,
    }))
    .sort((a, b) => b.calls - a.calls);

  return NextResponse.json({
    window: "last_24h",
    totals: {
      calls: totalCalls,
      errors: errorCalls,
      errorRate: totalCalls > 0 ? errorCalls / totalCalls : 0,
      tokens: tokenSum._sum.value ?? 0,
      costUsd: costSum._sum.value ?? 0,
      avgLatencyMs: latencyAvg._avg.value ?? 0,
    },
    perKey,
    recentCalls: recentCalls.map((c) => ({
      id: c.id,
      createdAt: c.createdAt,
      owner: c.accessKey.owner,
      credentialName: c.accessKey.credential.name,
      provider: c.accessKey.credential.provider,
      method: c.method,
      endpoint: c.endpoint,
      status: c.status,
      statusCode: c.statusCode,
      latencyMs: c.latencyMs,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      costUsd: c.costUsd,
      errorCode: c.errorCode,
    })),
  });
}
