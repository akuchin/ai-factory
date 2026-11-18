#!/bin/sh
# Moves the data of the factory to another host: the databases and the volume factory-data.
#   pnpm data:export factory-data.tar   on the old host. The factory, Temporal, and the Temporal UI stay stopped.
#   pnpm data:import factory-data.tar   on the new host, before the first "pnpm run up".
# A dump and not a copy of the volume files: PostgreSQL files are not portable between arm64 and x86_64.
set -eu
cd "$(dirname "$0")/.."

project=${COMPOSE_PROJECT_NAME:-ai-factory}
volume="${project}_factory-data"
# The postgres image has tar, so the copy of the volume needs no other image.
tar_image=postgres:17.6

usage() {
  echo "usage: $0 export|import <file.tar>" >&2
  exit 2
}

[ $# -eq 2 ] || usage
cmd=$1
file=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case "$cmd" in
  export)
    [ ! -e "$file" ] || { echo "$file exists" >&2; exit 1; }
    # Two factories with the same data would start the same tasks twice. The old one must stay stopped.
    docker compose stop factory temporal temporal-ui
    docker compose up -d --wait postgres
    docker compose exec -T postgres pg_dumpall -U factory --clean --if-exists | gzip > "$work/postgres.sql.gz"
    docker run --rm -v "$volume:/data:ro" -w /data "$tar_image" tar czf - . > "$work/factory-data.tgz"
    tar cf "$file" -C "$work" postgres.sql.gz factory-data.tgz
    echo "Saved $file. The factory on this host is stopped: do not start it again after the move."
    ;;
  import)
    [ -f "$file" ] || { echo "no file $file" >&2; exit 1; }
    tar xf "$file" -C "$work" postgres.sql.gz factory-data.tgz
    docker compose up -d --wait postgres
    tables=$(docker compose exec -T postgres psql -U factory -d factory -tAc \
      "select count(*) from information_schema.tables where table_schema = 'public'")
    if [ "$tables" != 0 ]; then
      echo "The database factory is not empty on this host. Remove the volume ${project}_postgres-data first." >&2
      exit 1
    fi
    docker volume create "$volume" > /dev/null
    if [ -n "$(docker run --rm -v "$volume:/data" "$tar_image" ls -A /data)" ]; then
      echo "The volume $volume is not empty. Remove it first." >&2
      exit 1
    fi
    # The errors "role factory already exists" and "current user cannot be dropped" are expected:
    # the postgres image makes the role, and the dump makes it again.
    gunzip -c "$work/postgres.sql.gz" | docker compose exec -T postgres psql -q -U factory -d postgres > /dev/null
    docker run --rm -i -v "$volume:/data" -w /data "$tar_image" tar xzf - < "$work/factory-data.tgz"
    echo "Imported $file. Start the factory with: pnpm run up"
    ;;
  *)
    usage
    ;;
esac
