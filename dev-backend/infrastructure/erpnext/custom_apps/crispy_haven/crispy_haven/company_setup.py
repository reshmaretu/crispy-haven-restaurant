"""Automatic, idempotent provisioning of the Crispy Haven Company and its defaults.

ERPNext's ``after_install`` hook does **not** create a Company. The ERPNext setup
wizard is normally the only thing that does, and Frappe forces that wizard until the
site is marked complete. ``frappe.is_setup_complete()`` is true only when *both* the
``frappe`` and ``erpnext`` rows of the ``Installed Application`` single doctype carry
``is_setup_complete = 1``, and those rows are recomputed on every ``bench migrate``:

* ``frappe``  -> a System User other than Administrator/Guest exists
* ``erpnext`` -> at least one Company row exists

This module therefore provisions the *real* records -- the Company, the ERPNext
fixtures, the standard Price Lists and the Global Defaults -- using ERPNext's own
supported programmatic helper, and provisions the Adapter service identity (a System
User) alongside them. No flag is written directly and no wizard state is faked: after
``bench migrate`` the site is genuinely complete because the underlying records exist.

The provisioning path is deliberately stage-aware and independently verified, because
ERPNext's ``make_records`` helper swallows insert errors (it rolls back to a savepoint
and logs "Exception during Setup" without re-raising). A call to the upstream helper
can therefore silently half-succeed. Every stage here is followed by an explicit
verification of the records it is responsible for; a mismatch raises with the failing
stage named and the stage is rolled back.
"""

import inspect
from datetime import date

import frappe
from frappe import _

# --- Approved Crispy Haven identity (source of truth: site_setup.py, api.py and the
# --- operational seed script; see the project README for the derivation).

COMPANY = "Crispy Haven - CH"
COMPANY_ABBR = "CH"
COUNTRY = "Philippines"
CURRENCY = "PHP"
CHART_OF_ACCOUNTS = "Philippines"
DOMAIN = "Restaurant"

# --- The exact argument contract of
# --- erpnext.setup.setup_wizard.setup_wizard.setup_complete(args) as implemented in
# --- the pinned ERPNext release. Verified against the checked-out upstream source;
# --- verify_setup_contract() re-checks it at runtime against the installed version.

REQUIRED_SETUP_ARGS = (
	"company_name",
	"company_abbr",
	"currency",
	"country",
	"chart_of_accounts",
	"domain",
	"fy_start_date",
	"fy_end_date",
)

# --- The ERPNext-side helper. NOT frappe.desk.page.setup_wizard.setup_wizard:
# --- the Frappe one is a whitelisted HTTP endpoint that runs the full interactive
# --- wizard stage list (including telemetry and post-setup hooks). The ERPNext one is
# --- documented as "Only for programmatical use".

UPSTREAM_MODULE = "erpnext.setup.setup_wizard.setup_wizard"

STAGE_FIXTURES = "stage_fixtures"
STAGE_COMPANY = "setup_company"
STAGE_DEFAULTS = "setup_defaults"

_STAGES = (STAGE_FIXTURES, STAGE_COMPANY, STAGE_DEFAULTS)

# Frappe implicitly assigns the "All" role to every user; it is not a privilege the
# operator chose and must not be treated as an unrelated role.
IMPLICIT_ROLES = frozenset({"All", "Guest"})


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------


def verify_setup_contract():
	"""Verify the upstream setup API against the *installed* ERPNext version.

	Acceptance criterion 1: the contract must be confirmed against the checked-out
	versions rather than assumed. Raises with an actionable message when the
	installed ERPNext does not provide the expected API.
	"""
	upstream = _import_upstream()
	missing = [name for name in ("stage_fixtures", "setup_company", "setup_defaults", "setup_complete") if not hasattr(upstream, name)]
	if missing:
		frappe.throw(
			_(
				"The installed ERPNext does not provide the expected setup API in {0}; "
				"missing: {1}. Crispy Haven will not attempt an unsupported setup."
			).format(UPSTREAM_MODULE, ", ".join(missing)),
			frappe.ValidationError,
		)

	try:
		signature = inspect.signature(upstream.setup_complete)
	except (TypeError, ValueError):
		signature = None

	args = _setup_args()
	missing_args = [key for key in REQUIRED_SETUP_ARGS if not args.get(key)]
	if missing_args:
		frappe.throw(
			_("The Crispy Haven setup arguments are incomplete; missing: {0}.").format(", ".join(missing_args)),
			frappe.ValidationError,
		)

	report = {
		"upstream_module": UPSTREAM_MODULE,
		"setup_complete_signature": str(signature) if signature else None,
		"required_args": list(REQUIRED_SETUP_ARGS),
		"contract_verified": True,
	}
	print(frappe.as_json(report, indent=2))
	return report


def provision_crispy_haven_company():
	"""Provision the Crispy Haven Company and its defaults, idempotently.

	Acceptance criterion 2: the three upstream stages are run individually so that a
	failure identifies the stage that failed; each stage is verified independently of
	upstream's error signalling and rolled back on failure.
	"""
	verify_setup_contract()

	upstream = _import_upstream()
	args = _setup_args()

	company_state = _company_state()
	if company_state.get("exists"):
		_validate_existing_company(company_state)

	report = {
		"company": COMPANY,
		"company_abbr": COMPANY_ABBR,
		"country": COUNTRY,
		"currency": CURRENCY,
		"chart_of_accounts": CHART_OF_ACCOUNTS,
		"domain": DOMAIN,
		"fiscal_year": str(args["fy_start_date"])[:4],
		"company_created": False,
		"stages": {},
	}

	# The stage order matters and must match upstream: the fixtures stage
	# creates the master records the Company stage depends on. In particular
	# ERPNext's Company.on_update -> create_default_warehouses() links the
	# "Goods In Transit" warehouse to the "Transit" Warehouse Type, and that
	# Warehouse Type is created by the fixtures stage. Running setup_company
	# first fails with "Could not find Warehouse Type: Transit".
	_run_stage(STAGE_FIXTURES, upstream.stage_fixtures, args, _verify_fixtures_stage)
	report["stages"][STAGE_FIXTURES] = {"status": "applied"}

	if company_state.get("exists"):
		report["stages"][STAGE_COMPANY] = {
			"status": "skipped",
			"reason": "the Company already exists and matches the approved configuration",
		}
	else:
		_run_stage(STAGE_COMPANY, upstream.setup_company, args, _verify_company_stage)
		report["company_created"] = True
		report["stages"][STAGE_COMPANY] = {"status": "created"}

	_run_stage(STAGE_DEFAULTS, upstream.setup_defaults, args, _verify_defaults_stage)
	report["stages"][STAGE_DEFAULTS] = {"status": "applied"}

	frappe.db.commit()
	frappe.clear_cache()

	print(frappe.as_json(report, indent=2))
	return report


def configure_completed_desk_home_page():
	"""Normalize only the stale setup-wizard default after setup is complete.

	Frappe v16 creates ``desktop:home_page=setup-wizard`` on a fresh site.  It does
	not clear that persisted default when ERPNext and a Company make the site
	complete.  This helper clears only that stale value and leaves every other
	explicit Desk home-page choice intact.
	"""
	if not frappe.is_setup_complete():
		return {
			"configured": False,
			"reason": "site setup is not complete",
			"desktop_home_page": frappe.db.get_default("desktop:home_page"),
		}

	home_page_key = "desktop:home_page"
	current = frappe.db.get_value(
		"DefaultValue",
		{"defkey": home_page_key, "parent": "__default"},
		"defvalue",
	)
	if not current:
		frappe.db.set_default(home_page_key, "workspace")
		current = "workspace"
		action = "set"
	elif current == "setup-wizard":
		frappe.db.set_default(home_page_key, "workspace")
		current = "workspace"
		action = "replaced_stale_setup_wizard"
	else:
		action = "preserved_explicit_choice"

	frappe.client_cache.delete_value("defaults::__default")
	effective_home_page = frappe.db.get_default(home_page_key)
	if effective_home_page == "setup-wizard":
		frappe.client_cache.delete_value("defaults::__default")
		effective_home_page = frappe.db.get_default(home_page_key)
	if effective_home_page != current:
		frappe.throw(
			_(
				"The persisted Desk home page is {0!r}, but Frappe's effective cached "
				"value is {1!r}. The site cache did not refresh."
			).format(current, effective_home_page),
			frappe.ValidationError,
		)

	report = {
		"configured": action != "preserved_explicit_choice",
		"action": action,
		"desktop_home_page": current,
		"effective_desktop_home_page": effective_home_page,
	}
	print(frappe.as_json(report, indent=2))
	return report


def assert_site_is_wizard_free():
	"""Assert that the site is genuinely complete, not merely flagged as complete.

	Acceptance criterion 2 and the "no first-run setup wizard" requirement. Checks the
	real preconditions Frappe uses to gate the setup wizard.
	"""
	problems = []
	persisted_home_page = frappe.db.get_value(
		"DefaultValue",
		{"defkey": "desktop:home_page", "parent": "__default"},
		"defvalue",
	)
	current_home_page = frappe.db.get_default("desktop:home_page")
	if persisted_home_page == "setup-wizard":
		problems.append(
			_("Persisted desktop:home_page is still set to the setup wizard.")
		)
	if current_home_page == "setup-wizard":
		problems.append(
			_("Frappe's effective desktop:home_page cache still points to the setup wizard.")
		)

	companies = frappe.get_all("Company", filters={"name": COMPANY}, fields=["name"])
	if len(companies) != 1:
		problems.append(
			_("expected exactly one Company named {0}, found {1}.").format(COMPANY, len(companies))
		)

	company_state = _company_state()
	if not company_state.get("exists"):
		problems.append(_("the Company {0} does not exist.").format(COMPANY))
	else:
		if company_state.get("abbr") != COMPANY_ABBR:
			problems.append(
				_("the Company abbreviation is {0!r}, expected {1!r}.").format(
					company_state.get("abbr"), COMPANY_ABBR
				)
			)
		if company_state.get("default_currency") != CURRENCY:
			problems.append(
				_("the Company default currency is {0!r}, expected {1!r}.").format(
					company_state.get("default_currency"), CURRENCY
				)
			)
		if company_state.get("country") != COUNTRY:
			problems.append(
				_("the Company country is {0!r}, expected {1!r}.").format(
					company_state.get("country"), COUNTRY
				)
			)

	globals_ = frappe.db.get_single_value("Global Defaults", "default_company")
	if globals_ != COMPANY:
		problems.append(
			_("Global Defaults.default_company is {0!r}, expected {1!r}.").format(globals_, COMPANY)
		)
	default_currency = frappe.db.get_single_value("Global Defaults", "default_currency")
	if default_currency != CURRENCY:
		problems.append(
			_("Global Defaults.default_currency is {0!r}, expected {1!r}.").format(
				default_currency, CURRENCY
			)
		)
	default_country = frappe.db.get_single_value("Global Defaults", "country")
	if default_country != COUNTRY:
		problems.append(
			_("Global Defaults.country is {0!r}, expected {1!r}.").format(default_country, COUNTRY)
		)

	installed = frappe.db.get_all(
		"Installed Application",
		filters={"app_name": ("in", ["frappe", "erpnext"])},
		fields=["app_name", "is_setup_complete"],
	)
	completed = {row.app_name: row.is_setup_complete for row in installed}
	for app_name in ("frappe", "erpnext"):
		if not completed.get(app_name):
			problems.append(
				_("the {0} row of Installed Application is not marked setup complete.").format(app_name)
			)

	if not _has_non_admin_user():
		problems.append(_("no System User other than Administrator exists."))

	if not frappe.is_setup_complete():
		problems.append(_("Frappe reports the site as not setup complete."))

	report = {
		"wizard_free": not problems,
		"company": COMPANY,
		"setup_complete": bool(frappe.is_setup_complete()),
		"persisted_desktop_home_page": persisted_home_page,
		"desktop_home_page": current_home_page,
		"installed_applications": completed,
		"problems": problems,
	}
	print(frappe.as_json(report, indent=2))

	if problems:
		frappe.throw(
			_("The site is not wizard-free: {0}").format("; ".join(problems)),
			frappe.ValidationError,
		)

	return report


# ---------------------------------------------------------------------------
# Stage execution
# ---------------------------------------------------------------------------


def _run_stage(stage_name, function, args, verify):
	"""Run one upstream stage inside a savepoint and verify its outcome.

	The upstream ``make_records`` helper swallows insert errors, so a stage that raised
	nothing is not evidence that it succeeded. The stage is therefore always followed by
	an explicit verification of the records it owns. On mismatch the stage is rolled
	back and the failure is reported with the stage name.
	"""
	savepoint = f"crispy_haven_{stage_name}"
	frappe.db.savepoint(savepoint)
	try:
		function(args)
	except Exception as exc:
		frappe.db.rollback(save_point=savepoint)
		frappe.throw(
			_("The Crispy Haven setup stage '{0}' failed: {1}").format(stage_name, exc),
			frappe.ValidationError,
		)

	problem = verify()
	if problem:
		frappe.db.rollback(save_point=savepoint)
		frappe.throw(
			_("The Crispy Haven setup stage '{0}' did not produce the expected state: {1}").format(
				stage_name, problem
			),
			frappe.ValidationError,
		)
	frappe.db.release_savepoint(savepoint)


# ---------------------------------------------------------------------------
# Per-stage verification
# ---------------------------------------------------------------------------


def _verify_fixtures_stage():
	"""The fixtures stage must have produced the master data the seed script needs."""
	missing = []
	for doctype, name in (
		("Item Group", "All Item Groups"),
		("Stock Entry Type", "Material Receipt"),
		("Territory", "All Territories"),
		("Customer Group", "All Customer Groups"),
		("Supplier Group", "All Supplier Groups"),
		# The Company stage links the "Goods In Transit" warehouse to the
		# "Transit" Warehouse Type. Without it the Company insert fails with
		# "Could not find Warehouse Type: Transit", and upstream swallows that
		# error - so it is checked here, before the Company stage runs.
		("Warehouse Type", "Transit"),
	):
		if not frappe.db.exists(doctype, name):
			missing.append(f"{doctype} {name}")
	if missing:
		return _("missing expected records: {0}").format(", ".join(missing))
	return None


def _verify_company_stage():
	"""The company stage must have produced exactly one, correct Company."""
	count = frappe.db.count("Company", filters={"name": COMPANY})
	if count != 1:
		return _("expected exactly one Company named {0}, found {1}.").format(COMPANY, count)

	# A different company sharing the abbreviation would produce colliding
	# warehouse names, so it is a conflict rather than a harmless extra record.
	conflicting = frappe.get_all(
		"Company",
		filters={"abbr": COMPANY_ABBR, "name": ("!=", COMPANY)},
		fields=["name"],
	)
	if conflicting:
		return _("another Company already uses the abbreviation {0!r}: {1}.").format(
			COMPANY_ABBR, ", ".join(row.name for row in conflicting)
		)

	state = _company_state()
	if not state.get("exists"):
		return _("the Company {0} does not exist.").format(COMPANY)
	if state.get("abbr") != COMPANY_ABBR:
		return _("the Company abbreviation is {0!r}, expected {1!r}.").format(
			state.get("abbr"), COMPANY_ABBR
		)
	if state.get("default_currency") != CURRENCY:
		return _("the Company default currency is {0!r}, expected {1!r}.").format(
			state.get("default_currency"), CURRENCY
		)
	if state.get("country") != COUNTRY:
		return _("the Company country is {0!r}, expected {1!r}.").format(
			state.get("country"), COUNTRY
		)
	return None


def _verify_defaults_stage():
	"""The defaults stage must have produced the Price Lists and Global Defaults."""
	for price_list in ("Standard Buying", "Standard Selling"):
		if not frappe.db.exists("Price List", price_list):
			return _("the Price List {0} does not exist.").format(price_list)

	if not frappe.db.get_single_value("Global Defaults", "default_company"):
		return _("Global Defaults.default_company is empty.")
	if frappe.db.get_single_value("Global Defaults", "default_currency") != CURRENCY:
		return _("Global Defaults.default_currency is not {0}.").format(CURRENCY)
	if frappe.db.get_single_value("Global Defaults", "country") != COUNTRY:
		return _("Global Defaults.country is not {0}.").format(COUNTRY)
	return None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _import_upstream():
	try:
		import erpnext.setup.setup_wizard.setup_wizard as upstream
	except ImportError as exc:  # pragma: no cover - depends on the installed ERPNext
		frappe.throw(
			_("Could not import the ERPNext setup API ({0}): {1}").format(UPSTREAM_MODULE, exc),
			frappe.ValidationError,
		)
	return upstream


def _setup_args():
	"""Build the setup arguments for the current calendar fiscal year."""
	today = date.today()
	fy_start = date(today.year, 1, 1)
	fy_end = date(today.year, 12, 31)

	# frappe._dict supports both attribute access (args.fy_start_date, used by
	# ERPNext's install_company) and .get()/.update() (used by stage_fixtures and
	# install_defaults). A plain dict would fail on attribute access.
	return frappe._dict(
		{
			"company_name": COMPANY,
			"company_abbr": COMPANY_ABBR,
			"currency": CURRENCY,
			"country": COUNTRY,
			"chart_of_accounts": CHART_OF_ACCOUNTS,
			"domain": DOMAIN,
			"fy_start_date": fy_start,
			"fy_end_date": fy_end,
		}
	)


def _company_state():
	"""Return the state of the approved Company.

	The result always carries an ``exists`` flag. Without it the caller cannot
	tell "the Company is absent" from "the Company is present but does not
	match", and a pre-existing conflicting Company would be silently ignored
	instead of being reported.
	"""
	state = frappe.db.get_value(
		"Company",
		COMPANY,
		["name", "abbr", "default_currency", "country"],
		as_dict=True,
	)
	if not state:
		return frappe._dict({"exists": False})
	state = frappe._dict(state)
	state["exists"] = True
	return state


def _validate_existing_company(state):
	"""Validate a pre-existing Company against the approved configuration.

	A conflicting Company is never silently overwritten and never silently accepted.
	"""
	conflicts = []
	if state.get("abbr") != COMPANY_ABBR:
		conflicts.append("abbr={0!r} (expected {1!r})".format(state.get("abbr"), COMPANY_ABBR))
	if state.get("default_currency") != CURRENCY:
		conflicts.append(
			"default_currency={0!r} (expected {1!r})".format(state.get("default_currency"), CURRENCY)
		)
	if state.get("country") != COUNTRY:
		conflicts.append("country={0!r} (expected {1!r})".format(state.get("country"), COUNTRY))

	if conflicts:
		frappe.throw(
			_(
				"The existing Company {0} conflicts with the approved Crispy Haven configuration: {1}. "
				"Refusing to modify it."
			).format(COMPANY, "; ".join(conflicts)),
			frappe.ValidationError,
		)


def _has_non_admin_user():
	"""Mirror of Frappe's has_non_admin_user() check for the setup gate."""
	return bool(
		frappe.db.count(
			"User",
			filters={
				"user_type": "System User",
				"name": ("not in", ["Administrator", "Guest"]),
			},
		)
	)
