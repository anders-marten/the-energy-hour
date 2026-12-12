# Bunny CDN for trakks.org

OpenTofu root for the Bunny pull zones behind trakks.org. It is separate from
`deploy/infra`, with its own state (`trakks/bunny.tfstate` in
`ungap-live-tofu-state`), so the Scaleway stack never needs the Bunny key and
this root never touches Scaleway or the AWS CDK stack.

Pull zone 7108041 (trakks.org), its hostnames and its edge rules were
imported on 2026-12-10 without changes and live in `pullzone-trakks.tf`.
Change routing here, not in the dashboard: a dashboard edit shows up as drift
in the next `tofu plan`. `docs/trakks-routing/production-baseline.md`
explains why each rule exists.

## Credentials

Set these in your shell only; never commit them.

- `BUNNYNET_API_KEY`: Bunny account API key.
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`: Scaleway keys with access to
  the state bucket, for example
  `export AWS_ACCESS_KEY_ID="$(scw config get access-key)" AWS_SECRET_ACCESS_KEY="$(scw config get secret-key)"`.

## Importing pull zone 7108041 (trakks.org)

The goal is a configuration that matches production exactly, so the first
apply changes nothing in Bunny.

1. `tofu init`
2. `node scripts/write-imports.mjs` reads the zone (GET only) and writes
   `imports-trakks.tf` with one import block for the zone, each hostname and
   each edge rule. It also reports anything attached that it does not import,
   such as an edge script.
3. `tofu plan -generate-config-out=generated.tf` writes the matching resource
   blocks. Nothing is changed in Bunny.
4. Tidy `generated.tf` into `pullzone-trakks.tf` (drop read-only and default
   values, name the rules) and run `tofu plan` until it reports only imports
   and no changes.
5. `tofu apply` records the imports in state. Bunny is not changed.
6. Delete `imports-trakks.tf` and confirm `tofu plan` says *No changes*.

From then on, routing changes on trakks.org are made here, reviewed as a diff
and applied after a plan.

## Caching on trakks.org

Zone 7108041 keeps every file for a week (`cache_expiration_time = 604800`).
The deploy purges each URL it publishes and verifies it through Bunny
afterwards, so a publication is live at once at the edge.

Browsers are a separate matter. `cache_expiration_time_browser = -1` does not
pass the origin's `Cache-Control` on: Bunny sends its own week
(`public, max-age=604800`), and a purge cannot reach a browser. The edge rule
`trakks_pages_browser_cache` therefore sets a 60 s browser cache on pages (the
homepage, artist pages and track pages); hashed assets, fonts and icons keep
the week. Check it with:

```bash
curl -sI https://trakks.org/funkma/ | grep -i cache-control   # max-age=60
```

Anything put in the bucket another way than the deploy needs a purge:

```bash
printf 'AccessKey: %s\n' "$BUNNYNET_API_KEY" | curl -fsS --header @- --request POST --get \
  --data-urlencode 'url=https://trakks.org/<path>' https://api.bunny.net/purge
```
