-- A WHOOP cycle starts at sleep onset (often late evening), so its "day" is the day you were awake:
-- local date of (start + 12 h) in the cycle's own UTC offset. Recompute for rows already stored.
UPDATE whoop_cycle SET local_date = date(datetime(start_at, COALESCE(tz_offset, '+00:00'), '+12 hours'));
