#!/bin/sh
set -eu

if [ -z "${TEST_JWT_SECRET:-}" ]; then
  echo "ERROR: TEST_JWT_SECRET is required" >&2
  exit 1
fi

case "$TEST_JWT_SECRET" in
  *[!A-Za-z0-9_-]*)
    echo "ERROR: TEST_JWT_SECRET may contain only letters, digits, underscores, and hyphens" >&2
    exit 1
    ;;
esac

sed "s#__TEST_JWT_SECRET__#${TEST_JWT_SECRET}#g" \
  /kong/kong.test.template.yml > /tmp/kong.test.yml

if grep -q '__TEST_JWT_SECRET__' /tmp/kong.test.yml; then
  echo "ERROR: JWT secret placeholder was not replaced" >&2
  exit 1
fi

export KONG_DECLARATIVE_CONFIG=/tmp/kong.test.yml
exec /docker-entrypoint.sh kong docker-start