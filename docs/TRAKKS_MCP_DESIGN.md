# Trakks admin over MCP: design note

Status: proposal, not implemented. Nothing here has been built, deployed or migrated.

## Why

Entering a track in Trakks admin today means a person in a browser: sign in with passphrase and emailed code, pick the WAV and the cover in a file dialog, type the metadata, press Publicera. When an AI client does this through a browser it gets stuck on the file dialog. The built-in browser cannot pick local files (the admin CSP rightly blocks workarounds), and Claude in Chrome caps uploads at 10 MB, so a mastered WAV never fits. The goal is for a prompt like "publish `~/Music/FUNKMA/Night Drive.wav` for FUNKMA with this cover and these credits" to end in a draft track (and, after an explicit confirmation, a published one) without anyone touching the admin UI.

The admin already has a clean JSON API behind the UI. The plan is to put an MCP server in front of that API, and to add the one thing it lacks: a way for a machine to authenticate.

## What exists today

All routes live in `admin/src/handler.js` (`route`, `routeTracks`). Track routes take the artist from an `x-artist-id` header and check that the signed-in user can open it (`accessibleArtists`: workspace member, or superadmin). Auth is the cookie `the_energy_hour_admin` (HMAC-signed, 8 hours, `SameSite=Strict`), issued by `/api/login/start` (passphrase) + `/api/login/verify` (6-digit code by email).

The upload flow the admin UI runs (`uploadAndValidate` in `admin/public/admin.html`):

1. `POST /api/tracks` creates an empty draft (the body is ignored, by design).
2. `POST /api/tracks/:id/upload-url` `{kind, contentType, limiter?}` creates a `track_upload` row and returns a presigned S3 PUT to the private upload bucket (`getSignedUrl`, 15 minutes, `ContentType` signed).
3. `PUT <url>` with the file bytes and the same `Content-Type`.
4. `POST /api/tracks/:id/uploaded` `{uploadId}` marks the upload as uploaded.
5. `POST /api/tracks/:id/uploads/:uploadId/validate` reads the object, checks size (`MAX_UPLOAD_BYTES`: audio 200 MB, cover 20 MB), sniffs the real format, measures duration or dimensions, and points the track at it.
6. `PATCH /api/tracks/:id` sets metadata (`validateTrackUpdate` in `admin/src/service.js`).
7. `POST /api/tracks/:id/submit` publishes: sets `submitted_at` and merges the track into the artist's `playlist.json`. media-job then processes audio and cover, sets `published_at`, and the next site build makes the page.

## API mapping

| MCP tool | Admin API calls | Notes |
|---|---|---|
| `list_artists` | `GET /api/workspaces/:ws/artists` | `:ws` comes from the token (see auth). Returns id, name, slug, track counts, `publication`. |
| `list_tracks` | `GET /api/tracks` + `x-artist-id` | Returns every track with status, release (ISRC, barcode), links, `audio_processing`, `playlist_position`. |
| `find_track` | `GET /api/tracks` + `x-artist-id`, filtered in the MCP server | Phase 1 filters client-side on ISRC (normalised like `validateTrackUpdate`) or title (NFC, case-insensitive). A server-side `?isrc=` filter is a later nicety, not a blocker. |
| `create_track` | `POST /api/tracks` → `PATCH /api/tracks/:id` (title, release) → upload sequence for `audio` → `PATCH` (rest of metadata) | Title and ISRC are written **before** the upload, not after as in the UI, so an interrupted run leaves a draft that `find_track` finds on retry instead of an anonymous one. |
| upload sequence (internal) | `POST …/upload-url` → `PUT` presigned URL → `POST …/uploaded` → `POST …/uploads/:uploadId/validate` | Used by `create_track`, `set_cover`, and `replace_audio`. The PUT goes straight from the MCP server to Object Storage; no CORS involved outside a browser. |
| `set_cover` | upload sequence with `kind: "cover"` | media-job derives the thumbnail and variants. |
| `update_track` | `PATCH /api/tracks/:id` | On a published track every PATCH re-publishes immediately (`publishTrackEntry`), so it is a live change: see safety. |
| `publish_track` | `POST /api/tracks/:id/submit` | Two-step confirmation in the MCP server. Idempotent on the server already. |
| `track_status` | `GET /api/tracks` (one row), `GET /api/workspaces/:ws/jobs`, `HEAD` of the public track page | See tool schema. |
| (no tool) | `DELETE /api/tracks/:id`, artist create/publish, invites | Deliberately not exposed in phase 1. |

## Machine auth: personal access tokens

### Proposal

A personal access token (PAT) belongs to one user and one workspace, optionally narrowed to one artist, and carries scopes:

- `tracks:read`: list artists, tracks, jobs.
- `tracks:write`: create drafts, upload, edit drafts.
- `tracks:publish`: `submit`, and edits of already published tracks (they go live at once).

A token never gives more than its owner has: each request checks that the user is still a member of the token's workspace, and a superadmin's token is limited to that one workspace like anyone else's. Tokens are created and revoked by their owner in the admin UI (workspace settings, "Åtkomsttokens"), shown once at creation, and have an expiry (default 90 days, max 1 year). Creating a token requires a normal cookie session; a token can never mint another token.

Format: `trk_` + 32 random bytes in base64url, for example `trk_9fQ…`. The prefix makes it greppable by secret scanners. Only a SHA-256 hash is stored (the token is high-entropy, so no slow hash is needed), plus the last four characters for display.

Requests send `Authorization: Bearer trk_…`. `auth()` checks the header first and falls back to the cookie. The cookie stays `SameSite=Strict` and the bearer header is never sent by a browser on its own, so this adds no CSRF surface.

### Audit

`admin_audit` today records the action and the track or artist, but not who did it. The migration adds `actor_user_id` and `token_id`, and every write fills them in, from a cookie session or a token alike. New actions: `create-token`, `revoke-token`, `token-denied` (wrong, expired or revoked token, counted toward a throttle like `login-denied`). `last_used_at` on the token is updated at most once a minute rather than auditing every read. The jobs view and the token list can then say "created by Claude (token *…a1b2*)".

### Migration sketch (`022_access_tokens.sql`)

```sql
CREATE TABLE IF NOT EXISTS energy_hour.admin_token (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES energy_hour.admin_user(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES energy_hour.workspace(id) ON DELETE CASCADE,
  artist_id uuid REFERENCES energy_hour.artist(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
  scopes text[] NOT NULL CHECK (scopes <@ ARRAY['tracks:read','tracks:write','tracks:publish']::text[]),
  token_hash text NOT NULL UNIQUE,
  last_four text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_token_user_idx ON energy_hour.admin_token (user_id);

ALTER TABLE energy_hour.admin_audit ADD COLUMN IF NOT EXISTS actor_user_id uuid;
ALTER TABLE energy_hour.admin_audit ADD COLUMN IF NOT EXISTS token_id uuid;

GRANT SELECT, INSERT, UPDATE (last_used_at, revoked_at) ON energy_hour.admin_token TO :"app_role";
```

Handler changes, in order:

1. `auth()` returns `{ id, email, role, token: null | { id, workspaceId, artistId, scopes } }`.
2. `accessibleArtists()` adds `AND a.workspace_id = token.workspaceId` (and the artist) when a token is present; superadmin's "all artists" does not apply to tokens.
3. A small `requireScope(user, scope)` guard in `routeTracks` and the workspace routes; everything not mapped above (artists, members, invites, publish artist, delete) refuses tokens with 403.
4. Audit inserts take `actor_user_id`, `token_id`.
5. `GET /api/session` also returns the token's workspace, artist and scopes, so the MCP server can introspect itself.
6. UI: list, create (name, artist or all, scopes, expiry), revoke. Tests in `admin/test` for hash lookup, expiry, revocation, scope refusal, workspace narrowing, and that a revoked membership kills the token.

A passphrase change today signs out every cookie session. Whether it also revokes tokens is an open question below.

## MCP server

### Phase 1: local stdio server

A small Node package in the repo, `mcp/trakks-admin/` (official MCP TypeScript SDK, stdio transport), that the AI client starts on Anders' Mac. It reads files from disk and uploads them to the presigned URLs itself, so the 10 MB browser cap and the file-dialog problem disappear. It talks only to the public admin API, so it needs no new infrastructure and costs nothing in the cloud.

Configuration:

```json
{
  "mcpServers": {
    "trakks": {
      "command": "node",
      "args": ["/Users/anders/github/ungap/the-energy-hour/mcp/trakks-admin/index.js"],
      "env": {
        "TRAKKS_ADMIN_ORIGIN": "https://admin.trakks.org",
        "TRAKKS_TOKEN_KEYCHAIN": "trakks-admin-token",
        "TRAKKS_FILE_ROOTS": "/Users/anders/Music:/Users/anders/Downloads"
      }
    }
  }
}
```

The token is read from the macOS Keychain (`security find-generic-password -s trakks-admin-token -w`) at start, not written into the client config, and it never appears in tool output or logs. `TRAKKS_FILE_ROOTS` limits which folders the server will read from, so a prompt cannot make it upload `~/.ssh/id_ed25519` as a "cover".

### Later option: remote MCP on admin.trakks.org

A remote server (streamable HTTP at `https://admin.trakks.org/mcp`) with OAuth 2.1: the admin becomes the authorization server, the client registers dynamically, and the user signs in with passphrase + emailed code and then sees a consent page that picks the workspace, artist and scopes. The issued access token is the same `admin_token` row as a PAT, just short-lived with a refresh token. This works from claude.ai and phones with no local install.

The trade-off: a remote server cannot read local files. The client would have to pass the audio some other way, and none is good for a 100 MB WAV:

- Inline base64 in a tool call: far beyond what MCP clients accept in one message.
- A link the server fetches (Dropbox, Drive, an https URL): works, but means server-side fetching of user-supplied URLs (SSRF guards, size caps, timeouts) and the file still has to be uploaded somewhere first.
- The tool returns a raw presigned S3 URL and a person uploads with curl: not something to ask of an artist.

The workable answer is a signed upload page, below. With it, remote MCP covers the whole flow; without it, remote MCP only suits metadata work (fix a story, add Spotify links, check status, publish a draft). Remote MCP also runs in the admin function or next to it, which is a cloud change and may cost money; it needs Anders' go-ahead before anything is built.

### Signed upload page (for remote MCP)

The prompt hands the user a short-lived link to a page that does nothing but take the files. The user uploads them in a browser on any device, and the prompt then carries on asking for the metadata in the chat. The bytes go from the user's browser straight to Object Storage and never pass through the chat or the MCP server.

Flow:

1. The prompt calls `request_upload(artist, title, kinds?)` (scope `tracks:write`). The server resolves the artist, runs the same duplicate check as `create_track`, and either creates a draft with the title set or reuses the matching unsubmitted draft. It returns `{ track_id, upload_url: "https://admin.trakks.org/u/<token>", expires_at }`.
2. The model shows the link. The user opens it on the Mac or the phone and sees the artist, the title, a drop zone for audio and an optional one for the cover, and the limiter switch.
3. The page runs the admin's existing sequence (`uploadAndValidate` in `admin/public/admin.html`): `upload-url` → `PUT` to S3 → `uploaded` → `validate`. It asks for each presigned URL only when the file has been picked, so the 15-minute S3 expiry never runs out while the page is open. The private upload bucket's CORS already allows the admin origins, and the admin CSP's `connect-src` already covers the S3 endpoint, since the page is served from the same origin.
4. When validation passes, the page says "Klart – gå tillbaka till chatten" and shows the duration and cover dimensions.
5. The prompt goes on with the metadata in the chat (story, credits, ISRC, links) through `update_track`, and later `publish_track`. The page asks for no metadata: that is what the chat is good at.

How the prompt learns that the upload is done. An MCP server cannot reliably wake the model in the middle of a conversation, so there are three levels:

- **Baseline, works in every client:** the user writes "klar" and the model calls `track_status`.
- **Better:** a tool `wait_for_upload(track_id, timeout_seconds ≤ 60)` that long-polls and answers as soon as the upload validates (or fails, with the reason). The model calls it again if it times out.
- **Later:** MCP's URL-mode elicitation is meant for exactly this (the server asks the client to open a page out of band and is told when the user is done). Client support is still uneven, so it is an enhancement on top of the two above, not a dependency.

Who may upload through the link. The link itself is the capability: no sign-in, which matters on a phone where passphrase plus emailed code is a lot of friction. To make that safe:

- One track, kinds `audio` and/or `cover` only, never metadata, never publishing.
- Expires 30 minutes after creation, and is spent once an audio upload has validated (a cover-only link is spent by its cover). A failed validation leaves it usable until it expires, so the user can try another file.
- Only on unsubmitted drafts. Replacing media on a published track stays in the signed-in admin.
- The same size and format limits as everywhere else (200 MB audio, 20 MB cover, sniffed server-side).
- The token is 32 random bytes; only its hash is stored. It is bound to the user and the MCP token that asked for it, and it dies if either is revoked.

The link sits in the chat transcript, so the worst case of a leak is someone swapping the file on one draft within half an hour. The draft cannot go live without `publish_track`'s preview and confirmation, which shows the duration, so a swapped file is visible before publishing. The alternative is to require a normal admin session on the page; that is safer, but it puts the whole sign-in on the phone. Proposal: the capability link, with the limits above.

What it takes, all inside the existing admin function (no new cloud resources; the remote MCP server itself is the cloud change):

- Table `energy_hour.upload_link (id, token_hash UNIQUE, track_id, user_id, admin_token_id, kinds text[], created_at, expires_at, used_at)`.
- `GET /u/:token`: the page, a small static HTML file next to `admin.html` that reuses its upload code.
- `POST /api/upload-links/:token/upload-url`, `…/uploaded`, `…/uploads/:uploadId/validate`: the same handlers as the track routes, authorised by the link (hash lookup, not expired, not spent, track still an unsubmitted draft, kind allowed) instead of the cookie.
- Audit actions `create-upload-link`, `upload-link-used`, with `actor_user_id` and `token_id`.
- The page works for local MCP as well, and in plain browser sessions: it also removes the file-dialog problem that started this.

Risks: a 200 MB WAV over a mobile connection takes minutes, so the page needs progress and a retry that asks for a fresh presigned URL; and large files hit the validation limit described under Safety.

## Tools

All tools return JSON with the admin's own field names. Error messages from the admin (Swedish) are passed through unchanged, with the HTTP status. Annotations follow MCP's hints so clients can decide what to ask the user about.

### `list_artists`

Read-only. No input. Returns the artists in the token's workspace (narrowed to its artist, if set).

```json
{ "type": "object", "properties": {}, "additionalProperties": false }
```

Output: `[{ id, name, slug, track_count, published_count, publication, trakks_url }]`.

### `list_tracks`

Read-only.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string", "description": "Artist id, slug or exact name." },
    "status": { "type": "string", "enum": ["draft", "published", "any"], "default": "any" }
  },
  "required": ["artist"],
  "additionalProperties": false
}
```

Output: `[{ id, title, slug, status, submitted_at, published_at, isrc, release_date, duration_seconds, has_cover }]`. `draft` here means "not submitted" (`submitted_at IS NULL`), whatever the pipeline status.

The `artist` argument is resolved by the server against `list_artists`; an ambiguous name is an error listing the candidates, never a guess. The same resolution applies to every tool below.

### `find_track`

Read-only. The idempotency check: run before `create_track`, and `create_track` runs it again itself.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "isrc": { "type": "string", "description": "Matched after removing spaces and dashes, upper-cased." },
    "title": { "type": "string", "description": "Matched after NFC normalisation, case-insensitive, trimmed." }
  },
  "required": ["artist"],
  "anyOf": [{ "required": ["isrc"] }, { "required": ["title"] }],
  "additionalProperties": false
}
```

Output: `{ matches: [track…] }`. ISRC wins when both are given; a title match on a track with a different ISRC is reported but flagged.

### `create_track`

Writes. Creates a **draft**, never publishes.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "audio_path": { "type": "string", "description": "Absolute path under TRAKKS_FILE_ROOTS: .wav, .aif/.aiff, .mp3, .m4a. Max 200 MB." },
    "cover_path": { "type": "string", "description": "Optional. .jpg/.jpeg, .png, .webp. Max 20 MB, at least 64×64 px." },
    "limiter": { "type": "boolean", "default": true, "description": "Let media-job use its 2 dB limiter on this audio." },
    "metadata": {
      "type": "object",
      "properties": {
        "title": { "type": "string", "maxLength": 200 },
        "teaser": { "type": "string" },
        "story": { "type": "string" },
        "lyrics": { "type": "string" },
        "credits": { "type": "string" },
        "featured": { "type": "boolean" },
        "links": {
          "type": "object",
          "properties": {
            "spotify": { "type": "string" }, "appleMusic": { "type": "string" }, "youtube": { "type": "string" },
            "soundcloud": { "type": "string" }, "tidal": { "type": "string" }, "musicbrainz": { "type": "string" }
          },
          "additionalProperties": false
        },
        "release": {
          "type": "object",
          "properties": {
            "type": { "type": "string", "enum": ["Single", "EP", "Album"] },
            "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
            "label": { "type": "string", "maxLength": 200 },
            "isrc": { "type": "string" },
            "barcode": { "type": "string" }
          },
          "additionalProperties": false
        }
      },
      "required": ["title"],
      "additionalProperties": false
    },
    "allow_duplicate_title": { "type": "boolean", "default": false }
  },
  "required": ["artist", "audio_path", "metadata"],
  "additionalProperties": false
}
```

Steps:

1. Resolve the artist; check scopes `tracks:write`.
2. Local checks before any network call: path under a file root, extension allowed, size within limits, magic bytes match the extension (RIFF/WAVE, FORM/AIFF, ID3 or MPEG frame, `ftyp`; JPEG/PNG/WebP), and the same `validateTrackUpdate` rules on the metadata (ported or imported from `admin/src/service.js`) so a bad ISRC fails before a draft exists.
3. `find_track` by ISRC (if given) and title. A match by ISRC stops with the existing track's id and status. A title match stops unless `allow_duplicate_title`. If the match is an unsubmitted draft from an earlier interrupted run with no validated audio, the tool resumes it instead of creating a new one.
4. `POST /api/tracks`, then `PATCH` with title and release.
5. Upload sequence for the audio, then for the cover if given.
6. `PATCH` with the rest of the metadata.

Output: `{ track_id, status: "draft", audio: { byteSize, sha256, durationSeconds }, cover: { width, height } | null, admin_url, next: "publish_track" }`.

Progress is reported through MCP progress notifications during the PUT. If a step fails, the output says which step and leaves the draft as it is (named, so it can be found and resumed).

### `set_cover`

Writes. Same upload sequence with `kind: "cover"`. On a published track the new cover replaces the live one after media-job has processed it, so this needs `tracks:publish` there.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "track_id": { "type": "string", "format": "uuid" },
    "cover_path": { "type": "string" }
  },
  "required": ["artist", "track_id", "cover_path"],
  "additionalProperties": false
}
```

(`replace_audio` with the same shape and `audio_path` is a natural sibling; it is left out of phase 1 unless wanted.)

### `update_track`

Writes. PATCH semantics: only the fields given change. Same `metadata` object as `create_track` with `title` not required. On a published track the change is live at once, so the tool requires `tracks:publish` and the same confirmation as `publish_track` (below), with a preview of the fields that change.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "track_id": { "type": "string", "format": "uuid" },
    "metadata": { "type": "object", "description": "The create_track metadata object, with title optional." },
    "confirm": { "type": "string", "description": "Only for published tracks: the confirm value from the preview." }
  },
  "required": ["artist", "track_id", "metadata"],
  "additionalProperties": false
}
```

A title change on a published track keeps its slug, as in the admin.

### `publish_track`

Writes, live. Annotated `destructiveHint: true` and never auto-approved.

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "track_id": { "type": "string", "format": "uuid" },
    "confirm": { "type": "string", "description": "Omit for a preview. Pass the preview's confirm value to publish." }
  },
  "required": ["artist", "track_id"],
  "additionalProperties": false
}
```

Without `confirm` it publishes nothing and returns a preview: artist, title, duration, cover yes/no, ISRC, release date, the public URL it will get, and a `confirm` value (an HMAC of track id + `updated_at`, held in the server's memory for 10 minutes). With a matching `confirm` it calls `submit`. If the track was edited after the preview, `updated_at` changed and the value no longer matches, so a stale preview cannot publish something else. The client is told to show the preview to the user and ask; the confirmation is the user's, not the model's.

Output after publishing: `{ ok, url, status, next: "track_status" }`.

### `track_status`

Read-only. Answers "is it processed?" and "is the page up?".

```json
{
  "type": "object",
  "properties": {
    "artist": { "type": "string" },
    "track_id": { "type": "string", "format": "uuid" }
  },
  "required": ["artist", "track_id"],
  "additionalProperties": false
}
```

Output:

```json
{
  "status": "draft | uploaded | processing | ready | published | failed",
  "submitted_at": "…", "published_at": "…",
  "failure_reason": null,
  "audio": { "validated": true, "processed": true, "processing": { "…": "audio_processing report" } },
  "cover": { "validated": true, "processed": true },
  "in_playlist": true,
  "artist_publication": "saved | publishing | published | unknown",
  "page": { "url": "https://trakks.org/funkma/tracks/night-drive/", "live": false },
  "pending_jobs": ["audio"]
}
```

`page.live` is a `HEAD` on the public track page. An artist in state `saved` (build off) gets its tracks into `playlist.json` but no pages; the tool says so instead of reporting the page as missing.

## Safety

- **Drafts by default.** `create_track`, `set_cover` and `update_track` on a draft never publish. Publishing is only `publish_track`, with the preview-then-confirm step, and needs the `tracks:publish` scope. A token without that scope cannot publish even if the user says yes.
- **Live edits are publishing too.** `update_track` and `set_cover` on a published track go live immediately; they need `tracks:publish` and the same confirmation.
- **No duplicates.** `create_track` runs `find_track` itself and refuses on an ISRC match or (unless overridden) a title match, and resumes its own half-finished draft instead of making a second one. The MCP server cannot stop two parallel runs racing; a server-side guard (unique ISRC per artist, or an `Idempotency-Key` on `POST /api/tracks`) is an open question.
- **Size limits.** Audio 200 MB, cover 20 MB, checked locally before any request. The server enforces the same limits but only at validate, after the bytes are in the bucket; signing `ContentLength` into the presigned URL (or a presigned POST with `content-length-range`) would make S3 refuse oversized uploads up front.
- **Validation memory (applies today, MCP or not).** The files are stored in S3, but `validateUpload` (`admin/src/handler.js`) downloads the whole object into the admin function's memory to check it: `GetObjectCommand`, then `streamToBuffer`, which reads it into a `Uint8Array` and copies it with `Buffer.from`, so the file is briefly in memory twice, then `sha256Hex` and music-metadata's `parseBuffer` on that buffer. The admin function has 512 MB of memory and a 30 s timeout (`deploy/infra/admin.tf`). A WAV near the 200 MB limit means about 400 MB of buffers plus Node and the parser, close to the memory cap, and 200 MB to fetch, hash and parse within 30 s. Not tested; typical 40–80 MB masters pass, as FUNKMA's did. MCP, and the upload page from phones, make large files more likely. A fix needs no more memory or cost: hash while streaming the object, and check the format from the first 1–2 MB with a Range GET (enough to identify the container and read the duration from a WAV or AIFF header), or use music-metadata's `parseStream`. Covers (≤ 20 MB) are not a problem. This is a separate small admin change and should land before MCP uploads are used for full-length masters.
- **Files.** Only from `TRAKKS_FILE_ROOTS`, only allowed extensions, magic bytes must match. Symlinks are resolved before the root check.
- **No destructive tools.** No delete, no artist publish, no invites, no workspace changes. The server refuses these for tokens even if a future client asks.
- **Secrets.** The token lives in the Keychain, never in tool output, logs, prompts or the repo. Presigned URLs are not returned to the model either.
- **Rate.** Tokens get a simple per-token request throttle, and failed token lookups count toward a throttle like failed sign-ins.

## Rollout

1. PAT migration, auth, scopes, audit columns, token UI, tests. Needs a reviewed PR and a deploy with Anders' go-ahead; no new cloud resources.
2. `mcp/trakks-admin/` stdio server with the eight tools, tested against `serve-local.js` (local admin with compose database and local S3), then against production with a token narrowed to one artist and only `tracks:read` + `tracks:write`.
3. First real run: FUNKMA's next track as a draft, checked in the admin, published from the admin by Anders. Then `tracks:publish` for the MCP token if that went well.
4. Streaming validation (see Safety), before full-length masters go through MCP or the upload page.
5. Remote MCP with OAuth and the signed upload page, only if there is a real need for it from claude.ai or a phone.

## Open questions for Anders

1. **Scopes per token or one level?** Is `tracks:read` / `tracks:write` / `tracks:publish` the right split, or is "can publish" vs "drafts only" enough?
2. **Who may create tokens?** Every workspace member (owner and editor), or only owners?
3. **Passphrase change:** should it revoke a user's tokens, as it signs out cookie sessions? (Proposal: yes, with a warning in the UI.)
4. **Expiry:** 90 days default, 1 year max: OK? Or no expiry for personal use?
5. **Duplicate rule on the server:** add a unique constraint on ISRC per artist (or per workspace), or keep duplicate detection in the MCP server only?
6. **Title matches:** should the same title for the same artist block `create_track` (overridable), or only warn? Remixes and live versions often share a title.
7. **Publishing from MCP at all:** is "AI creates the draft, Anders presses Publicera in the admin" the end state, or should `publish_track` be enabled once trust is there?
8. **Signed content length:** worth changing `upload-url` to refuse oversized uploads at S3, which also helps the browser admin?
9. **`replace_audio`:** needed in phase 1 (new master for an existing track), or later?
10. **Remote MCP:** with the signed upload page it covers the whole flow from claude.ai or the phone. Worth a cloud change later?
11. **Upload page access:** capability link without sign-in (30 minutes, one draft, spent on use), or require a normal admin session on the page?
12. **Where the server lives:** in this repo under `mcp/trakks-admin/`, or its own repo so artists outside ungap could install it?
