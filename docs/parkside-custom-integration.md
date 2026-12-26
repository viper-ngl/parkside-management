# Parkside custom integration

## Scope and deployment boundaries

This branch is based on the verified `cloudflare-test` branch. It is an integration branch only. Do not deploy it to the production Worker or merge it into `main` until the integration has been tested and the owner explicitly approves the production cutover.

Target public URL: `https://management.parksidestore.cc`.

Keep the existing Parkside Node.js backend, MongoDB data, API at `https://api.parksidestore.cc`, and existing Parkside Utilities bot. Do not replace the backend, create a duplicate portal, or migrate Parkside operational records into a second backend. Orbit's own workspace/authentication data remains in the database currently configured by this Orbit deployment; Parkside-specific records continue to use the existing Parkside API/MongoDB unless a feature is deliberately implemented as an Orbit-native capability.

## Existing systems

- Portal source: `viper-ngl/cookiedev` (Cloudflare Pages / Functions, legacy Parkside portal).
- Management application: `viper-ngl/parkside-management` (Orbit fork, Next.js + OpenNext on Cloudflare Workers).
- Existing bot/backend: `viper-ngl/parkside-backend` (Node.js, discord.js, Express, MongoDB).
- Parkside API origin: `https://api.parksidestore.cc`.
- Roblox group: `993201720`.
- Discord guild: `1489137841878597642`.

The existing bot remains the source of truth for current Parkside Discord utility commands, Roblox group audit/sync, sessions, giveaways, countdowns, moderation, partnerships, and server tools. The management bot must be a separate Discord application/process with its own token and command registration; it must not replace or re-register the existing bot's commands.

## Legacy Parkside feature inventory

Port these capabilities from `cookiedev`, preserving their business rules and access checks. Prefer adapting the existing Parkside API rather than copying Cloudflare Pages Functions unchanged.

| Area | Legacy implementation | Integration requirement |
| --- | --- | --- |
| Staff directory and org structure | `functions/api/staff.js`, `staff-structure.js`, `departments.js`, `line-managers.js`, `directors.js` | Use Parkside staff/group data; retain department, director, line-manager and profile views. |
| Staff activity and logbooks | `activity.js`, `staff-logbook.js`, `shift-sessions.js` | Preserve activity history, staff records and shift tracking. |
| Applications and careers | `applications.js`, `application-drafts.js`, `jobs.js`, `careers/*` | Preserve public applications, drafts, review workflow, status changes, and Discord/DM/email notifications. |
| Quotas | `quotas.js` | Preserve Parkside quota definitions, submissions, reviews and completion tracking. |
| Notices and announcements | `notices.js`, `notifications.js` | Preserve staff notices and announcement history. |
| Documents and policies | `documents.js`, `policies.js` | Preserve Parkside documents, policy acknowledgements and permissions. |
| Internal staff wall | `wall.js` | Keep this as an internal staff communication wall with posts/comments/replies and permission checks. It is not the Roblox group wall and must not overwrite Orbit's native group-wall feature. |
| Partnerships | `partners.js`, `public/partners.js` | Preserve Parkside partnership records and public partner directory. |
| Roblox and staff sync | `roblox.js`, `roblox-profile.js`, `roblox-proxy.js`, `sync.js` | Reuse the existing backend's Roblox/Bloxlink integration and avoid direct duplicate edge polling. |
| Game/server administration | `games.js`, `group-games.js`, `servers.js`, `game-admin.js` | Preserve live server tracking and authorized game administration. |
| Status | `status.js`, `status/index.html` | Preserve service health, incidents, updates and Discord incident notifications. |
| Mail | `mail/[[path]].js`, `_mail.js`, `mailbox/*`, `management/mailsystem/*` | Keep the existing Parkside mail system and delivery provider; connect it to the management UI without exposing provider credentials. |
| Owner Discord client | `owner/discord/[[path]].js`, `admin/*` | Preserve the owner-only Discord client/admin workflow with strict server-side authorization. |
| Settings and integrations | `_lib.js`, legacy settings pages | Re-home Parkside-specific configuration into the management UI; secrets must remain server-side and never be returned in GET responses. |

Legacy login/session code in `cookiedev` must not be copied wholesale. The new management app's verified authentication/session system is authoritative. Build a deliberate identity bridge for Discord ID and Roblox user ID and validate every incoming identity server-side.

## Bot architecture

1. Keep the existing Parkside Utilities bot running unchanged while the new bot is developed.
2. Add a separate Parkside Management Discord application and a separate Node.js service. Cloudflare Workers are not a persistent Discord Gateway host.
3. Host the new service alongside the existing Parkside backend on the current Node hosting account as a separate service/process. It gets its own `MANAGEMENT_BOT_TOKEN`, `MANAGEMENT_BOT_CLIENT_ID`, and narrowly scoped shared API secret.
4. The new bot talks to authenticated management integration endpoints; it does not read the management database directly and does not reuse the main bot token.
5. The main bot and management bot exchange only explicit, authenticated events/API calls. Avoid registering duplicate slash command names in the existing bot's application.
6. Initial management-bot commands should be read-only (health/status, staff lookup, application queue summary, quota summary). Mutating commands (rank changes, application decisions, notices, quota reviews, game actions) require explicit permission mapping and audit logging before enablement.

## Discord and email settings

The management settings UI already exposes birthday notifications, Discord audit logging, milestone notifications, SMTP delivery, Integrated Ranking, and Roblox Open Cloud. Wire each feature to the correct provider/API:
- Birthday and milestone events should originate from the Parkside staff/group data and send through the selected Discord integration.
- Audit logging must use a rotated webhook secret; never commit webhook URLs or bot tokens.
- SMTP values are server-side secrets. A test-email action must report provider errors without returning credentials.
- Integrated Ranking uses its dedicated Open Cloud key and rank ceiling; it must not reuse the general Roblox Open Cloud key.
- General Open Cloud integration retains the required group read/write scopes and must not expose the saved key again.

## Domain cutover

The public origin is `https://management.parksidestore.cc`. Before production cutover:
- Set the production app's canonical URL / `NEXTAUTH_URL` to that origin.
- Register the matching Discord OAuth redirect URI: `https://management.parksidestore.cc/api/auth/discord/callback`.
- Attach the custom domain to the production Worker only after the production build is approved.
- Keep the test Worker URL and `cloudflare-test` branch isolated for validation.
- Verify login, logout, session cookies, OAuth callback, API routes, mail, and Discord callbacks on the custom domain before declaring cutover complete.

## Delivery sequence

1. Audit the old portal routes and map each feature to an existing Parkside API endpoint or a new authenticated endpoint.
2. Add the Parkside integration layer and identity/permission mapping to the management app.
3. Port the legacy feature screens in priority order while retaining Orbit's existing workspace, member, role, activity, quota, document, policy, and mail capabilities.
4. Add the separate management bot service and authenticated read-only commands, then add audited write actions.
5. Test every route against the existing MongoDB-backed Parkside API and verify no duplicate records or parallel schedulers are created.
6. Validate the custom domain and OAuth on test, then request production cutover approval.

## Secrets handling

Never commit `BOT_SECRET`, Discord bot tokens, Discord webhook URLs, OAuth secrets, SMTP passwords, Roblox Open Cloud keys, or ranking keys. The Discord webhook included in the settings text shared during setup must be rotated before it is used again.
