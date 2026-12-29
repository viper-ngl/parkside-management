-- Index the workspace/date access pattern used by the public upcoming sessions feed.
CREATE INDEX IF NOT EXISTS "SessionType_workspaceGroupId_idx"
  ON "SessionType" ("workspaceGroupId");

CREATE INDEX IF NOT EXISTS "Session_sessionTypeId_date_idx"
  ON "Session" ("sessionTypeId", "date");

-- Relation indexes keep participant counts and limited note projections bounded.
CREATE INDEX IF NOT EXISTS "sessionUser_sessionid_idx"
  ON "sessionUser" ("sessionid");

CREATE INDEX IF NOT EXISTS "SessionNote_sessionId_createdAt_idx"
  ON "SessionNote" ("sessionId", "createdAt" DESC);
