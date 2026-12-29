# Deploy with Docker on a Linux server

One server runs three containers: **Caddy** (HTTPS, ports 80 and 443) → **api** (Node.js) → **db** (PostgreSQL 18).
Only Caddy can be reached from the internet. The commands are for Ubuntu or Debian; 2 GB RAM or more is best.

## 1. DNS
At your domain provider add an **A record**: name `api`, value = the IP address of the server.
Check it from your computer: `nslookup api.<your-domain>` must show that IP address.

## 2. Prepare the server (once)
```bash
ssh root@SERVER_IP
apt update && apt upgrade -y
apt install -y git curl ufw
curl -fsSL https://get.docker.com | sh
docker compose version            # must print a version

ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443 && ufw enable
```
If the provider has its own firewall in its control panel, open 22, 80 and 443 there too.

With less than 2 GB RAM, add swap or the build can run out of memory:
```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## 3. Get the code
A private repository needs a read-only key:
```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ""
cat ~/.ssh/id_ed25519.pub         # GitHub > repository > Settings > Deploy keys > Add
git clone git@github.com:laryealeslie3-stack/vega-backend.git /opt/vega
cd /opt/vega
```

## 4. Settings
```bash
cp .env.production.example .env && chmod 600 .env
openssl rand -hex 32              # for POSTGRES_PASSWORD
openssl rand -hex 48              # for JWT_ACCESS_SECRET
nano .env
```
Fill in `SITE_ADDRESS` (the domain without `https://`), `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, and the Resend and Stripe keys.
Do not copy the `DATABASE_URL` of your computer: `docker-compose.yml` sets it.

No domain yet? `SITE_ADDRESS=:80` serves plain HTTP on the IP address. Only for a first test, never with real users.

`POSTGRES_PASSWORD` only counts at the first start. Changing it in `.env` later does not change it in the database.

## 5. Move existing data (skip when you start empty)
Do this **before** the first deploy. Suspend the old server first, so no booking is lost.
```bash
umask 077 && mkdir -p backups
read -rsp "Old database URL: " OLD_URL; echo
docker run --rm postgres:18-bookworm pg_dump "$OLD_URL" -Fc --schema=vega > backups/old.dump
docker compose up -d --wait db
docker compose exec -T db pg_restore -U vega -d vega --no-owner --no-acl --exit-on-error < backups/old.dump
```

## 6. Start
```bash
bash scripts/deploy.sh
```
It builds the images, backs up the database, applies new migrations and starts everything.

Create the first admin (skip when you moved your data):
```bash
read -rsp "Admin password: " PW; echo
docker compose run --rm tools npx tsx scripts/create-admin.ts admin@your-domain.com "$PW" "Vega Admin"
```

## 7. Check
```bash
curl https://api.<your-domain>/health       # {"status":"ok"}
```
Open `https://api.<your-domain>/docs` and log in as the admin. Then `reboot` the server once: the API must come back by itself.

## 8. Stripe
Stripe dashboard > Developers > Webhooks > add `https://api.<your-domain>/api/v1/payments/webhook` with the events
`payment_intent.succeeded`, `payment_intent.canceled`, `charge.refunded` and `refund.failed`.
Put its signing secret in `.env` as `STRIPE_WEBHOOK_SECRET`, then run `docker compose up -d`.
Test keys and live keys each need their own webhook and secret.

## 9. Backups
```bash
crontab -e
# add this line: every night at 03:00
0 3 * * * cd /opt/vega && bash scripts/backup.sh >> backups/backup.log 2>&1
```
Backups are kept for 14 days in `/opt/vega/backups`. Copy them to another place too: they are lost if the server is.

Restore one (**replaces the current data**):
```bash
docker compose stop api
docker compose exec -T db pg_restore -U vega -d vega --clean --if-exists --no-owner < backups/vega-DATE.dump
docker compose start api
```

## Daily use
| Task | Command (in `/opt/vega`) |
|---|---|
| Put new code live | `git pull && bash scripts/deploy.sh` |
| Apply a change in `.env` | `docker compose up -d` |
| Status | `docker compose ps` |
| Logs | `docker compose logs -f api` (or `caddy`, `db`) |
| Database console | `docker compose exec db psql -U vega -d vega` |

**Never run `docker compose down -v`: `-v` deletes the database.**

## Problems
| Symptom | Cause |
|---|---|
| No HTTPS certificate | DNS does not point here yet, or port 80 or 443 is closed. See `docker compose logs caddy` |
| `password authentication failed` | `POSTGRES_PASSWORD` was changed after the first start. Put the old one back |
| `api` is unhealthy | `docker compose logs api` names the missing setting |
| Build ends with `Killed` | Not enough memory: add swap (step 2) |

## Before real users
Set `DOCS_ENABLED=false`, `CORS_ORIGINS` to your website, and the live Stripe keys. Run one API container only:
the payment check and push notifications run on timers inside it.
