#!/bin/sh
set -eu

if kong migrations bootstrap; then
    exit 0
fi

printf '%s\n' "Initial Kong bootstrap did not complete; attempting forward migrations." >&2
kong migrations up
kong migrations finish
