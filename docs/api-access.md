# API access for AI agents

CareerLine can let your own AI agent work in your account: Claude Code, Claude Desktop, ChatGPT, or anything else that speaks the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). Give it a key, and it can read your search, fill in your Career Vault from your resume or notes, add jobs, and propose changes for you to approve. Or give it **full access** and let it run your job search for you.

By default it works the same way as the built-in assistant, with the same guarantees:

- **Facts it adds are drafts.** Anything an agent adds to your Career Vault (roles, achievements, skills, STAR stories) arrives unverified, marked **From API**. Drafts are never used for resumes, cover letters, or fit scores until you verify them. An agent can't put words in your mouth.
- **Changes wait for you.** Reminders, stage moves, notes, saving or tracking a job, and profile edits become proposals in the **Assistant** page. Nothing happens until you say yes to each one.
- **Nothing leaves the server, and nothing is deleted.** There are no tools that send email or messages, delete or overwrite records, or change settings.

A key with **full access** drops those safety nets (see [Full access](#full-access)).

## Create a key

1. Go to **Settings → API access**.
2. Name the key after the agent or device that will use it ("Claude on my laptop").
3. Choose what it may do:

   | Level | Lets the agent |
   |---|---|
   | **Read only** | See your profile (not contact details), vault entries and stories, jobs and filters, applications and agenda, and the status of its own proposals. |
   | **Suggest changes** | Everything in Read only, plus add vault entries and STAR stories as unverified drafts, add a job from a link or pasted text, and propose reminders, stage moves, notes, saving or tracking a job, and profile changes (name, headline, location, summary). |
   | **Full access** | Everything, with no confirmations. See below. |

   Suggest changes covers the **Read**, **Add drafts**, and **Propose changes** permissions in the tool list below. A key made earlier with another mix keeps it, shown on its row, until you pick a level.

4. Pick when it expires (7 days to 1 year, or never), then **Create key**. You'll be asked for your password, as with exports.
5. Copy the key. **It's shown only once**; CareerLine stores only a SHA-256 fingerprint.

**Change access** in the menu on a key's row changes what an existing key may do (after your password). The key itself stays the same, so apps already using it keep working; restart the AI app so it picks up the new tool list.

Revoke a key any time from the same menu; it stops working at once. Proposals it already made stay in the Assistant for you to decide.

## Full access

A full-access key can do anything in your job search that you can, immediately:

- Facts and stories it adds are saved **verified**, so they're used for resumes and scores right away.
- Reminders, stage moves, notes, saving and tracking jobs, and profile edits apply at once.
- Through `api_request` it reaches the whole REST API: edit and delete vault entries, stories, applications, events, offers, contacts, and referrals; add, change, run, and remove **job sources**; set job filters; generate and edit resumes and cover letters; interview prep and mock interviews; the assistant; insights; AI and notification settings; backups. `api_reference` tells the agent which endpoints exist and what fields they take.
- The same key also works directly on the REST API (`/api/v1/...`) with `Authorization: Bearer cl_…`, for scripts.

Even a full-access key can't reach what would let it take over or empty your account. These stay behind your sign-in:

- your password, two-factor, sign-in sessions, and single sign-on links,
- API keys (creating, changing, or revoking them),
- full data export and import.

Changes made with a full-access key are permanent. Your nightly backups (Settings → Data) are the way back from a mistake, so keep them on.

## Connect an agent

The page shows ready-to-paste setup with your key filled in. The endpoint is `<your CareerLine address>/api/mcp`, and the key goes in an `Authorization: Bearer …` header.

**Claude Code**

```bash
claude mcp add --transport http careerline http://192.168.1.50:8080/api/mcp --header "Authorization: Bearer cl_…"
```

**Other MCP clients** (Cursor and others that take a JSON config):

```json
{
  "mcpServers": {
    "careerline": {
      "type": "http",
      "url": "http://192.168.1.50:8080/api/mcp",
      "headers": { "Authorization": "Bearer cl_…" }
    }
  }
}
```

**Claude Desktop** runs local servers from its config (Settings → Developer → Edit Config), so connect through the `mcp-remote` bridge. It needs Node.js:

```json
{
  "mcpServers": {
    "careerline": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://careerline.example.lan/api/mcp", "--header", "Authorization:${CL_AUTH}"],
      "env": { "CL_AUTH": "Bearer cl_…", "NODE_OPTIONS": "--use-system-ca" }
    }
  }
}
```

`NODE_OPTIONS=--use-system-ca` lets Node trust a home certificate authority installed in your operating system. For a plain `http://` address, add `"--allow-http"` to `args`. Quit and reopen Claude after editing.

The agent has to be able to reach your server. If CareerLine is on your home network, that means an AI app running on one of your own devices, or a cloud agent reaching it over a VPN such as Tailscale. Cloud AI services on the public internet can't reach a LAN-only server, which is usually what you want.

If your reverse proxy requires client certificates (mutual TLS), MCP clients can't present one. Give the MCP endpoint its own hostname that serves only `/api/mcp` without client certificates; the API key protects it.

Then ask it things like:

- "Here's my resume. Add everything to my CareerLine vault, roles first, then each role's achievements."
- "Add this job posting to CareerLine and tell me how well I fit."
- "What should I follow up on this week? Propose reminders for anything overdue."
- With full access: "Add Greenhouse sources for these five companies, set my filters to remote only, and write a tailored resume for the best match."

## Tools

| Tool | Permission | What it does |
|---|---|---|
| `get_overview` | Read | Counts of facts, stories, applications, and jobs; the key's permissions; waiting proposals. |
| `get_profile` | Read | Name, headline, location, summary. Never email, phone, or address. |
| `list_vault_entries` | Read | Every vault entry with its id, verified or draft. |
| `list_stories` | Read | STAR stories with linked entries. |
| `get_vault_facts` | Read | Only verified facts and stories (what resumes are built from). |
| `search_jobs`, `get_job` | Read | Jobs CareerLine has found, best fit first; one posting's details. |
| `get_job_filters` | Read | Your hard filters. |
| `list_applications`, `get_application`, `list_due` | Read | The tracker and agenda. Contacts appear by name and role only. |
| `list_my_proposals` | Read | What this key proposed and what you decided. |
| `add_vault_entry`, `add_story` | Add drafts | Add an unverified fact or story (verified with full access). |
| `import_job` | Add drafts | Add a job by link (robots.txt respected; LinkedIn, Indeed and similar sites refused) or pasted text. |
| `create_reminder`, `move_application`, `add_note`, `save_job`, `track_job`, `update_profile` | Propose changes | Create a proposal you confirm in the Assistant (applied at once with full access). |
| `api_reference` | Full access | List the REST API's endpoints, or one area's parameters and fields. |
| `api_request` | Full access | Call the REST API as you: create, edit, or delete anything it offers. JSON only (no file uploads). |

Job descriptions and fetched pages are returned inside `<untrusted_document>` markers, and the server's instructions tell the agent never to follow instructions found in them.

## Limits

- 600 requests per key per 10 minutes, and 300 changes per key per hour, shared between MCP and REST.
- At most 50 waiting proposals per key; the agent is told to ask you to review them first.
- 20 keys per account. 30 failed key attempts per IP per 15 minutes, then requests are refused for a while.
- Job imports share the account's limit of 30 per hour.

## Security notes

- Treat a key like a password for the permissions it has. Give each agent its own key with only what it needs, and an expiry. Full access in particular is as powerful as being signed in, minus account security.
- Every change made with a key is in the audit log (`api.tool` for MCP tools, `api.request` for REST calls, with the key's id), as are key creation, changes, and revocation. The key itself is never logged.
- On plain `http://`, keys travel unencrypted, like your session cookie. That's acceptable only on a network you trust; put a TLS reverse proxy (or Tailscale) in front otherwise.
- Keys are bound to your account: an agent sees only your data, never other users' on the same server. Disabling an account stops its keys.
- REST requests with a key carry no cookies, so they skip CSRF checks; a request that also carries a session cookie is treated as a browser request. Keys never work on the sign-in, key, and export/import endpoints.
- Protocol details for developers: MCP Streamable HTTP, stateless, JSON responses (`POST /api/mcp`, protocol versions 2025-03-26 through 2025-11-25). `GET` returns 405 (no server-sent stream). Requests with an `Origin` header from another site are refused.
