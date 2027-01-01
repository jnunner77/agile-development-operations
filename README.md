# Boards — an Azure DevOps-style backlog & sprint manager

A self-hosted clone of the Azure DevOps **Boards** experience: product backlogs, Kanban boards,
sprints with taskboards, capacity planning with days off, and rich work items — plus snapshots
and backups of all your data.

Built with React and TypeScript; the server uses only Node's built-in modules, and data is stored
as JSON on the server.

## Quick start

```bash
npm install
npm run build     # build the web client
npm start         # http://localhost:4000
```

(`npm start` without a build serves only the API.)

For development with hot reload (API on :4000, UI on :5173 with a proxy):

```bash
npm run dev
```

On first start the server creates `data/db.json` with a demo project (team, five sprints around
today's date, epics → features → backlog items → tasks, with history for burndown charts).
Start empty instead with `SEED=empty npm start`, or use **Project settings → Snapshots & backups → Reset**.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | HTTP port |
| `DATA_DIR` | `./data` | Where the database and snapshots are stored |
| `SEED` | `demo` | `demo` or `empty` — data created when no database exists yet |
| `AUTH_DISABLED` | _(unset)_ | Set to `1` to force sign-in off (recovery if every administrator is locked out) |
| `SECURITY_ALLOWLIST` | _(unset)_ | Comma-separated IPs or IPv4 ranges never rate limited or blocked (e.g. an office's shared address) |
| `TRUST_PROXY` | _(unset)_ | Set when running behind a reverse proxy (e.g. `1` for one hop) so HTTPS is detected and sign-in cookies are marked Secure |
| `TRAFFIC_DIR` | _(unset)_ | Where `deploy/ops` keeps the monthly traffic limit (see *Monthly traffic limit*); unset, there is none |

## Deploying

The repository includes a Dockerfile and a `docker-compose.yml` that runs the app behind Caddy
with automatic HTTPS. [`deploy/README.md`](deploy/README.md) walks through hosting it for free on a
Google Cloud e2-micro VM with a DuckDNS host name, plus upgrades, backups and troubleshooting,
and describes the built-in protections (rate limits, temporary blocks, security headers,
hardened containers) in its *Security* section. Administrators signed in through the browser aren't
rate limited (except sign-in attempts), so bulk clean-ups don't hit `429`.

```bash
cp deploy/.env.example .env    # set DOMAIN
docker compose up -d --build
```

## Features

### Work items
- Types from the Scrum process: **Epic, Feature, Product Backlog Item, Bug, Task**, each with its own
  states (New → Approved → Committed → Done, To Do → In Progress → Done, …) and reasons.
- Fields: title, state, assigned to, area, iteration, **description**, **acceptance criteria**,
  **repro steps** & system info (bugs), priority, severity, **effort (story points)**, business value,
  time criticality, value area, risk, activity, blocked, **original estimate / remaining / completed
  work (hours)** with roll-up from children, start / target / **due dates**, found-in / integrated-in
  build and **tags** (with autocomplete).
- Rich-text editor (bold, italic, lists, code, links, pasted images) — all HTML is sanitized.
- **Parent / child hierarchy** (Epic → Feature → PBI/Bug → Task) with validation and cycle prevention.
- **Related links** (Related, Predecessor/Successor, Duplicate/Duplicate Of, Tests/Tested By) and
  hyperlinks.
- **Discussion** (comments with edit/delete) and a full **history** of every field change.
- Copy work item (optionally with children), delete to a **recycle bin**, restore.
- Shareable URLs: any page with `?wi=<id>` opens that work item.

### Backlogs (list view)
- Epics, Features and Backlog items levels, ordered by drag and drop (stack rank).
- Expand rows to see children; add child items inline with `+`.
- View options: show **parents** (hierarchy), in-progress items, completed children, items already
  planned in sprints; keyword/type/state/assignee/tag/iteration filters.
- Multi-select (Ctrl/Shift-click) with bulk move-to-sprint, assign, change state, re-parent, add or
  remove tags, delete.
- **Planning pane**: drag items onto a sprint to plan them, or onto the backlog to move them back.
  Open child tasks travel with their parent.

### Boards (Kanban)
- Column per state for each backlog level; drag cards between columns and reorder within a column.
- Cards show assignee, effort, iteration, due date (overdue highlighted), tags and a child checklist.

### Sprints
- Create, edit (dates & sprint goal) and delete sprints; next sprint dates are suggested.
- **Taskboard**: rows per backlog item (or per person), To Do / In Progress / Done columns, drag tasks
  across columns and rows, inline remaining-hours editing, person filter.
- **Sprint backlog**: ordered list of the sprint's items and their tasks. **Column options** picks
  which columns it shows (ID, type, priority, business value, estimates, completed work, dates,
  parent, area path and more); each browser remembers its choice, and **Reset to defaults** undoes it.
- **Move work out of a sprint**: any item's menu (right-click or `…`) on the taskboard or sprint
  backlog has **Move to next sprint** and **Move to backlog**; the sprint's `…` menu moves *all*
  unfinished work at once. Open tasks travel with their backlog item; finished work stays put.
- **Planning pane** on the taskboard and sprint backlog: drag a backlog item (or task) onto another
  sprint or the backlog.
- **Capacity**: per member activities & hours per day, **personal days off** and **team days off**
  (date ranges), copy from a previous sprint. Working days are configurable.
- **Work details** panel: remaining work vs. remaining capacity for the team, per activity and per person.
- **Analytics**: sprint burndown (reconstructed from history, with ideal trend and available capacity)
  and velocity across sprints.

### Sign-in (optional)
Off by default, so the app works as before with a "who am I" picker. To turn it on:

1. In **Project settings → Team members**, give each person a **username**.
2. In **Project settings → Authentication**, tick **Administrator** for at least one of them and
   give them a password (**Set password…**), then tick **Require people to sign in** and save.
3. Give everyone else a temporary password with **Set password…** and tell them what it is. They
   sign in with their username and that password, then choose their own. Nobody can set the first
   password of an account themselves, so an account without a password can't be signed in to.

- **Passwords** are stored as salted scrypt hashes in `DATA_DIR/auth.json`, never in plain text and
  never sent to browsers, snapshots or backup exports. They must be at least 8 characters.
- **Expiry**: passwords expire after 60 days by default (configurable, or off). An expired password
  still works once, to choose a new one.
- **Session timeout**: people are signed out after 60 minutes of inactivity by default
  (configurable, 5 minutes to 7 days). Restarting the server signs everyone out.
- **Lockout**: 5 wrong passwords, each within 15 minutes of the last, lock that username for 5 minutes.
- **Comments**: people can edit or delete only their own comments; administrators can change
  anyone's. API tokens can change only the comments of the member they act as.
- **Administrators** can change these settings, set a temporary or permanent password for anyone,
  reset a password (the person can't sign in until an administrator sets a new one), make others administrators,
  and are the only ones who can change team members, project settings, restore snapshots, import
  backups or reset data. The app never lets you remove the last administrator who can sign in.
- **Locked out?** Start the server with `AUTH_DISABLED=1`, fix the accounts in Project settings,
  then restart without it. This is also the way back in if sign-in is on and no administrator has a
  password (team member changes, restores and imports are then refused): set one under
  **Authentication → Set password…** while sign-in is forced off.

Use HTTPS (for example behind a reverse proxy) if the app is reachable beyond your own machine;
otherwise passwords travel over the network unencrypted.

### Monthly traffic limit
On a server set up with [`deploy/ops`](deploy/ops/README.md#monthly-traffic-limit), the web traffic
sent each month is counted, and past a limit (20 GiB) only administrators are let in; everyone else
gets a small sign-in page, and API tokens are refused. **Project settings → Traffic**, for signed-in
administrators, shows the usage, changes the limit and lifts the cutoff. Traffic past the limit still
costs money and there is no maximum bill ([details](deploy/README.md#monthly-traffic-limit)).

### Development links (GitHub)
- Connect a GitHub repository in **Project settings → Integrations** (administrators): create a
  webhook secret, then add the webhook in GitHub using the URL and events shown on that page.
- Branches named `wi/123-short-title`, and commits or pull requests that mention `AB#123`,
  appear in work item 123's **Development** section with their status (open, merged, closed,
  deleted) and CI result. Every commit pushed to a `wi/123-…` branch is linked.
- Optional automation: opening a pull request moves linked backlog items to *Committed* and
  tasks to *In Progress*; merging into the default branch moves them to *Done*. Work never moves
  backwards, drafts don't move anything, and epics and features are never moved.
- Board cards show linked pull requests with their status and checks.
- Deliveries are verified with the webhook secret (HMAC-SHA256); unsigned or tampered requests
  are rejected. The secret is stored outside the database and never sent to browsers or backups.

### Phones and tablets
- On phones a tab bar along the bottom replaces the side menu; tables show only the key
  columns; boards swipe one column at a time; the taskboard stacks each item's To Do /
  In Progress / Done; the work item form and dialogs fill the screen.
- Dragging isn't available on most touch screens, so every drag action has a menu
  alternative on the ⋯ button: Move up / down / to top / to bottom, Move to iteration,
  Change state, Change parent and Assign to.
- Side panes (Planning, Work details) open under the content on small screens and start closed.

### API tokens
- **Project settings → API tokens** creates tokens for scripts and assistants (such as Claude).
  A token acts as one team member, is read-only or read & write, expires (up to a year) and
  can be revoked. Only a hash is stored, outside the database, snapshots and backups. Each member
  can have 20 active tokens; expired ones stop counting at once and are removed 30 days after
  they expire.
- Use it as `Authorization: Bearer <token>`. Tokens can't administer the project or create
  more tokens. See [`docs/api.md`](docs/api.md) for the endpoints.
- When an administrator sets or resets someone's password, that person's tokens are revoked too
  (as when taking back a compromised account). Turning sign-in on lists the tokens that already
  exist (any made while it was off could have been made by anyone) and revokes them unless you
  untick it.

### Snapshots & backups
- **Snapshots**: named point-in-time copies of everything (items, history, comments, links, sprints,
  capacity, team, settings). Restore, rename, download or delete. Up to 50 snapshots taken by hand are
  kept (an administrator can delete old ones to make room); automatic and safety snapshots don't count.
- **Automatic snapshots** on a schedule with retention (default: daily, keep 14).
- A **safety snapshot** is always taken before a restore, import or reset, so every one of those can be undone.
- **Export** the whole project as a JSON file and **import** it (or a downloaded snapshot) elsewhere.

### Collaboration
- Changes are pushed to every open browser instantly (server-sent events).
- With sign-in off (the default), pick "who you are" in the top bar; it's recorded in history and
  comments. Turn sign-in on in Project settings to have everyone sign in with a password.

## Architecture

The server follows an *onion* architecture: business rules sit in the centre, everything else
plugs in from the outside, and the TypeScript compiler refuses to build if a layer reaches
outward. It has no runtime dependencies: only TypeScript (run directly by Node) and Node's
built-in modules.

```
src/
  shared/          Result and Brand helpers. Plain TypeScript.
  domain/          Business rules, with no Node or browser APIs: the process template (types,
                   states), dates, capacity and burndown, and the aggregates (work items with their
                   development links, links, recycle bin, sprints, capacity plans, team members,
                   project settings, sign-in accounts and settings, API tokens, the GitHub
                   integration, snapshots) with their rules (passwords, lockout, sessions, keeping
                   an administrator, what source control activity links to and how it moves work
                   along the board, the snapshot cap, schedule and retention), errors, events and
                   repository interfaces.
  application/     One class per use case (create, move, bulk edit, copy, restore; sprints,
                   capacity, members, settings; sign in, identify a caller, passwords, tokens;
                   receive a GitHub delivery, its settings and secret; take, restore and download
                   snapshots, export, import and reset, the scheduled snapshot), who may
                   administer the project, the ports they need (clock, ids, events, unit of work,
                   password hashing, secrets, webhook signatures, GitHub payloads, snapshots, the
                   whole project, committed changes), who is calling (from a session, an API token
                   or the X-User header) and the API's data contracts.
  infrastructure/  Adapters for those ports: the JSON document store (atomic writes to
                   data/db.json) and repositories over it; auth.json, api-tokens.json and
                   integrations.json (kept apart, readable by the server only); snapshot files
                   (data/snapshots); the demo project; scrypt; HMAC webhook signatures and the
                   translation of GitHub's payloads; in-memory sessions, lockouts and recent
                   deliveries; a scheduler; in-memory versions of everything for tests.
  presentation/    node:http routes: parse requests by hand, call a use case, map its errors to
                   HTTP statuses. Also the session cookie, the gate that decides which requests
                   need signing in, the GitHub webhook (checked before its body is read), and the
                   request pipeline (http/pipeline): security headers, rate limits and temporary
                   bans, the cross-site check, trusted proxies, the live update stream, bootstrap,
                   health and the built client.
  main.ts          Starts the server. compose.ts wires the concrete classes together.
client/   React + Vite single-page app (zustand store, react-router). Uses the domain's pure code.
tests/    node:test tests mirroring src/, plus the suites in tests/app that drive the whole app
          over HTTP (with small expect and request helpers in tests/app/support).
e2e/      Playwright smoke tests that drive the UI
```

Each layer is its own TypeScript project (`src/<layer>/tsconfig.json`) and may only import the
layers inside it. `npm run typecheck` (`tsc -b`) fails if the domain imports infrastructure, if an
inner layer uses Node APIs such as `process` or `console`, or if code uses syntax Node can't strip
(`enum`, constructor parameter properties). Node 22.18+ runs the TypeScript directly; there is no
build step for the server.

Every change runs as one unit of work against a copy of the database; on success it is persisted
and the changed entities are returned as a *delta* and broadcast to other clients.

## Tests

```bash
npm run typecheck                 # tsc -b: also checks the layer boundaries
npm test                          # every test, on node:test: the layers and the whole app
npm run build && npm start &      # then, against a fresh demo database:
BASE_URL=http://localhost:4000 npm run test:e2e
BASE_URL=http://localhost:4000 npm run test:e2e:mobile   # same, as a phone (touch, small screen)
```

The e2e test uses Playwright's Chromium; set `CHROMIUM_PATH` to use a specific browser binary.
