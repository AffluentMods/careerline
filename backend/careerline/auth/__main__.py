# SPDX-License-Identifier: Apache-2.0
"""Account recovery for whoever runs the server.

    python -m careerline.auth list                          # accounts on this server
    python -m careerline.auth reset-password EMAIL          # asks for a new password
    python -m careerline.auth reset-password EMAIL --turn-off-two-step

Being able to run this already means full control of the server and its database. A reset
signs the account out everywhere and shows up in its recent activity.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import sys

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline import db
from careerline.auth.sessions import revoke_other_sessions, utcnow
from careerline.config import get_settings
from careerline.models import AuditLog, MfaRecoveryCode, User
from careerline.security import passwords


class RecoveryError(Exception):
    pass


async def reset_password(
    session: AsyncSession, email: str, new_password: str, *, turn_off_two_step: bool = False
) -> User:
    user = await session.scalar(select(User).where(User.email == email.strip().lower()))
    if user is None:
        raise RecoveryError("No account has that email. Run: python -m careerline.auth list")
    if problem := passwords.password_problem(new_password, user.email):
        raise RecoveryError(problem)
    user.password_hash = await passwords.hash_password(new_password)
    user.password_changed_at = utcnow()
    if turn_off_two_step:
        user.mfa_enabled = False
        user.mfa_secret_enc = user.mfa_pending_secret_enc = None
        user.mfa_last_step = None
        await session.execute(delete(MfaRecoveryCode).where(MfaRecoveryCode.user_id == user.id))
    await revoke_other_sessions(session, user.id, keep=None)
    session.add(
        AuditLog(
            user_id=user.id,
            event="auth.password_reset",
            details={"two_step_turned_off": turn_off_two_step},
        )
    )
    await session.commit()
    return user


def _ask_password() -> str:
    if not sys.stdin.isatty():
        return sys.stdin.readline().rstrip("\r\n")
    first = getpass.getpass("New password: ")
    if getpass.getpass("Again: ") != first:
        raise RecoveryError("Those didn't match. Nothing was changed.")
    return first


async def _run(args: argparse.Namespace, password: str) -> None:
    db.init_engine(get_settings().async_database_url)
    try:
        async with db.get_sessionmaker()() as session:
            if args.command == "list":
                for u in await session.scalars(select(User).order_by(User.created_at)):
                    notes = [
                        "owner" if u.is_owner else "",
                        "two-step on" if u.mfa_enabled else "",
                        "" if u.has_password else "single sign-on only",
                    ]
                    print(u.email, " ".join(f"({n})" for n in notes if n))
                return
            user = await reset_password(
                session, args.email, password, turn_off_two_step=args.turn_off_two_step
            )
            print("Password changed, and every device was signed out.")
            if user.mfa_enabled:
                print(
                    "Two-step sign-in is still on. If you lost the device and the recovery "
                    "codes, run this again with --turn-off-two-step."
                )
    finally:
        await db.dispose_engine()


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="python -m careerline.auth",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list", help="list accounts")
    reset = sub.add_parser("reset-password", help="set a new password for an account")
    reset.add_argument("email")
    reset.add_argument("--turn-off-two-step", action="store_true")
    args = parser.parse_args()
    try:
        password = _ask_password() if args.command == "reset-password" else ""
        asyncio.run(_run(args, password))
    except RecoveryError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
