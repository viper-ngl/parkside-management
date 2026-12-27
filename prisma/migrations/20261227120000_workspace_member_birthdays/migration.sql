-- The birthday API stores workspace-scoped birthday details on workspaceMember.
-- The original birthday migration only added the legacy user columns, while the
-- current Prisma schema and API also require these workspaceMember columns.
-- IF NOT EXISTS keeps this safe for databases where an operator added them manually.
ALTER TABLE "workspaceMember"
  ADD COLUMN IF NOT EXISTS "birthdayDay" INTEGER,
  ADD COLUMN IF NOT EXISTS "birthdayMonth" INTEGER,
  ADD COLUMN IF NOT EXISTS "timezone" TEXT;
