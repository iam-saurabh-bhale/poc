import { NextResponse } from "next/server";
import { evaluateAllRules } from "@/lib/rules";

export const dynamic = "force-dynamic";

// Runs on a timer regardless (see instrumentation.ts) — this just lets
// the page force an immediate check instead of waiting for the next tick.
export async function POST() {
  await evaluateAllRules();
  return NextResponse.json({ ok: true });
}
