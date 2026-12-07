# The Energy Hour redirect

This OpenTofu configuration owns the CloudFront Function only. The existing CDK stack owns distribution `E27BVM56VP6GE4` and its DNS records. Keep the distribution origin and default cache behavior settings. Attach the published function to the default behavior's viewer-request event only after the Trakks site, track pages, and statistics have been verified. Use the distribution's current ETag when updating the association.

For rollback, remove only the viewer-request association for `the-energy-hour-trakks-redirect` and wait for CloudFront to report Deployed. The old origin stays available. This configuration uses local OpenTofu state. From a different checkout, import the existing function with `tofu import aws_cloudfront_function.legacy_redirect the-energy-hour-trakks-redirect` before planning.

Paths starting with another Trakks artist's slug (`OTHER_ARTISTS` in `redirect.js`, e.g. `/hjalmar/`) go to that artist's own Trakks page; every other path goes under `/the-energy-hour`. Add a slug there when a new artist should be reachable this way.

CloudFront exposes query parameters as an object. The redirect keeps their encoded values, including repeated values and empty values. CloudFront may group repeats and reorder distinct parameter names.
