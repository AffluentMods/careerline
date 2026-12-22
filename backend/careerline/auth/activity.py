# SPDX-License-Identifier: Apache-2.0
"""Which audit entries people see under Settings, Security, and what they're called."""

from __future__ import annotations

LABELS: dict[str, str] = {
    "auth.register": "Account created",
    "auth.login": "Signed in",
    "auth.login_failed": "Failed sign-in: wrong password",
    "auth.login_mfa_challenge": "Password accepted, two-step code asked for",
    "auth.mfa_failed": "Wrong two-step code",
    "auth.logout": "Signed out",
    "auth.reauth_failed": "Wrong password when confirming it's you",
    "auth.password_changed": "Password changed",
    "auth.password_change_failed": "Password change failed: wrong password",
    "auth.password_reset": "Password reset from the server's command line",
    "auth.email_changed": "Email address changed",
    "auth.email_change_failed": "Email change failed: wrong password",
    "auth.mfa_enabled": "Two-step sign-in turned on",
    "auth.mfa_disabled": "Two-step sign-in turned off",
    "auth.recovery_codes_regenerated": "New recovery codes made",
    "auth.session_revoked": "A device was signed out",
    "auth.sso_linked": "Single sign-on connected",
    "auth.sso_unlinked": "Single sign-on disconnected",
    "api_token.created": "API key created",
    "api_token.updated": "API key changed",
    "api_token.revoked": "API key removed",
    "data.exported": "All data exported",
    "data.imported": "Data imported",
}
