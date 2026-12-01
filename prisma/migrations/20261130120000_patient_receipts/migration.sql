ALTER TABLE "financial_entries"
    ADD COLUMN "credit_installment_count" INTEGER,
    ADD COLUMN "receipt_request_id" UUID,
    ADD COLUMN "payment_reference" VARCHAR(120),
    ADD COLUMN "receiving_account" VARCHAR(120);

ALTER TABLE "payables" ADD COLUMN IF NOT EXISTS "competence_date" DATE;

CREATE INDEX IF NOT EXISTS "payables_competence_date_idx" ON "payables"("competence_date");

CREATE UNIQUE INDEX "financial_entries_receipt_request_id_key"
    ON "financial_entries"("receipt_request_id");
