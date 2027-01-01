# Deploying Boards

The app ships as a Docker image. `docker-compose.yml` runs it behind [Caddy](https://caddyserver.com),
which gets and renews a free HTTPS certificate automatically. Data lives in a Docker volume, so
rebuilding or upgrading the app never touches it.

This guide sets it up on a **Google Cloud "always free" e2-micro VM** with a free
**DuckDNS** host name. The same steps work on any Linux server with Docker; skip the Google Cloud
and DuckDNS parts if you already have a server and a domain.

> **Check the free-tier terms before you start.** When this was written, Google's free tier
> included one e2-micro VM per month in `us-west1`, `us-central1` or `us-east1`, 30 GB of
> standard persistent disk and 1 GB of outbound traffic (plenty for a team tracker). Google also
> charges for external IPv4 addresses on many VMs; confirm on the
> [free tier page](https://cloud.google.com/free/docs/free-cloud-features#compute) whether the
> free VM's address is covered, and set a budget alert (step 1) so any charge shows up early.

## What you need

- A Google account with billing enabled (a card is required even for free-tier use).
- A free [DuckDNS](https://www.duckdns.org) account (sign in with GitHub or Google).
- About 30 minutes.

## 1. Create the VM

In the [Google Cloud console](https://console.cloud.google.com):

1. Create a project (or pick one), then **Billing → Budgets & alerts → Create budget** with a
   budget of $1 so you're emailed if anything is ever charged.
2. Open **Cloud Shell** (the `>_` icon at the top right). First enable Compute Engine for the
   project (billing must be linked to the project for this to work):

   ```bash
   gcloud services enable compute.googleapis.com
   ```

   Give it a minute or two after this finishes: the project's default network is still being
   set up, and creating a VM too soon fails with a "Retry … network connectivity issues" error.
   If you see that, wait a minute and run the command again. Then create the VM and firewall rule:

   ```bash
   gcloud compute instances create boards \
     --zone=us-central1-a \
     --machine-type=e2-micro \
     --image-family=debian-12 --image-project=debian-cloud \
     --boot-disk-size=30GB --boot-disk-type=pd-standard \
     --tags=boards-web

   gcloud compute firewall-rules create boards-allow-web \
     --allow=tcp:80,tcp:443,udp:443 --target-tags=boards-web
   ```

   The machine type, one of the three free regions, and the 30 GB *standard* disk are what keep
   it inside the free tier.

3. Note the VM's **external IP** from the output (or **Compute Engine → VM instances**).

## 2. Get a host name

1. Sign in at [duckdns.org](https://www.duckdns.org), add a subdomain (e.g. `yourteam` →
   `yourteam.duckdns.org`) and set its IP to the VM's external IP.
2. Copy the **token** shown at the top of the DuckDNS page; you'll use it in step 4.

## 3. Prepare the VM

Connect with `gcloud compute ssh boards --zone=us-central1-a` (or the **SSH** button in the
console), then:

```bash
# 2 GB of swap: the e2-micro has 1 GB of RAM, and building the image needs a bit more.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Docker and git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
sudo apt-get install -y git
exit   # sign out and back in so the docker group applies
```

## 4. Install the app

Reconnect, then clone the repository:

```bash
git clone https://github.com/jnunner77/agile-development-operations.git
cd agile-development-operations
```

If the repository is private, GitHub will ask for credentials: use your GitHub username and a
[fine-grained personal access token](https://github.com/settings/personal-access-tokens) with
read-only **Contents** access to this repository as the password.

Keep the DuckDNS name pointed at the VM (the external IP can change if the VM is stopped and
started):

```bash
chmod +x deploy/*.sh
DUCKDNS_DOMAIN=yourteam DUCKDNS_TOKEN=your-token deploy/duckdns.sh && echo updated
( crontab -l 2>/dev/null; echo "*/5 * * * * DUCKDNS_DOMAIN=yourteam DUCKDNS_TOKEN=your-token $PWD/deploy/duckdns.sh" ) | crontab -
```

Configure and start:

```bash
cp deploy/.env.example .env
nano .env          # set DOMAIN=yourteam.duckdns.org, and SEED=empty or demo
docker compose up -d --build
docker compose ps  # both services should be "running"; the app shows "(healthy)"
```

The first build takes several minutes on an e2-micro. Caddy then requests the certificate;
open `https://yourteam.duckdns.org` once `docker compose logs caddy` shows `certificate obtained`.

## 5. Turn on sign-in straight away

Until sign-in is on, anyone who finds the address can use the app and make themselves an
administrator. Right after the first start:

1. **Project settings → Team members**: give yourself a username. In **Project settings →
   Authentication**, make yourself an administrator and set your password (**Set password…**,
   untick *Make them choose a new password*).
2. Turn sign-in on and sign in.
3. Add everyone else with a username and a temporary password (see *Sign-in* in the main README).

## 6. Connect GitHub (optional)

To link branches, commits and pull requests to work items, sign in as an administrator, open
**Project settings → Integrations**, and follow the three steps there: create a secret, add
the webhook in your GitHub repository (`https://yourteam.duckdns.org/api/integrations/github/webhook`,
content type `application/json`), and check the *ping* arrives under *Recent deliveries*.

## Automatic operations

Set up [`deploy/ops`](ops/README.md) once and the server looks after itself. Every night it:
- backs up every app that keeps data and copies the archives to a Cloud Storage bucket
- updates each app when `main` changed, rolling back a version that doesn't come up healthy
  (and between nights it checks `main` every 5 minutes, so a merge goes live within minutes)
- cleans up old Docker images
- checks the sites, certificates and disk
- emails you through healthchecks.io only when something needs you

Debian security updates install on their own, with reboots only in a 04:15 window. All of it
stays inside the free tier. The commands below are for doing the same by hand.

## Monthly traffic limit

Google bills what the VM sends to the internet past the first 1 GB a month. To keep a flood of
requests from running that up unnoticed, [`deploy/ops`](ops/README.md#monthly-traffic-limit) counts
the web traffic the server sends for Boards, the binder and BC roads together, and once a month's
limit is reached (20 GiB unless changed) lets **only administrators** in. Normal use is a few GiB.
It starts counting when `deploy/ops/install.sh` has run; without it nothing is ever cut off.

Normally until the 1st of the next month (US Pacific time; see [If counting stops](#if-counting-stops)),
or until an administrator lifts it:

- **Boards** lets in only administrators signed in through the browser. Everyone else, signed in or
  not, gets a `503` (a `429` after too many in a minute), and signed-out visitors get a small page with a sign-in form instead of the
  app. Live updates and downloads that other people had open are closed. Signing in and out,
  changing an expired or temporary password, signed GitHub webhooks and `/api/health` still work.
- **API tokens are refused**, an administrator's too, including the one Claude uses. Scripts and
  Claude sessions can't create or update work items until the limit is lifted or the month ends.
- **The binder** does the same, for its own administrators.
- **BC roads** is closed to everyone, except `/api/health`, so the nightly checks and updates carry on.

"Administrator" means every account marked as one in Boards (in the binder, every binder
administrator), so check both lists if it should be only you.

**Manage it** in **Project settings → Traffic** (signed-in administrators only; with sign-in off
there are none): the figure so far, the limit (1 to 500 GiB) and **Lift the cutoff**, which lets
everyone back in for one more limit's worth of traffic this month. It is not unlimited: when that is
used too, the sites close again. Changes apply within about 15 seconds. Without the web page, on the VM:

```bash
sudo ~/agile-development-operations/deploy/ops/traffic.sh --status
sudo ~/agile-development-operations/deploy/ops/traffic.sh --lift
```

#### If counting stops

The last decision stands until a count succeeds, also past the 1st: open sites stay open, and closed
ones stay closed to everyone but administrators until counting works again or the limit is lifted.
Administrators can still sign in, the nightly report lists it as a problem, and healthchecks.io
emails you once the pings stop, which can take about a day. Lifting in Boards works while the
service runs, even if it can't count. If it has no effect, the service isn't running. On the VM:

```bash
systemctl status nunner-traffic --no-pager
sudo systemctl restart nunner-traffic
sudo ~/agile-development-operations/deploy/ops/traffic.sh --lift   # if it still can't count
```

**This is not a maximum bill.** It slows the cost down; it doesn't stop it. At the North America
rate of about $0.12 a GiB, reaching 20 GiB costs about $2.28 (the first GB is free), more for dearer
destinations. Past that, each further 100 GiB would be about $12, and each lift allows about $2.40
more. Outgoing traffic that isn't counted (copies and pulls, price lookups, SSH) is extra, and
should be small.

Past the limit, one address can load the sign-in page about 20 times a minute. Other requests have
their own allowance of 20 a minute, after which they get a `429` instead of the `503`: a shorter
refusal that still costs a little. So does the sign-in page past its 20. Many addresses each get
that allowance, so the total has no bound. Nor are refusals bounded, even for one address: every
request still gets a small answer (a `503`, `429` or `403`), as do BC roads' `503`, redirects and
TLS handshakes. Someone flooding the server can also use up the limit and so close the sites.

**To stop all web traffic by hand in an attack**, from your own computer or Cloud Shell. Every site,
and your own access to them, is down until you start the VM again:

```bash
gcloud compute instances stop boards --zone=us-central1-a
gcloud compute instances start boards --zone=us-central1-a
```

The VM's external IP address can change when it is started again. With the DuckDNS cron job from
step 4 in place (`crontab -l` on the VM shows `deploy/duckdns.sh`), the name follows the new address
within about 5 minutes of the start; without it, set the new address on duckdns.org by hand. The
count for the month is kept.

## Day-to-day

**Upgrade to the latest `main`** (`deploy/ops` does this within minutes of a merge):

```bash
cd ~/agile-development-operations
git pull
docker compose build --pull
docker compose up -d
```

**Backups.** Snapshots live on the VM's disk, so also copy data off it. `deploy/backup.sh`
archives the database, snapshots and sign-in accounts to `~/boards-backups`, keeping the latest 14.
The folder and archives are readable only by you (they hold password hashes, API token hashes and
the GitHub webhook secret); each run also tightens archives written before this was in place.
`deploy/ops` runs it nightly and copies the archive to Cloud Storage. Without `deploy/ops`, run it
from cron:

```bash
( crontab -l; echo "0 3 * * * cd $PWD && deploy/backup.sh >> $HOME/boards-backup.log 2>&1" ) | crontab -
```

Then download archives now and then (`gcloud compute scp boards:~/boards-backups/* .`), or use
**Project settings → Snapshots & backups → Export backup** in the app. To restore an archive:

```bash
docker compose stop app
docker compose run --rm --no-deps -T app sh -c 'rm -rf /data/* && tar xzf - -C /data' < ~/boards-backups/boards-YYYYMMDD-HHMMSS.tar.gz
docker compose start app
```

**Logs:** `docker compose logs -f app` (or `caddy`).

**Locked out of every admin account:** add `AUTH_DISABLED: "1"` under `app → environment` in
`docker-compose.yml`, run `docker compose up -d`, fix the accounts, then remove it and run
`docker compose up -d` again.

## Hosting more apps

The Caddyfile also serves the [Pokémon Binder Ledger](https://github.com/jnunner77/pokemon-card-organizer)
at `binder.<your DOMAIN>` (for example `binder.yourteam.duckdns.org`; DuckDNS answers for any
name under yours, so there is nothing to set up there). Every site gets the same protections
from the `(protect)` snippet at the top of the Caddyfile. The binder is a separate app with
its own repository, password and data; Boards is unaffected whether or not it runs. To run it,
follow that repository's `deploy/README.md`: clone it next to this checkout, set its password in
its `.env`, and start it with `deploy/with-boards.yml` so it joins this server's Docker network.
Until then `binder.<your DOMAIN>` answers 502.

It also serves [BC roads](https://github.com/jnunner77/bc-roads), road status and cameras for
Highway 1 from Horseshoe Bay to Hope, the Coquihalla (Highway 5), the Okanagan Connector (Highway
97C) and Highway 97 into Kelowna, at `roads.<your DOMAIN>`. It is public and read-only, with no
sign-in, stored data or settings, so there is nothing to configure or back up. To run it, clone it
next to this checkout and, in its folder, run:

```bash
docker compose -f docker-compose.yml -f deploy/with-boards.yml up -d --build
```

Until then `roads.<your DOMAIN>` answers 502. [`deploy/ops`](ops/README.md) finds it at
`~/bc-roads`, updates it within minutes of a merge to its `main` and checks it every night. The
repository is private, so the server needs a read-only deploy key for it
([how to check and set it up](ops/README.md#private-repositories)). To upgrade by hand, `git pull`
in its folder and run the same command again.

To host another app the same way, start it on this Docker network and add a site block:

```
myapp.{$DOMAIN} {
	import protect
	reverse_proxy myapp:8080
}
```

then, in this checkout, `docker compose restart caddy`. Do the same after pulling a change to the
Caddyfile: a reload isn't enough, because the container keeps the old file until it restarts. The
[automatic update job](ops/README.md#watching-main) does this restart itself; only a change you
pull by hand needs it.

## Security

The app is built to sit on the open internet. Protections, from the outside in:

| Layer | What it does |
| --- | --- |
| Google Cloud firewall | Only ports 80 and 443 are open to the world (and SSH, until you lock it down below). |
| Caddy | HTTPS only (HTTP redirects), HSTS; drops slow or oversized requests (10 s to send headers, 60 s for a body, 60 MB max, 16 KB of headers); closes the connection on well-known attack-scanner paths (`/.env`, `/wp-admin`, `*.php`, …); allows only the HTTP methods the app uses. |
| App: rate limits | Per client IP for everything; per signed-in person for API use and for changes; a strict limit for anonymous callers while sign-in is on; 5 sign-in attempts per minute per IP; backups, snapshots and imports limited to about one a minute. Administrators signed in through the browser are exempt from all of these except sign-in attempts (API tokens, even an administrator's, are always limited). Limited requests get `429` with `Retry-After`. |
| App: monthly traffic limit | Past the limit only administrators signed in through the browser are let in, and API tokens are refused ([Monthly traffic limit](#monthly-traffic-limit)). It is not a maximum bill. |
| App: temporary blocks | An IP is blocked for an hour after repeatedly hitting limits, 20 failed sign-ins in 10 minutes, or probing many non-existent API paths; a signed-in administrator's missing endpoints and limit hits never count towards a block (failed sign-ins still do), but a block turns away everyone at the blocked address, administrators included. Blocks are logged (`docker compose logs app | grep security`). |
| App: sign-in | Per-username lockout after 5 wrong passwords; slow salted password hashing, with at most 4 checks running at once so floods can't exhaust the CPU; sessions end after the inactivity timeout and after 24 hours regardless; at most 20 sessions per person. |
| App: requests | 2 MB body limit (50 MB only for an administrator importing a backup, checked before the upload is read); changes from other websites are refused (cross-site request forgery); at most 10 live-update connections per person and 50 per IP (administrators exempt; 500 in all); slow-request timeouts. |
| App: browser | Strict Content Security Policy (scripts, styles and connections only from the app itself), no framing, `nosniff`, no referrer leaks, API responses never cached; all rich text is sanitized. |
| Containers | Read-only file systems (only the data volume and a small `/tmp` are writable), all Linux capabilities dropped (Caddy keeps only the right to bind ports 80/443), no privilege escalation, memory and process limits, rotated logs. The app runs as an unprivileged user. |

**Shared office addresses.** Limits apply per IP before sign-in, so many people behind one
office address share that IP's allowance. If an office gets limited or blocked, add its public
address to `SECURITY_ALLOWLIST` in `.env` (e.g. `SECURITY_ALLOWLIST=203.0.113.10`, or a range such
as `203.0.113.0/24`) and run `docker compose up -d`. A signed-in administrator isn't limited after signing in, even from a
shared address.

**Lifting a block early:** `docker compose restart app` clears all blocks and limits.

### Harden the VM (recommended)

**Lock SSH down to Google's tunnel.** By default Google's `default-allow-ssh` firewall rule
lets the whole internet try to connect to SSH. Route SSH through Identity-Aware Proxy instead, so
only you, signed in to Google, can reach it. In Cloud Shell:

```bash
gcloud services enable iap.googleapis.com
gcloud compute firewall-rules create boards-allow-ssh-iap \
  --allow=tcp:22 --source-ranges=35.235.240.0/20 --target-tags=boards-web

# Check you can connect through the tunnel BEFORE removing the open rule:
gcloud compute ssh boards --zone=us-central1-a --tunnel-through-iap

# Then close SSH (and RDP, which a Linux VM never needs) to the internet:
gcloud compute firewall-rules delete default-allow-ssh default-allow-rdp
```

From then on, always connect with `--tunnel-through-iap`.

**Automatic security updates** for the operating system (on the VM):

```bash
sudo apt-get install -y unattended-upgrades
echo 'unattended-upgrades unattended-upgrades/enable_auto_updates boolean true' | sudo debconf-set-selections
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
```

**Keep the containers current:** when you upgrade the app, also refresh the base images:

```bash
git pull
docker compose build --pull
docker compose pull caddy
docker compose up -d
```

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Browser can't connect | `docker compose ps`; the firewall rule from step 1; the DuckDNS IP matches the VM's external IP |
| Certificate errors in `docker compose logs caddy` | DNS must point at the VM and ports 80 and 443 must be open *before* Caddy can get a certificate; fix, then `docker compose restart caddy` |
| Build is killed or very slow | Swap from step 3 is on (`swapon --show`) |
| Live updates don't arrive | Something between you and Caddy is buffering; the Caddyfile already disables compression for `/api/events` |
| "Too many requests" or "temporarily blocked" | Wait (limits refill within a minute; blocks last an hour), or `docker compose restart app`; for a shared office address see *Shared office addresses* above |

## Configuration reference

| Setting | Where | Purpose |
| --- | --- | --- |
| `DOMAIN` | `.env` | Public host name Caddy serves and gets a certificate for |
| `SEED` | `.env` | `demo` or `empty`; only used when no database exists yet |
| `TRUST_PROXY` | `docker-compose.yml` | Set to `1` so the app trusts Caddy's `X-Forwarded-*` headers (HTTPS detection for Secure cookies). Only set it when a proxy is in front. |
| `AUTH_DISABLED` | `docker-compose.yml` | Emergency sign-in override (see above) |
| `SECURITY_ALLOWLIST` | `.env` | IPs or IPv4 ranges never rate limited or blocked |
| `TRAFFIC_DIR` | `docker-compose.yml` | Where the app reads the [monthly traffic limit](#monthly-traffic-limit) that `deploy/ops` keeps; unset, there is none |

The container serves `GET /api/health` (no sign-in needed) for health checks, runs as an
unprivileged user and stores everything under `/data`.
