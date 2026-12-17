"""Parse and compare candidate Kong templates without contacting a gateway."""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
KONG_ROOT = ROOT / "dev-backend" / "infrastructure" / "kong"

# Ordered exactly as the two declarative templates. /ready is intentionally internal.
EXPECTED_ROUTES = [
    (("/health",), ("GET", "OPTIONS")),
    (("/api/v1/menu",), ("GET", "OPTIONS")),
    (("~/api/v1/menu/image/[^/]+$",), ("GET", "OPTIONS")),
    (("/api/v1/auth/login",), ("POST", "OPTIONS")),
    (("~/api/v1/auth/(refresh|logout)$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders$",), ("POST", "OPTIONS")),
    (("~/api/v1/offline/operations$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+$",), ("PATCH", "OPTIONS")),
    (("~/api/v1/orders$",), ("GET", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/status-history$",), ("GET", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/void$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/refund$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/reject$",), ("POST", "OPTIONS")),
    (("/api/v1/orders/pay",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/payment-attempts$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/payment-attempts/[^/]+$",), ("GET", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/payment-attempts/[^/]+/qr$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/payment-attempts/[^/]+/(cancel|simulate-card)$",), ("POST", "OPTIONS")),
    (("~/api/v1/demo/payment-attempts/[^/]+/result$",), ("POST", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/receipt$",), ("GET", "OPTIONS")),
    (("/api/v1/kitchen/queue",), ("GET", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/checklists$",), ("GET", "OPTIONS")),
    (("~/api/v1/orders/[^/]+/checklists/[^/]+$",), ("PATCH", "OPTIONS")),
    (("~/api/v1/status$",), ("GET", "OPTIONS")),
    (("/api/v1/status/events",), ("GET", "OPTIONS")),
]
JWT_ROUTE_INDEXES = {4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19, 20, 21, 22}
RATE_LIMIT_ROUTE_INDEXES = {3, 5, 6, 18}


def load_projection(path):
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    services = document.get("services") or []
    if len(services) != 1:
        raise AssertionError(f"{path.name}: expected exactly one Adapter service")
    routes = services[0].get("routes") or []
    route_projection = [
        (tuple(route.get("paths") or []), tuple(route.get("methods") or []))
        for route in routes
    ]
    if any(route.get("strip_path") is not False for route in routes):
        raise AssertionError(f"{path.name}: every route must preserve the Adapter path")
    route_indexes = {route["name"]: index for index, route in enumerate(routes)}
    if len(route_indexes) != len(routes):
        raise AssertionError(f"{path.name}: route names must be unique")

    plugins = []
    for plugin in document.get("plugins") or []:
        route_name = plugin.get("route")
        if route_name is not None and route_name not in route_indexes:
            raise AssertionError(f"{path.name}: plugin references unknown route {route_name}")
        plugins.append({
            "name": plugin.get("name"),
            "route_index": route_indexes.get(route_name),
            "config": plugin.get("config") or {},
        })

    jwt_indexes = {
        plugin["route_index"] for plugin in plugins if plugin["name"] == "jwt"
    }
    rate_indexes = {
        plugin["route_index"] for plugin in plugins if plugin["name"] == "rate-limiting"
    }
    if jwt_indexes != JWT_ROUTE_INDEXES:
        raise AssertionError(f"{path.name}: JWT route set differs: {sorted(jwt_indexes)}")
    if rate_indexes != RATE_LIMIT_ROUTE_INDEXES:
        raise AssertionError(f"{path.name}: rate-limited route set differs: {sorted(rate_indexes)}")
    for plugin in plugins:
        if plugin["name"] == "jwt":
            config = plugin["config"]
            if config.get("key_claim_name") != "key" or config.get("claims_to_verify") != ["exp"]:
                raise AssertionError(f"{path.name}: JWT key/expiry policy drift")
    return {
        "routes": route_projection,
        "plugins": plugins,
        "jwt_route_count": len(jwt_indexes),
        "rate_limited_route_count": len(rate_indexes),
    }


def main():
    local = load_projection(KONG_ROOT / "kong.local.yml")
    test = load_projection(KONG_ROOT / "kong.test.template.yml")
    if local != test:
        raise AssertionError("Local and test Kong route/plugin projections differ")
    if local["routes"] != EXPECTED_ROUTES:
        raise AssertionError("Kong templates differ from the implemented/fail-closed Adapter route matrix")
    flattened_paths = [path for paths, methods in local["routes"] for path in paths]
    if any("/api/v1/admin" in path for path in flattened_paths):
        raise AssertionError("Deferred Admin API must remain unmatched")
    for paths, methods in local["routes"]:
        if paths == ("~/api/v1/orders/[^/]+$",) and "GET" in methods:
            raise AssertionError("Per-order GET must remain unmatched")
    print(json.dumps({
        "parity": "PASSED",
        "templates": ["kong.local.yml", "kong.test.template.yml"],
        "route_count": len(local["routes"]),
        "jwt_protected_route_count": local["jwt_route_count"],
        "rate_limited_route_count": local["rate_limited_route_count"],
        "admin_route": "UNMATCHED",
        "per_order_get": "UNMATCHED",
        "gateway_contacted": False,
    }, indent=2))


if __name__ == "__main__":
    main()
