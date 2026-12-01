// The pilot serves generated artist and track directories.
const slug = "[a-z0-9]+(?:-[a-z0-9]+)*";
const trackDirectory = new RegExp(`^/(${slug})/tracks/(${slug})/$`);

export async function missingTrackResponse(request, response, loadSitemap) {
  if (response.status !== 403 || (request.method !== "GET" && request.method !== "HEAD")) return;
  const match = trackDirectory.exec(new URL(request.url).pathname);
  if (!match) return;
  const [, artist, track] = match;
  try {
    const sitemap = await loadSitemap(artist);
    if (!sitemap.ok) return;
    const xml = await sitemap.text();
    // Require the generated sitemap and its artist homepage before using it as evidence.
    const homepage = `https://trakks.org/${artist}/`;
    if (!xml.includes("<urlset ") || !xml.trimEnd().endsWith("</urlset>") ||
        !xml.includes(`<loc>${homepage}</loc>`)) return;
    if (xml.includes(`<loc>${homepage}tracks/${track}/</loc>`)) return;
    const headers = new Headers(response.headers);
    headers.delete("x-amz-error-code");
    headers.delete("x-amz-error-message");
    headers.set("Cache-Control", "no-store");
    return new Response(request.method === "HEAD" ? null : response.body, { status: 404, headers });
  } catch {
    // If the source of truth is unavailable, preserve the origin response.
    return;
  }
}
