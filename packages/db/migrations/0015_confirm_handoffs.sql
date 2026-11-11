-- Submits the site never confirmed get their own handoff ("did it go through?") instead
-- of "finish it on the site", and are announced again with the new message.
UPDATE "application"
SET "handoff" = coalesce("handoff", '{}'::jsonb) - 'notifiedAt'
  || jsonb_build_object('kind', 'confirm', 'state', 'waiting', 'note', "error", 'url', coalesce("handoff"->>'url', NULL), 'at', coalesce("handoff"->>'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
WHERE "status" = 'needs_attention' AND "error" LIKE 'Submitted, but%';
