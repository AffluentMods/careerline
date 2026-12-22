# SPDX-License-Identifier: Apache-2.0
"""The assistant loop: model turn, run read tools, propose write tools, repeat (bounded)."""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from careerline.ai.prompting import load_prompt, untrusted
from careerline.ai.providers import ToolCall, Turn
from careerline.ai.service import AiClient, chat_step
from careerline.assistant.models import ChatMessage, Conversation, PendingAction
from careerline.assistant.tools import TOOLS, ToolError, as_json

MAX_STEPS = 6
MAX_HISTORY = 60
MAX_ATTACHMENT_CHARS = 60_000

_ATTACH_BLOCK = re.compile(
    r'\n*<untrusted_document kind="uploaded_file">\nFilename: ([^\n]+)\n\n.*?</untrusted_document>',
    re.S,
)


@dataclass(frozen=True, slots=True)
class Attachment:
    filename: str
    text: str


async def _next_seq(db: AsyncSession, conv: Conversation) -> int:
    last = await db.scalar(
        select(func.max(ChatMessage.seq)).where(ChatMessage.conversation_id == conv.id)
    )
    return int(last or 0) + 1


def _turn(m: ChatMessage) -> Turn:
    if m.role == "assistant":
        calls = [
            ToolCall(id=c["id"], name=c["name"], arguments=c.get("arguments", {}))
            for c in m.tool_calls
        ]
        return Turn(role="assistant", text=m.text, tool_calls=calls, native=m.native)
    if m.role == "tool":
        return Turn(role="tool", text=m.text, tool_call_id=m.tool_call_id)
    return Turn(role="user", text=m.text)


async def history(db: AsyncSession, conv: Conversation) -> list[ChatMessage]:
    rows = list(
        await db.scalars(
            select(ChatMessage)
            .where(ChatMessage.user_id == conv.user_id, ChatMessage.conversation_id == conv.id)
            .order_by(ChatMessage.seq)
        )
    )
    if len(rows) > MAX_HISTORY:
        # Start at a user message so tool calls and their results stay paired.
        asked = [i for i, m in enumerate(rows) if m.role == "user"]
        # One question can lead to a lot of tool calls: always keep the latest one whole.
        start = next((i for i in asked if i >= len(rows) - MAX_HISTORY), asked[-1] if asked else 0)
        rows = rows[start:]
    return rows


async def _decisions_since(db: AsyncSession, conv: Conversation, since: datetime | None) -> str:
    """Tell the model which of its proposals the user confirmed or rejected."""
    stmt = select(PendingAction).where(
        PendingAction.user_id == conv.user_id,
        PendingAction.conversation_id == conv.id,
        PendingAction.status != "pending",
    )
    if since:
        stmt = stmt.where(PendingAction.decided_at > since)
    rows = list(await db.scalars(stmt.order_by(PendingAction.decided_at)))
    if not rows:
        return ""
    lines = [f"- {a.summary} -> {a.status}{f' ({a.result})' if a.result else ''}" for a in rows]
    return (
        "(Since your last reply, the user decided on your proposals:\n" + "\n".join(lines) + ")\n\n"
    )


async def send(
    db: AsyncSession,
    ai: AiClient,
    conv: Conversation,
    text: str,
    today: date,
    attachments: list[Attachment] | None = None,
) -> None:
    """Add the user's message and run the loop. Commits as it goes."""
    previous = await history(db, conv)
    last_assistant = next((m.created_at for m in reversed(previous) if m.role == "assistant"), None)
    note = await _decisions_since(db, conv, last_assistant)
    files = attachments or []
    parts = [text] if text else []
    for a in files:
        safe_name = a.filename.replace("\n", " ").replace("\r", " ").strip()[:160] or "file"
        parts.append(
            untrusted(
                "uploaded_file", f"Filename: {safe_name}\n\n{a.text}", limit=MAX_ATTACHMENT_CHARS
            )
        )
    stored_text = "\n\n".join(parts)
    seq = await _next_seq(db, conv)
    db.add(
        ChatMessage(
            user_id=conv.user_id,
            conversation_id=conv.id,
            seq=seq,
            role="user",
            text=note + stored_text,
        )
    )
    if conv.title == "New conversation":
        first_line = text.strip().splitlines()[0][:80] if text.strip() else ""
        if not first_line and files:
            first_line = f"File: {files[0].filename}"[:80]
        conv.title = first_line or conv.title
    conv.updated_at = datetime.now(UTC)
    await db.commit()

    template = load_prompt("assistant")
    system, _ = template.render(today=today.isoformat(), message="")
    specs = [t.spec() for t in TOOLS.values()]
    for _step in range(MAX_STEPS):
        turns = [_turn(m) for m in await history(db, conv)]
        turns = [replace(t, text=ai.clean(t.text)) for t in turns]
        completion = await chat_step(
            ai,
            feature="assistant",
            system_prompt=(template.name, template.version, system),
            turns=turns,
            tools=specs,
            max_tokens=4000,
            effort="medium",
            subject={"conversation_id": str(conv.id)},
        )
        seq = await _next_seq(db, conv)
        db.add(
            ChatMessage(
                user_id=conv.user_id,
                conversation_id=conv.id,
                seq=seq,
                role="assistant",
                text=completion.text,
                tool_calls=[
                    {"id": c.id, "name": c.name, "arguments": c.arguments}
                    for c in completion.tool_calls
                ],
                native=completion.native,
            )
        )
        await db.flush()
        if not completion.tool_calls:
            await db.commit()
            return
        for call in completion.tool_calls:
            seq += 1
            result, name = await _run_tool(db, conv, call, today)
            db.add(
                ChatMessage(
                    user_id=conv.user_id,
                    conversation_id=conv.id,
                    seq=seq,
                    role="tool",
                    text=result,
                    tool_call_id=call.id,
                    tool_name=name,
                )
            )
        await db.commit()
    seq = await _next_seq(db, conv)
    db.add(
        ChatMessage(
            user_id=conv.user_id,
            conversation_id=conv.id,
            seq=seq,
            role="assistant",
            text="I stopped there to keep this short. Ask me to continue if you need more.",
        )
    )
    await db.commit()


async def _run_tool(
    db: AsyncSession, conv: Conversation, call: ToolCall, today: date
) -> tuple[str, str]:
    tool = TOOLS.get(call.name)
    if tool is None:
        return as_json({"error": f"Unknown tool {call.name!r}."}), call.name[:64]
    try:
        args = tool.parse(call.arguments)
        if tool.read is not None:
            return as_json(await tool.read(db, conv.user_id, args, today)), tool.name
        assert tool.describe is not None  # noqa: S101
        proposal = await tool.describe(db, conv.user_id, args)
    except ToolError as exc:
        return as_json({"error": str(exc)}), tool.name
    action = PendingAction(
        user_id=conv.user_id,
        conversation_id=conv.id,
        tool_call_id=call.id,
        tool=tool.name,
        arguments=args.model_dump(mode="json"),
        summary=proposal.summary[:500],
        details=proposal.details,
    )
    db.add(action)
    await db.flush()
    return as_json(
        {
            "status": "waiting_for_user_confirmation",
            "proposal": proposal.summary,
            "note": "Nothing has changed yet. The user will confirm or reject this in the app.",
        }
    ), tool.name


async def decide(db: AsyncSession, action: PendingAction, confirm: bool) -> bool:
    """Apply (or reject) a pending action, re-validating everything at apply time.
    Returns False if it was already decided. Caller commits."""
    if action.status != "pending":
        return False
    action.decided_at = datetime.now(UTC)
    if not confirm:
        action.status = "rejected"
        return True
    tool = TOOLS[action.tool]
    assert tool.apply is not None  # noqa: S101
    try:
        action.result = (await tool.apply(db, action.user_id, tool.parse(action.arguments)))[:500]
        action.status = "confirmed"
    except ToolError as exc:
        action.status, action.result = "failed", str(exc)[:500]
    return True


def details_of(action: PendingAction) -> list[dict[str, str]]:
    """Everything confirming would save. Proposals from before details were stored show their
    arguments instead, which are the same words."""
    if action.details:
        return action.details
    return [
        {"label": key.replace("_", " ").capitalize(), "value": str(value)}
        for key, value in action.arguments.items()
        if value not in (None, "") and not key.endswith("_id")
    ]


def display(messages: list[ChatMessage], actions: list[PendingAction]) -> list[dict[str, Any]]:
    """What the UI shows: user and assistant text, plus proposal cards in place."""
    by_call = {a.tool_call_id: a for a in actions}
    out: list[dict[str, Any]] = []
    for m in messages:
        if m.role == "user":
            text = (
                m.text.split(")\n\n", 1)[1]
                if m.text.startswith("(Since your last reply") and ")\n\n" in m.text
                else m.text
            )
            attached = [match.group(1).strip() for match in _ATTACH_BLOCK.finditer(text)]
            visible = _ATTACH_BLOCK.sub("", text).strip()
            item: dict[str, Any] = {"id": str(m.id), "role": "user", "text": visible}
            if attached:
                item["attachments"] = attached
            out.append(item)
        elif m.role == "assistant" and m.text.strip():
            out.append({"id": str(m.id), "role": "assistant", "text": m.text})
        elif m.role == "tool" and m.tool_call_id in by_call:
            a = by_call[m.tool_call_id]
            out.append(
                {
                    "id": str(a.id),
                    "role": "action",
                    "text": a.summary,
                    "details": details_of(a),
                    "status": a.status,
                    "result": a.result,
                    "tool": a.tool,
                }
            )
        elif m.role == "tool":
            out.append({"id": str(m.id), "role": "tool", "text": "", "tool": m.tool_name})
    return out
