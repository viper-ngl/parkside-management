-- The dashboard's recent-members query reads these optional profile fields.
-- They are present in the Prisma schema but were never added by a migration.
ALTER TABLE "workspaceMember"
  ADD COLUMN IF NOT EXISTS "introNote" TEXT,
  ADD COLUMN IF NOT EXISTS "introSong" TEXT;
