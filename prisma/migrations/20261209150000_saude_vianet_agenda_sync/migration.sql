ALTER TABLE "patients" ADD COLUMN "saude_vianet_patient_ref" VARCHAR(80);
ALTER TABLE "clinical_appointments" ADD COLUMN "saude_vianet_appointment_ref" VARCHAR(80);

CREATE UNIQUE INDEX "patients_saude_vianet_patient_ref_key" ON "patients"("saude_vianet_patient_ref");
CREATE UNIQUE INDEX "clinical_appointments_saude_vianet_appointment_ref_key" ON "clinical_appointments"("saude_vianet_appointment_ref");
