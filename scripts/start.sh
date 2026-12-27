#!/bin/sh
# Starts the web app: checks the settings and brings the database up to date first.
# With WORKER_IN_APP=1 the worker (imports, sending, flows) runs in the same container,
# for hosts that run one container per app. Docker Compose runs the worker on its own instead.
set -e
./node_modules/.bin/tsx scripts/check-env.ts
./node_modules/.bin/tsx db/migrate.ts
[ "$WORKER_IN_APP" = "1" ] || exec node .next/standalone/server.js

node .next/standalone/server.js &
app=$!
./node_modules/.bin/tsx worker/index.ts &
worker=$!
set +e
stopping=""
# Pass a stop on to both, so the worker can finish the email in hand.
trap 'stopping=1; kill -TERM $app $worker 2>/dev/null' TERM INT
# If either one ends, stop the other, so the host restarts both.
while [ -z "$stopping" ] && kill -0 $app 2>/dev/null && kill -0 $worker 2>/dev/null; do
  sleep 1 &
  wait $!
done
[ -n "$stopping" ] || echo "The app or the worker ended; stopping so both restart."
kill -TERM $app $worker 2>/dev/null
wait $app
wait $worker
[ -n "$stopping" ]
