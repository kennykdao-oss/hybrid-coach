-- Split the Upper A arm superset into two exercises, each logged with its own weight (D-042).
-- Blocks keep a snapshot of their program, so existing blocks are fixed here once: exact-text swap, audited in correction.
INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at)
  SELECT lower(hex(randomblob(13))), 'training_block', id, 'program_json', '{"key":"arms","name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true}', '{"key":"ezc","name":"EZ Curl","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true,"ss":"arms"},{"key":"rpd","name":"Rope Pushdown","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true,"ss":"arms"}', 'superset split into two exercises', 'migration_0010', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM training_block WHERE instr(program_json, '{"key":"arms","name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true}') > 0;
UPDATE training_block SET program_json = replace(program_json, '{"key":"arms","name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true}', '{"key":"ezc","name":"EZ Curl","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true,"ss":"arms"},{"key":"rpd","name":"Rope Pushdown","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true,"ss":"arms"}'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE instr(program_json, '{"key":"arms","name":"EZ Curl + Rope Pushdown (superset)","sets":[3,3,3,3],"reps":"12","rpe":"8–9","opt":true}') > 0;
-- Sets already logged on the combined exercise were EZ Curl (owner, 2026-12-15). Moved, each audited.
INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at)
  SELECT lower(hex(randomblob(13))), 'training_set', id, 'exercise_key', 'arms', 'ezc', 'superset split: the logged weight was EZ Curl (owner)', 'migration_0010', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM training_set WHERE exercise_key = 'arms';
UPDATE training_set SET exercise_key = 'ezc', exercise_name = 'EZ Curl', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE exercise_key = 'arms' AND NOT EXISTS (SELECT 1 FROM training_set t2 WHERE t2.session_id = training_set.session_id AND t2.exercise_key = 'ezc'
    AND t2.kind = training_set.kind AND t2.set_index = training_set.set_index);
-- Changes the owner made to the combined exercise now apply to both halves (same scope, week, time and undo state).
INSERT INTO training_exercise_change (id, block_id, slot, scope, session_id, from_week, op, exercise_key, data_json, actor, created_at, reverted_at)
  SELECT lower(hex(randomblob(13))), c.block_id, c.slot, c.scope, c.session_id, c.from_week, c.op, k.key,
    CASE WHEN c.data_json IS NULL THEN NULL ELSE json_set(c.data_json, '$.name', k.name, '$.ss', 'arms') END, c.actor, c.created_at, c.reverted_at
  FROM training_exercise_change c, (SELECT 'ezc' AS key, 'EZ Curl' AS name UNION ALL SELECT 'rpd', 'Rope Pushdown') k
  WHERE c.exercise_key = 'arms' AND NOT EXISTS (SELECT 1 FROM training_exercise_change d WHERE d.block_id = c.block_id AND d.exercise_key = k.key
    AND d.op = c.op AND d.created_at = c.created_at AND d.scope = c.scope AND COALESCE(d.session_id, '') = COALESCE(c.session_id, ''));
