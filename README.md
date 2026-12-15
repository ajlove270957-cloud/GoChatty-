# GoChatty 18+ website starter

A mobile-first GoChatty community chat starter based on the supplied visual references: black background, red/pink neon, glowing room cards, member tiers, login/register, room directory, live room messaging, profile editing, membership comparison and marketplace mock-up.

## What works in this starter
- Account registration and login with bcrypt password hashing and server-side sessions.
- Date-of-birth check that rejects users under 18 at registration.
- PostgreSQL storage for accounts, rooms, messages, reports and blocks.
- Live public room chat with Socket.IO.
- Basic profile bio editing.
- Starter moderation endpoints for reporting a message and blocking a member.
- Render Blueprint configuration (`render.yaml`) set to Render Free plans for an initial test deployment.

## Important before a public launch
This is a development MVP, not a finished production adult platform. The 18+ check is self-declared and is **not** robust age assurance. A public adult service needs a compliant age-assurance provider and a legal review for the UK and every other market served. Add working report/block controls in the UI, moderator/admin tools, message and image moderation, abuse escalation, account deletion, privacy/retention controls, terms, cookie notice, support contacts and tested backups. The starter does not include image uploads, private messages, video chat, paid memberships, token purchases, or a real marketplace checkout. The prices shown are placeholders and no payment is collected. Do not launch paid plans until a payment provider and subscription lifecycle are implemented.

## Run locally
1. Install Node.js 20 or newer and PostgreSQL.
2. Create a PostgreSQL database.
3. Copy `.env.example` to `.env` and set `DATABASE_URL` and a long random `SESSION_SECRET`.
4. Run the SQL in `schema.sql` against the database.
5. Run `npm install`, then `npm start`.
6. Open `http://localhost:3000`.

## Publish with GitHub and Render
1. Create a new **private** GitHub repository named `gochatty` (or your preferred name).
2. Upload the contents of this folder to the repository root. Do not upload the `.env` file.
3. In Render, choose **New + → Blueprint**, connect GitHub, and select the repository. Render reads `render.yaml` and provisions the web service and PostgreSQL database.
4. Wait for the first deploy. Open the service URL and test registration, login and chat in two separate browser sessions.
5. In Render, confirm `SESSION_SECRET` is generated and `DATABASE_URL` is connected. Keep the database private and never commit credentials.

The Blueprint uses Render Free resources to avoid choosing paid hosting without your approval. Important: Free web services spin down after 15 minutes idle and can take about a minute to wake. Free Render Postgres databases expire after 30 days and are not suitable for permanent user data. Before inviting real users, move to paid hosting and a paid database, and confirm the costs in your Render dashboard.

## Database schema updates
The initial schema is in `schema.sql`. Run it once against the Render PostgreSQL database using Render's database connection tools before testing if the deployment does not run it automatically. For repeatable production changes, add a migration tool before launch.


## Private Owner Console

1. Deploy this updated project to your existing hosting service.
2. In the hosting service's environment variables, set `OWNER_EMAIL` to the exact email address used by your GoChatty account. Do not put this value in public source code.
3. Keep `SESSION_SECRET` set to a long random secret and keep `DATABASE_URL` private.
4. Log in to GoChatty with the owner account, then visit `/owner-console`.

The console shows site totals, member accounts, reports, and room tiers. It can suspend/unsuspend members, update report status, and change room tiers. Suspended accounts are blocked from logging in and connecting to chat. Existing databases are updated automatically by the schema migration on startup.

This console is owner-only, not a room-admin system. It does not implement payments, token balances, or paid membership verification.
