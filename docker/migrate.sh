#!/usr/bin/env bash
# Applies each file in supabase/migrations once, in order.
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"

psql() { command psql -X -q -v ON_ERROR_STOP=1 -d postgres "$@"; }

psql -c "create schema if not exists local_dev;
         create table if not exists local_dev.migrations (name text primary key);"

for file in /migrations/*.sql; do
  name=$(basename "$file")
  done=$(psql -At -c "select 1 from local_dev.migrations where name = '$name'")
  [ -n "$done" ] && continue
  echo "applying $name"
  psql -1 -f "$file" -c "insert into local_dev.migrations values ('$name')"
done

psql -c "notify pgrst, 'reload schema'"
echo "database is up to date"
