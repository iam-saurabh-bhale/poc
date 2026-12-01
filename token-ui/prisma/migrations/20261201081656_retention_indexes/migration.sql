-- CreateIndex
CREATE INDEX "Alert_status_resolvedAt_idx" ON "Alert"("status", "resolvedAt");

-- CreateIndex
CREATE INDEX "Call_createdAt_idx" ON "Call"("createdAt");

-- CreateIndex
CREATE INDEX "Metric_timestamp_idx" ON "Metric"("timestamp");
