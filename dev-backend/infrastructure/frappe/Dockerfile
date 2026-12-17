FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node-build

FROM frappe/erpnext:v16.63.0@sha256:1260b1d256e8d5c4cfc0b48259092b231bf76fd31e08d1dfb93b99a961a795aa AS hrms-build
USER root
COPY --from=node-build /usr/local/bin/node /usr/local/bin/node
COPY --from=node-build /usr/local/bin/yarn /usr/local/bin/yarn
COPY --from=node-build /usr/local/bin/yarnpkg /usr/local/bin/yarnpkg
COPY --from=node-build /opt/yarn-v1.22.22 /opt/yarn-v1.22.22
COPY --chown=frappe:frappe dev-backend/infrastructure/erpnext/apps/hrms /home/frappe/frappe-bench/apps/hrms
USER frappe
RUN /home/frappe/frappe-bench/env/bin/pip install --no-cache-dir -e /home/frappe/frappe-bench/apps/hrms \
    && (grep -qxF hrms /home/frappe/frappe-bench/apps.txt || printf 'hrms\n' >> /home/frappe/frappe-bench/apps.txt) \
    && bench setup requirements --node hrms \
    && bench build --app hrms --force \
    && mkdir -p /home/frappe/frappe-bench/sites/assets/hrms/js \
    && cp /home/frappe/frappe-bench/apps/hrms/hrms/public/js/setup_wizard.js /home/frappe/frappe-bench/sites/assets/hrms/js/setup_wizard.js
RUN test -n "$(find /home/frappe/frappe-bench/sites/assets/hrms/dist/js -maxdepth 1 -type f -name 'hrms.bundle.*.js' -print -quit)" \
    && test -n "$(find /home/frappe/frappe-bench/sites/assets/hrms/dist/css -maxdepth 1 -type f -name 'hrms.bundle.*.css' -print -quit)" \
    && test -f /home/frappe/frappe-bench/sites/assets/hrms/js/setup_wizard.js

FROM frappe/erpnext:v16.63.0@sha256:1260b1d256e8d5c4cfc0b48259092b231bf76fd31e08d1dfb93b99a961a795aa
USER root
COPY --from=hrms-build --chown=frappe:frappe /home/frappe/frappe-bench/apps/hrms /home/frappe/frappe-bench/apps/hrms
COPY --from=hrms-build --chown=frappe:frappe /home/frappe/frappe-bench/assets /home/frappe/frappe-bench/assets
COPY --from=hrms-build --chown=frappe:frappe /home/frappe/frappe-bench/sites/assets/hrms /home/frappe/frappe-bench/assets/hrms
COPY --chown=frappe:frappe dev-backend/infrastructure/erpnext/custom_apps/crispy_haven /home/frappe/frappe-bench/apps/crispy_haven
COPY --chown=frappe:frappe dev-backend/infrastructure/frappe/init-site.sh /usr/local/bin/crispy-haven-init-site
RUN chmod 0755 /usr/local/bin/crispy-haven-init-site

USER frappe
RUN /home/frappe/frappe-bench/env/bin/pip install --no-cache-dir \
    -e /home/frappe/frappe-bench/apps/hrms \
    -e /home/frappe/frappe-bench/apps/crispy_haven
USER root
RUN test -n "$(find /home/frappe/frappe-bench/assets/hrms/dist/js -maxdepth 1 -type f -name 'hrms.bundle.*.js' -print -quit)" \
    && test -n "$(find /home/frappe/frappe-bench/assets/hrms/dist/css -maxdepth 1 -type f -name 'hrms.bundle.*.css' -print -quit)" \
    && test -f /home/frappe/frappe-bench/assets/hrms/js/setup_wizard.js
USER frappe
