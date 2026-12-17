#!/usr/bin/env bash
set -euo pipefail

site="${FRAPPE_SITE_NAME:?FRAPPE_SITE_NAME is required}"

if [[ ! -d "sites/${site}" ]]; then
  bench new-site "$site" \
    --mariadb-user-host-login-scope='%' \
    --db-root-username=root \
    --db-root-password="${DB_PASSWORD:?DB_PASSWORD is required}" \
    --admin-password="${SITE_ADMIN_PASSWORD:?SITE_ADMIN_PASSWORD is required}" \
    --install-app erpnext \
    --set-default
fi

ensure_app_installed() {
  local app="$1"
  local installed_apps
  installed_apps="$(bench --site "$site" list-apps)"
  if ! printf '%s\n' "$installed_apps" | grep -Eq "^[[:space:]]*${app}([[:space:]]|$)"; then
    bench --site "$site" install-app "$app"
  fi
}

ensure_app_installed hrms
ensure_app_installed crispy_haven

bench --site "$site" migrate
installed_apps="$(bench --site "$site" list-apps)"
retry_migrate=false
for app in hrms crispy_haven; do
  if ! printf '%s\n' "$installed_apps" | grep -Eq "^[[:space:]]*${app}([[:space:]]|$)"; then
    printf '%s\n' "Required app ${app} is missing after migration; retrying installation." >&2
    bench --site "$site" install-app "$app"
    retry_migrate=true
  fi
done

if [[ "$retry_migrate" == true ]]; then
  bench --site "$site" migrate
  installed_apps="$(bench --site "$site" list-apps)"
fi

for app in hrms crispy_haven; do
  if ! printf '%s\n' "$installed_apps" | grep -Eq "^[[:space:]]*${app}([[:space:]]|$)"; then
    printf '%s\n' "${app} is not installed on site ${site}. Installed apps:" "$installed_apps" >&2
    exit 1
  fi
done

printf '%s\n' "Verified installed apps on ${site}:"
printf '%s\n' "$installed_apps"
