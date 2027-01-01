# Boards API

Everything the web app does goes through a JSON API under `/api`. Scripts and assistants
use it with an **API token** (Project settings → API tokens).

```bash
export BOARDS_URL=https://yourteam.duckdns.org
export BOARDS_TOKEN=boards_...        # from a secret store, never committed or pasted in chat
auth=(-H "Authorization: Bearer $BOARDS_TOKEN" -H "Content-Type: application/json")
```

- A token acts as one team member: history and comments show that member's name.
- **Read-only** tokens can only `GET`. **Read & write** tokens can also create and change
  work items, sprints and capacity.
- Tokens can never manage sign-in, tokens, team members, project settings, integrations,
  snapshot restores, imports or resets (403).
- A wrong, expired or revoked token gets `401`; repeated bad tokens block the IP address for an
  hour. A member's tokens are revoked when an administrator sets or resets their password.
- Requests are rate limited (about 600 a minute, 240 changes a minute). A `429` response has
  a `Retry-After` header. API tokens are always limited, even an administrator's; in the browser
  an administrator signed in with a password is not (sign-in attempts are limited for everyone).
- Errors are `{"error": "message"}`.
- **Past the server's [monthly traffic limit](../deploy/README.md#monthly-traffic-limit), every API
  token is refused** with `503` and `code: "traffic_limit"`: "This month's traffic limit has been
  reached, so API tokens are refused. An administrator can lift it in Project settings → Traffic."
  That includes an administrator's tokens and the one Claude uses, so no work items can be created
  or updated with a token until it is lifted or the month ends. Only `/api/health`,
  `POST /api/auth/login`, `/api/auth/password` and `/api/auth/logout` (signing in and out, and
  changing your own password) and signed GitHub webhooks answer as usual.

## Reading

| Request | Returns |
| --- | --- |
| `GET /api/auth/status` | Who the token acts as (`user`; null while sign-in is off) |
| `GET /api/bootstrap` | `{ db }`: `members`, `sprints`, `capacities`, `workItems`, `links`, `settings` |

Useful lookups with `jq`:

```bash
db=$(curl -s "${auth[@]}" "$BOARDS_URL/api/bootstrap")
# Current sprint (today between its start and finish dates)
echo "$db" | jq -r --arg d "$(date +%F)" '.db.sprints[] | select(.startDate <= $d and .finishDate >= $d) | "\(.id) \(.name)"'
# Team members
echo "$db" | jq -r '.db.members[] | "\(.id) \(.name)"'
# A work item
echo "$db" | jq '.db.workItems[] | select(.id == 42)'
```

## Work items

Types: `Epic`, `Feature`, `Product Backlog Item`, `Bug`, `Task`. States: Epic/Feature
`New · In Progress · Done · Removed`; PBI/Bug `New · Approved · Committed · Done · Removed`;
Task `To Do · In Progress · Done · Removed`.

| Request | Body |
| --- | --- |
| `POST /api/workitems` | `{ "type", "title", ...fields, "position": "top" \| "bottom" }` |
| `PATCH /api/workitems/:id` | any fields to change |
| `POST /api/workitems/:id/move` | `{ "iterationId"?, "parentId"?, "state"?, "assignedTo"?, "afterId"?, "beforeId"? }` |
| `POST /api/workitems/bulk` | `{ "ids": [..], "changes": {..}, "addTags"?: [..], "removeTags"?: [..] }` |
| `DELETE /api/workitems/:id` | moves it to the recycle bin |
| `POST /api/workitems/:id/comments` | `{ "text": "<p>HTML</p>" }` |
| `POST /api/workitems/:id/hyperlinks` | `{ "url", "comment"? }` |
| `POST /api/links` | `{ "sourceId", "targetId", "type": "Related" \| "Predecessor" \| … }` |

Fields: `title`, `state`, `assignedTo` (member id), `iterationId` (sprint id, `null` = backlog),
`parentId`, `priority` (1–4), `effort` (story points), `businessValue`, `timeCriticality`,
`valueArea`, `risk`, `severity`, `activity`, `blocked`, `originalEstimate` / `remainingWork` /
`completedWork` (hours), `startDate` / `targetDate` / `dueDate` (`YYYY-MM-DD`), `description`,
`acceptanceCriteria`, `reproSteps`, `systemInfo` (HTML), `foundInBuild`, `integratedInBuild`, `tags`.

Every change response is `{ "delta": {...}, "result": <the item> }`.

Example: a PBI in the current sprint, then a task under it.

```bash
sprint=$(echo "$db" | jq -r --arg d "$(date +%F)" '.db.sprints[] | select(.startDate <= $d and .finishDate >= $d) | .id')
pbi=$(curl -s "${auth[@]}" -X POST "$BOARDS_URL/api/workitems" -d "$(jq -n --arg s "$sprint" '{
  type: "Product Backlog Item", title: "Set up the file explorer site", iterationId: $s, effort: 5,
  description: "<p>Why and what.</p>", acceptanceCriteria: "<ul><li>Done when…</li></ul>", tags: ["Infrastructure"] }')" | jq .result.id)
curl -s "${auth[@]}" -X POST "$BOARDS_URL/api/workitems" \
  -d "{\"type\":\"Task\",\"title\":\"Provision storage\",\"parentId\":$pbi,\"originalEstimate\":4}" | jq .result.id
```

## Monthly traffic limit

For administrators signed in with a session only: API tokens, other accounts and anyone while
sign-in is off get `403`.

| Request | Body | Returns |
| --- | --- | --- |
| `GET /api/traffic` | | `{ counting, usage, limitGib, stale }` |
| `PUT /api/traffic/limit` | `{ "limitGib": 1 to 500 }` | the same |
| `POST /api/traffic/lift` | | the same; `409` unless past the limit |

`usage` is `null` when the server doesn't count traffic (`counting: false`, and changes get `409`),
otherwise `{ month, usedBytes, limitBytes, over, checkedAt }`. `stale` is true when nothing has been
counted for 5 minutes. A change takes about 15 seconds to show in `usage`.

Past the limit, requests from anyone else get `503` with `{ "error", "code": "traffic_limit" }`, and
an address making many of them gets `429`.

## Sprints and capacity

| Request | Body |
| --- | --- |
| `POST /api/sprints` | `{ "name", "startDate", "finishDate", "goal"? }` |
| `PATCH /api/sprints/:id` | fields to change |
| `PUT /api/sprints/:id/capacity` | `{ "teamDaysOff": [{start,end}], "members": [{ memberId, activities: [{activity, capacityPerDay}], daysOff: [{start,end}] }] }` |
