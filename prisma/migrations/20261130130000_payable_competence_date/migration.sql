ALTER TABLE "payables" ADD COLUMN IF NOT EXISTS "competence_date" DATE;

CREATE INDEX IF NOT EXISTS "payables_competence_date_idx" ON "payables"("competence_date");
