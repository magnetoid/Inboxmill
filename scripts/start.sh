#!/bin/sh
# Starts the web app: brings the database up to date first.
# With WORKER_IN_APP=1 the worker (imports, sending, flows) runs in the same container,
# for hosts that run one container per app. Docker Compose runs the worker on its own instead.
set -e
./node_modules/.bin/tsx db/migrate.ts
if [ "$WORKER_IN_APP" = "1" ]; then
  # If the worker ever stops, stop the whole container so the host restarts both.
  ( ./node_modules/.bin/tsx worker/index.ts; echo "The worker stopped; stopping the app so both restart."; kill 1 ) &
fi
exec node .next/standalone/server.js
