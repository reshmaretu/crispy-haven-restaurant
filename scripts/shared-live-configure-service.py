"""Compatibility shim for the Adapter service identity.

The real implementation now lives in the installed Crispy Haven app:

    crispy_haven/service_identity.py

and is invoked directly with:

    bench --site <site> execute crispy_haven.service_identity.provision_service_identity

This file remains so that the previously documented copy-into-the-app-package flow
keeps working, but it contains no duplicate provisioning logic. It delegates to the
app module, so the two paths cannot drift apart.

The API key and secret are read from the environment (ERPNEXT_API_KEY and
ERPNEXT_API_SECRET) and are never printed.
"""

import os

import frappe

ENV_API_KEY = "ERPNEXT_API_KEY"
ENV_API_SECRET = "ERPNEXT_API_SECRET"


def _load_service_identity_module():
	"""Import crispy_haven.service_identity, whether this file sits inside the app
	package or is executed from the bench apps directory."""
	try:
		from crispy_haven.service_identity import (  # noqa: F401
			assert_service_identity,
			provision_service_identity,
			reencrypt_service_identity,
		)

		return provision_service_identity, assert_service_identity, reencrypt_service_identity
	except ImportError:
		import importlib.util
		import os.path

		here = os.path.dirname(os.path.abspath(__file__))
		candidate = os.path.join(here, "service_identity.py")
		if not os.path.isfile(candidate):
			frappe.throw(
				"crispy_haven.service_identity is not importable and service_identity.py "
				"was not found next to this file.",
				frappe.ValidationError,
			)
		spec = importlib.util.spec_from_file_location("crispy_haven_service_identity", candidate)
		module = importlib.util.module_from_spec(spec)
		spec.loader.exec_module(module)
		return (
			module.provision_service_identity,
			module.assert_service_identity,
			module.reencrypt_service_identity,
		)


def configure_shared_live_service(api_key=None, api_secret=None):
	"""Provision the Adapter service identity.

	``api_key`` / ``api_secret`` are accepted for backwards compatibility but are
	ignored: the credentials are read from the environment so they never appear in a
	process listing. When they are supplied and the environment does not carry them,
	they are passed through to the environment for the duration of the call.
	"""
	provision, _, _ = _load_service_identity_module()

	if api_key and not os.environ.get(ENV_API_KEY):
		os.environ[ENV_API_KEY] = api_key
	if api_secret and not os.environ.get(ENV_API_SECRET):
		os.environ[ENV_API_SECRET] = api_secret

	return provision()


def assert_shared_live_service():
	"""Assert that the Adapter service identity is correctly provisioned."""
	_, assert_identity, _ = _load_service_identity_module()
	return assert_identity()


def reencrypt_shared_live_service(api_secret=None):
	"""Re-encrypt a known plaintext secret for the service user."""
	_, _, reencrypt = _load_service_identity_module()
	return reencrypt(api_secret)
