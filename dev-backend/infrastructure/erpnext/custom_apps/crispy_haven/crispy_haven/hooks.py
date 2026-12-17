app_name = "crispy_haven"
app_title = "Crispy Haven"
app_publisher = "Crispy Haven"
app_description = "Crispy Haven restaurant foundation on Frappe and ERPNext."
app_license = "MIT"

required_apps = ["erpnext", "hrms"]

after_install = "crispy_haven.install.ensure_foundation"
after_migrate = "crispy_haven.install.ensure_foundation"
auth_hooks = ["crispy_haven.permissions.restrict_m5_api_access"]

doc_events = {
    "Sales Order": {
        "validate": "crispy_haven.order_validation.validate_restaurant_order",
        "before_cancel": "crispy_haven.order_validation.validate_order_cancellation",
    },
    "Stock Entry": {
        "validate": "crispy_haven.order_validation.validate_kitchen_stock_entry",
        "before_cancel": "crispy_haven.order_validation.validate_kitchen_stock_entry_cancellation",
    },
    "Comment": {
        "before_save": "crispy_haven.audit.prevent_audit_comment_mutation",
        "on_trash": "crispy_haven.audit.prevent_audit_comment_deletion",
    },
}

scheduler_events = {
    "cron": {
        "* * * * *": [
            "crispy_haven.api.expire_unpaid_orders",
        ],
    },
}
