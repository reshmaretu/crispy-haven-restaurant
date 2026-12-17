"""Provision the Crispy Haven Adapter service identity on an ERPNext site.

The Adapter talks to ERPNext as a machine identity using Frappe's API key/secret
token authentication (``Authorization: token <api_key>:<api_secret>``). This module
creates and maintains that identity:

* a custom Role ``Crispy Haven Adapter Service`` carrying the Adapter's required
  document permissions,
* a System User ``shared-live-adapter@example.test`` bound to exactly that role,
* the API key/secret on that user.

Security properties (acceptance criterion 3):

* The key and secret are read from the **container environment**, never from command
  line arguments, so they do not land in the process list or in shell history.
* The secret is **never printed**. Frappe encrypts the ``api_secret`` Password field
  into the ``__Auth`` table (encrypted = 1) on save, so the plaintext secret is not
  stored in the clear either. The report shows only a truncated key prefix.
* After provisioning the credential is **read back** from the database and verified,
  so a silent failure to apply the credential cannot be mistaken for success.
* The service user must hold **exactly** the service role. Any unrelated
  pre-existing role is reported and is not silently retained.
* Re-running is idempotent: no duplicate role, no duplicate permission rows and no
  duplicate user.

This identity is an *infrastructure service account*. It is not a human staff
account; human staff accounts are created manually in the Frappe interface.
"""

import os

import frappe
from frappe import _

SERVICE_ROLE = "Crispy Haven Adapter Service"
SERVICE_USER = "shared-live-adapter@example.test"
SERVICE_USER_FULL_NAME = "Shared Live Adapter"

# Roles Frappe assigns implicitly; they are not an operator-chosen privilege.
IMPLICIT_ROLES = frozenset({"All", "Guest"})

PERMISSIONS = {
	"Account": ("read",),
	"Company": ("read",),
	"Customer": ("read",),
	"Item": ("read",),
	"Item Price": ("read",),
	"Bin": ("read",),
	"Warehouse": ("read",),
	"Sales Order": ("read", "write", "create", "submit"),
	"Payment Entry": ("read", "write", "create", "submit"),
	"Stock Reservation Entry": ("read", "write", "create", "submit", "cancel"),
	"Sales Invoice": ("read", "create"),
	"Stock Entry": ("read", "write", "create", "submit", "cancel"),
	"Kitchen Checklist Item": ("read", "write", "create"),
	"Offline Operation": ("read", "write", "create"),
	"Payment Attempt": ("read", "write", "create"),
	"Comment": ("read", "create"),
}

ENV_API_KEY = "ERPNEXT_API_KEY"
ENV_API_SECRET = "ERPNEXT_API_SECRET"


def provision_service_identity():
	"""Provision (idempotently) the Adapter service identity.

	Reads the API key and secret from the environment. Throws, with an actionable
	message, when they are missing or still hold a placeholder value.
	"""
	api_key = (os.environ.get(ENV_API_KEY) or "").strip()
	api_secret = (os.environ.get(ENV_API_SECRET) or "").strip()

	if not api_key or not api_secret:
		frappe.throw(
			_(
				"The Adapter service identity requires {0} and {1} in the environment. "
				"Set them in the root .env file (scripts/infra/new-dev-env.ps1 generates them)."
			).format(ENV_API_KEY, ENV_API_SECRET),
			frappe.ValidationError,
		)
	if api_key.startswith("__") or api_secret.startswith("__") or "placeholder" in api_key.lower():
		frappe.throw(
			_("The Adapter service identity credentials are still placeholders; regenerate the .env file."),
			frappe.ValidationError,
		)

	_ensure_role()
	permissions = _ensure_permissions()

	user, user_created, user_repaired = _ensure_user()
	_ensure_service_role_assigned(user)
	unrelated_roles = _prune_unrelated_roles(user)

	user.enabled = 1
	user.api_key = api_key
	user.api_secret = api_secret
	user.save(ignore_permissions=True)
	frappe.db.commit()
	frappe.clear_cache()

	verification = _verify_credential(api_key)

	report = {
		"service_user": SERVICE_USER,
		"service_role": SERVICE_ROLE,
		"permission_doctypes": sorted(PERMISSIONS),
		"permission_rows": permissions,
		"user_created": user_created,
		"user_promoted_to_system_user": user_repaired,
		"api_key_prefix": api_key[:6] + "...",
		"api_key_configured": True,
		"api_secret_configured": True,
		"api_secret_encrypted_at_rest": verification["encrypted"],
		"credential_verified": verification["verified"],
		"unrelated_roles_removed": unrelated_roles,
	}
	print(frappe.as_json(report, indent=2))
	return report


def assert_service_identity():
	"""Assert that the service identity exists, is bound to the right role and that a
	credential is actually stored. Used as a deployment verification step."""
	problems = []

	if not frappe.db.exists("Role", SERVICE_ROLE):
		problems.append(_("the role {0} does not exist.").format(SERVICE_ROLE))
	if not frappe.db.exists("User", SERVICE_USER):
		problems.append(_("the service user {0} does not exist.").format(SERVICE_USER))

	roles = []
	api_key = None
	if not problems:
		user = frappe.get_doc("User", SERVICE_USER)
		roles = [row.role for row in user.roles]
		api_key = user.api_key
		if user.user_type != "System User":
			problems.append(_("the service user is not a System User."))
		if not user.enabled:
			problems.append(_("the service user is disabled."))
		if SERVICE_ROLE not in roles:
			problems.append(_("the service user does not hold the role {0}.").format(SERVICE_ROLE))
		extra = sorted(set(roles) - IMPLICIT_ROLES - {SERVICE_ROLE})
		if extra:
			problems.append(
				_("the service user holds unrelated roles: {0}.").format(", ".join(extra))
			)

	stored = _stored_secret_state()
	if not stored["present"]:
		problems.append(_("no API secret is stored for the service user."))
	elif not stored["encrypted"]:
		problems.append(_("the stored API secret is not encrypted."))

	report = {
		"service_user": SERVICE_USER,
		"service_role": SERVICE_ROLE,
		"roles": sorted(roles),
		"api_key_present": bool(api_key),
		"api_key_prefix": (api_key[:6] + "...") if api_key else None,
		"api_secret_present": stored["present"],
		"api_secret_encrypted_at_rest": stored["encrypted"],
		"problems": problems,
	}

	if problems:
		frappe.throw(
			_("The Adapter service identity is not correctly provisioned: {0}").format("; ".join(problems)),
			frappe.ValidationError,
		)

	print(frappe.as_json(report, indent=2))
	return report


def reencrypt_service_identity(api_secret=None):
	"""Re-encrypt a known plaintext secret for the service user.

	Only needed for the repair path where a secret was stored without going through
	Frappe's Password-field encryption. The secret is never printed.
	"""
	if not api_secret:
		api_secret = (os.environ.get(ENV_API_SECRET) or "").strip()
	if not api_secret:
		frappe.throw(
			_("An API secret is required to re-encrypt the service credential."),
			frappe.ValidationError,
		)

	from frappe.utils.password import encrypt

	frappe.db.sql(
		"""
		UPDATE `__Auth`
		SET password = %s, encrypted = 1
		WHERE doctype = 'User'
		  AND name = %s
		  AND fieldname = 'api_secret'
		""",
		(encrypt(api_secret), SERVICE_USER),
	)
	frappe.db.commit()
	print(
		frappe.as_json(
			{"service_user": SERVICE_USER, "api_secret_reencrypted": True},
			indent=2,
		)
	)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _ensure_role():
	if frappe.db.exists("Role", SERVICE_ROLE):
		role = frappe.get_doc("Role", SERVICE_ROLE)
		if not role.desk_access:
			role.desk_access = 1
			role.save(ignore_permissions=True)
		return

	frappe.get_doc(
		{
			"doctype": "Role",
			"role_name": SERVICE_ROLE,
			"is_custom": 1,
			"desk_access": 1,
		}
	).insert(ignore_permissions=True)


def _ensure_permissions():
	"""Create or update the Adapter's Custom DocPerm rows. Returns the row count."""
	count = 0
	for doctype, grants in PERMISSIONS.items():
		filters = {"parent": doctype, "role": SERVICE_ROLE, "permlevel": 0}
		existing = frappe.db.get_value("Custom DocPerm", filters, "name")
		if existing:
			for permission in grants:
				frappe.db.set_value(
					"Custom DocPerm",
					existing,
					permission,
					1,
					update_modified=False,
				)
			count += 1
			continue

		values = {
			"doctype": "Custom DocPerm",
			"parent": doctype,
			"parenttype": "DocType",
			"parentfield": "permissions",
			"role": SERVICE_ROLE,
			"permlevel": 0,
			"read": 0,
			"write": 0,
			"create": 0,
			"submit": 0,
			"cancel": 0,
			"delete": 0,
		}
		for permission in grants:
			values[permission] = 1
		frappe.get_doc(values).insert(ignore_permissions=True)
		count += 1
	return count


def _ensure_user():
	"""Return the service user, creating it or repairing it as needed.

	Returns ``(user, created, repaired)``. ``repaired`` is True when an
	existing account had to be promoted to a System User; the promotion is
	always reported, never silent.
	"""
	if frappe.db.exists("User", SERVICE_USER):
		user = frappe.get_doc("User", SERVICE_USER)
		repaired = False
		if user.user_type != "System User":
			# Older deployments created the service role without Desk access,
			# so Frappe derived "Website User". _ensure_role() upgrades that
			# role's access before this save. Any other account at this address
			# is rejected instead of being modified.
			_ensure_implicit_roles(user)
			user.save(ignore_permissions=True)
			user.reload()
			repaired = True
			if user.user_type != "System User":
				frappe.throw(
					_(
						"The existing user {0} could not be promoted to a System User; "
						"remove it and re-run the provisioning."
					).format(SERVICE_USER),
					frappe.ValidationError,
				)
		return user, False, repaired

	# Frappe derives the user type from role desk access. The service role
	# grants Desk access but its document permissions remain narrowly scoped
	# by PERMISSIONS above; no broad operational role is assigned.
	roles = [{"role": SERVICE_ROLE}]

	user = frappe.get_doc(
		{
			"doctype": "User",
			"email": SERVICE_USER,
			"first_name": SERVICE_USER_FULL_NAME,
			"user_type": "System User",
			"enabled": 1,
			"send_welcome_email": 0,
			"roles": roles,
		}
	)
	user.insert(ignore_permissions=True)
	return user, True, False


def _ensure_implicit_roles(user):
	"""Make sure the user holds the implicit roles Frappe needs for desk access."""
	existing = {row.role for row in user.roles}
	for role in sorted(IMPLICIT_ROLES - existing):
		user.append("roles", {"role": role})


def _ensure_service_role_assigned(user):
	"""Make sure the service role is bound to the user, exactly once."""
	existing = [row.role for row in user.roles]
	if SERVICE_ROLE in existing:
		return
	user.append("roles", {"role": SERVICE_ROLE})


def _prune_unrelated_roles(user):
	"""Remove any role the service user holds that is not the service role.

	The service identity's authorization surface must be deterministic. An unrelated
	pre-existing role is not silently retained; it is removed and reported.
	"""
	removed = []
	for row in list(user.roles):
		if row.role in IMPLICIT_ROLES or row.role == SERVICE_ROLE:
			continue
		removed.append(row.role)
		user.remove(row)
	return removed


def _verify_credential(api_key):
	"""Read the credential back from the database and confirm it was applied."""
	stored = _stored_secret_state()

	actual_key = frappe.db.get_value("User", SERVICE_USER, "api_key")
	key_matches = bool(actual_key) and actual_key == api_key

	verified = key_matches and stored["present"] and stored["encrypted"]
	if not verified:
		problems = []
		if not key_matches:
			problems.append("the API key on the user does not match the configured key")
		if not stored["present"]:
			problems.append("no API secret was stored")
		if not stored["encrypted"]:
			problems.append("the stored API secret is not encrypted")
		frappe.throw(
			_("The Adapter service credential could not be verified: {0}").format("; ".join(problems)),
			frappe.ValidationError,
		)

	return {"verified": True, "encrypted": stored["encrypted"]}


def _stored_secret_state():
	row = frappe.db.sql(
		"""
		SELECT COUNT(*) AS present, COALESCE(MAX(encrypted), 0) AS encrypted
		FROM `__Auth`
		WHERE doctype = 'User' AND name = %s AND fieldname = 'api_secret'
		""",
		SERVICE_USER,
	)
	present = int(row[0][0]) if row else 0
	encrypted = int(row[0][1]) if row else 0
	return {"present": bool(present), "encrypted": bool(encrypted)}
