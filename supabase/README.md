# Supabase edge functions

A copy of the Zone's Supabase edge functions (project `the-zone`), pulled from the live deployments on 2026-12-01 so the server code is versioned next to the app.

- `functions/<slug>/` holds each function's files exactly as deployed.
- `functions/manifest.json` lists each function's deployed version, `verify_jwt` setting, last update time and the deploy hash (`ezbr_sha256`), so a later pull can tell what changed.

Secrets (API keys, the service role key, the Notion key) are not here: the functions read them from environment variables.

This folder is a snapshot. Deploys still happen from Supabase, so pull again after a deploy to keep it current.

## Redacted values

The repo is public, so a few values the code treats as private are replaced with placeholders in this copy: `REDACTED_FEED_FOLDER`, `REDACTED_US_FEED_FOLDER`, `REDACTED_FAM_CALENDAR_ID`, and `REDACTED_*_EMAIL`. The deployed functions keep the real values. Put them back before deploying from this folder, or better, move them into `zone_config` or function secrets.
