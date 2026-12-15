# Pull zone 7108041 behind trakks.org, imported from the dashboard on
# 2026-12-10 without changes. Routing on trakks.org is changed here from now on.
# docs/trakks-routing/production-baseline.md explains why each rule exists.

resource "bunnynet_pullzone_edgerule" "trakks_shared_trakks_published_origin" {
  actions = [{
    parameter1 = "https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/published%%{Request.Path}"
    parameter2 = null
    parameter3 = null
    type       = "OriginUrl"
  }]
  description = "Shared Trakks published origin"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 1
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/[a-z0-9%-]+/.*$"]
    type       = "Url"
    }, {
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/api/.*$", "pattern:^https://trakks%.org/admin/.*$", "pattern:^https://trakks%.org/test/.*$", "pattern:^https://trakks%.org/published/.*$", "pattern:^https://trakks%.org/routing%-sandbox%-[^/]+/.*$"]
    type       = "Url"
  }]
}

resource "bunnynet_pullzone_hostname" "trakks_trakks_hjalmar_pilot_bunny" {
  force_ssl   = false
  name        = "trakks-hjalmar-pilot.b-cdn.net"
  pullzone    = 7108041
  tls_enabled = true
}

resource "bunnynet_pullzone_hostname" "trakks_trakks_org" {
  force_ssl   = true
  name        = "trakks.org"
  pullzone    = 7108041
  tls_enabled = true
}

# www.trakks.org only redirects to trakks.org (edge rule below). Its DNS record
# is in deploy/trakks-pilot and must exist before Bunny can issue the
# certificate.
resource "bunnynet_pullzone_hostname" "trakks_www" {
  force_ssl   = true
  name        = "www.trakks.org"
  pullzone    = 7108041
  tls_enabled = true
}

# cache_expiration_time: Bunny keeps every file for a week, whatever the
# origin's Cache-Control says. Everything this zone serves is static and published by the deploy
# (publish-artist.sh, publish-trakks-directory), which purges each changed
# URL and then checks the new bytes through Bunny, so a publication still
# shows at once. Error responses are not cached. A file put in the bucket
# by hand shows only after a purge.
#
# cache_expiration_time_browser = -1 does not pass the origin's
# Cache-Control on: Bunny sends browsers its own week instead
# ("public, max-age=604800", seen on 2026-12-12 while the bucket said
# max-age=60). A purge cannot reach a browser, so the Trakks home-screen app
# kept showing a page without newly published tracks. Pages therefore get a
# 60 s browser cache from the edge rule below; hashed assets, fonts and icons
# keep the week, which is safe because their URLs change with their content
# or they rarely change.
resource "bunnynet_pullzone" "trakks" {
  add_canonical_header                  = false
  allow_referers                        = []
  block_ips                             = []
  block_no_referer                      = true
  block_post_requests                   = false
  block_referers                        = []
  block_root_path                       = false
  cache_chunked                         = false
  cache_enabled                         = false
  cache_errors                          = false
  cache_expiration_time                 = 604800
  cache_expiration_time_browser         = -1
  cache_stale                           = []
  cache_vary                            = ["hostname"]
  cache_vary_cookie                     = []
  cache_vary_headers                    = []
  cache_vary_querystring                = []
  cors_enabled                          = true
  cors_extensions                       = ["css", "eot", "gif", "jpeg", "jpg", "js", "mp3", "mp4", "mpeg", "png", "svg", "ttf", "webm", "webp", "woff", "woff2"]
  disable_letsencrypt                   = false
  errorpage_custom_content              = ""
  errorpage_custom_enabled              = false
  errorpage_statuspage_code             = ""
  errorpage_statuspage_enabled          = false
  errorpage_whitelabel                  = false
  limit_after                           = 0
  limit_bandwidth                       = 0
  limit_burst                           = 0
  limit_connections                     = 0
  limit_download_speed                  = 0
  limit_requests                        = 0
  log_anonymized                        = true
  log_anonymized_style                  = "OneDigit"
  log_enabled                           = true
  log_forward_enabled                   = false
  log_forward_format                    = "JSON"
  log_forward_port                      = 0
  log_forward_protocol                  = "UDP"
  log_forward_server                    = ""
  log_forward_token                     = ""
  log_storage_enabled                   = false
  log_storage_zone                      = 0
  name                                  = "trakks-hjalmar-pilot"
  optimizer_burrow                      = false
  optimizer_classes_force               = false
  optimizer_dynamic_image_api           = true
  optimizer_enabled                     = false
  optimizer_html_prerender              = false
  optimizer_html_to_markdown            = false
  optimizer_minify_css                  = true
  optimizer_minify_js                   = true
  optimizer_smartimage                  = true
  optimizer_smartimage_desktop_maxwidth = 1600
  optimizer_smartimage_desktop_quality  = 85
  optimizer_smartimage_mobile_maxwidth  = 800
  optimizer_smartimage_mobile_quality   = 70
  optimizer_watermark                   = false
  optimizer_watermark_borderoffset      = 3
  optimizer_watermark_minsize           = 300
  optimizer_watermark_position          = "BottomLeft"
  optimizer_webp                        = true
  originshield_concurrency_limit        = false
  originshield_concurrency_requests     = 200
  originshield_enabled                  = false
  originshield_queue_requests           = 5000
  originshield_queue_wait               = 30
  originshield_zone                     = "FR"
  request_coalescing_enabled            = false
  request_coalescing_timeout            = 30
  s3_auth_enabled                       = false
  s3_auth_key                           = ""
  s3_auth_region                        = ""
  s3_auth_secret                        = ""
  safehop_connection_timeout            = 10
  safehop_enabled                       = false
  safehop_response_timeout              = 60
  safehop_retry_count                   = 0
  safehop_retry_delay                   = 0
  safehop_retry_reasons                 = ["connectionTimeout", "responseTimeout"]
  sort_querystring                      = true
  strip_cookies                         = true
  tls_level                             = "Legacy"
  tls_support                           = ["TLSv1.0", "TLSv1.1"]
  token_auth_enabled                    = false
  token_auth_ip_validation              = false
  use_background_update                 = false
  websockets_enabled                    = true
  websockets_max_connections            = 500
  origin {
    follow_redirects            = false
    forward_host_header         = false
    host_header                 = ""
    middleware_script           = 0
    script_execute_before_cache = false
    type                        = "OriginUrl"
    url                         = "https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud"
    verify_ssl                  = false
  }
  routing {
    blocked_countries    = []
    filters              = ["eu"]
    redirected_countries = []
    tier                 = "Standard"
    zones                = ["EU"]
  }
}

resource "bunnynet_pullzone_edgerule" "trakks_the_energy_hour_to_its_own_domain" {
  actions = [{
    parameter1 = "https://the-energy-hour.com/%%{Path.1-}"
    parameter2 = "301"
    parameter3 = null
    type       = "Redirect"
  }]
  description = "The Energy Hour to its own domain"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 5
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://trakks.org/the-energy-hour/*"]
    type       = "Url"
    }, {
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://trakks.org/the-energy-hour/content-version.txt"]
    type       = "Url"
    }, {
    # Pages below the root are handled by the rule below, which keeps the slash.
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/the%-energy%-hour/.+/$"]
    type       = "Url"
  }]
}

# %{Path.1-} drops the trailing slash, so pages below the root get their own
# rules. Without a query string the slash is added back, which saves a second
# 301 on the-energy-hour.com. %{Path.1-} also carries the query string, so a
# page with one keeps the old target and the-energy-hour.com adds the slash.
# "*=*" means "has a query parameter"; a Lua pattern did not match here.
# Bunny numbers rules in the order they are saved; the priorities match that.
resource "bunnynet_pullzone_edgerule" "trakks_the_energy_hour_pages" {
  actions = [{
    parameter1 = "https://the-energy-hour.com/%%{Path.1-}/"
    parameter2 = "301"
    parameter3 = null
    type       = "Redirect"
  }]
  description = "The Energy Hour pages to its own domain"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 6
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/the%-energy%-hour/.+/$"]
    type       = "Url"
    }, {
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["*=*"]
    type       = "UrlQueryString"
  }]
}

resource "bunnynet_pullzone_edgerule" "trakks_the_energy_hour_pages_with_query" {
  actions = [{
    parameter1 = "https://the-energy-hour.com/%%{Path.1-}"
    parameter2 = "301"
    parameter3 = null
    type       = "Redirect"
  }]
  description = "The Energy Hour pages with a query string to its own domain"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 7
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/the%-energy%-hour/.+/$"]
    type       = "Url"
    }, {
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["*=*"]
    type       = "UrlQueryString"
  }]
}

resource "bunnynet_pullzone_edgerule" "trakks_shared_trakks_canonical_slash" {
  actions = [{
    parameter1 = "https://%%{Url.Hostname}%%{Url.Directory}%%{Url.Filename}/?%%{Request.QueryString}"
    parameter2 = "302"
    parameter3 = null
    type       = "Redirect"
  }]
  description = "Shared Trakks canonical slash"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 4
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/[a-z0-9%-]+$", "pattern:^https://trakks%.org/[a-z0-9%-]+/tracks/[a-z0-9%-]+$"]
    type       = "Url"
    }, {
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/api$", "pattern:^https://trakks%.org/admin$", "pattern:^https://trakks%.org/test$", "pattern:^https://trakks%.org/published$", "pattern:^https://trakks%.org/routing%-sandbox%-[^/]+$"]
    type       = "Url"
    }, {
    match_type = "MatchNone"
    parameter1 = null
    parameter2 = null
    patterns   = ["pattern:^https://trakks%.org/api/.*$", "pattern:^https://trakks%.org/admin/.*$", "pattern:^https://trakks%.org/test/.*$", "pattern:^https://trakks%.org/published/.*$", "pattern:^https://trakks%.org/routing%-sandbox%-[^/]+/.*$"]
    type       = "Url"
  }]
}

resource "bunnynet_pullzone_edgerule" "trakks_trakks_public_hjalmar_build" {
  actions = [{
    parameter1 = "https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/published%%{Request.Path}"
    parameter2 = null
    parameter3 = null
    type       = "OriginUrl"
  }]
  description = "Trakks public Hjalmar build"
  enabled     = true
  match_type  = "MatchAny"
  priority    = 2
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://trakks.org/hjalmar/*"]
    type       = "Url"
  }]
}

resource "bunnynet_pullzone_edgerule" "trakks_funkma_production_published_funkma_prefix" {
  actions = [{
    parameter1 = "https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/published%%{Request.Path}"
    parameter2 = null
    parameter3 = null
    type       = "OriginUrl"
  }]
  description = "FUNKMA production published funkma prefix"
  enabled     = true
  match_type  = "MatchAny"
  priority    = 3
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://trakks.org/funkma/*"]
    type       = "Url"
  }]
}

# Pages (the homepage, each artist's page and track pages, all of them
# directories or .html files) may be kept by browsers for 60 s only, the
# same as the Cache-Control the deploy writes on them. See the comment on
# the pull zone for why the zone's own browser setting cannot do this.
# Wildcards, not Lua patterns: they are simpler and match these URLs. In
# Bunny's wildcards "?" is any one character, not a literal "?": the forms
# "/?*" and "/*/?*" that were here at first matched every file on the zone
# (icons, fonts, hashed assets), so they were removed.
resource "bunnynet_pullzone_edgerule" "trakks_pages_browser_cache" {
  actions = [{
    parameter1 = "60"
    parameter2 = null
    parameter3 = null
    type       = "OverrideBrowserCacheTime"
  }]
  description = "Pages: 60 s browser cache"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 8
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://trakks.org/", "https://trakks.org/*/", "https://trakks.org/*.html"]
    type       = "Url"
  }]
}

# One address per page: www goes to the same path on trakks.org.
resource "bunnynet_pullzone_edgerule" "trakks_www_to_apex" {
  actions = [{
    parameter1 = "https://trakks.org%%{Request.Path}"
    parameter2 = "301"
    parameter3 = null
    type       = "Redirect"
  }]
  description = "www to trakks.org"
  enabled     = true
  match_type  = "MatchAll"
  priority    = 9
  pullzone    = 7108041
  triggers = [{
    match_type = "MatchAny"
    parameter1 = null
    parameter2 = null
    patterns   = ["https://www.trakks.org/*"]
    type       = "Url"
  }]
}
