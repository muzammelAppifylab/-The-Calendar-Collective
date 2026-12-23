-- An `own` export keeps the appointments its rows came from that the requester hosted when it was built
-- (`appointment_ids`): the download refuses it (403 access_changed) once they no longer host one of them.
-- Empty (null) for an `all` export. Small table (rows go after 30 days): a plain ALTER.
ALTER TABLE "booking_exports" ADD COLUMN "appointment_ids" INTEGER[];
