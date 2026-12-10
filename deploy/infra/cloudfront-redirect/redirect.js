// the-energy-hour.com is The Energy Hour's own site: its pages are served
// from the origin as they are. Only these cases are redirected:
// - other Trakks artists reached as the-energy-hour.com/<slug>/ go to their
//   Trakks page (add new artist slugs to OTHER_ARTISTS);
// - www.the-energy-hour.com goes to the apex domain, the canonical host;
// - a track page without its trailing slash goes to /tracks/<slug>/.
const OTHER_ARTISTS = ["funkma", "hjalmar"];

function queryString(query) {
  const pairs = [];
  const names = Object.keys(query);
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const parameter = query[name];
    const entries = parameter.multiValue || [parameter];
    for (let j = 0; j < entries.length; j++) {
      pairs.push(name + "=" + entries[j].value);
    }
  }
  return pairs.length ? "?" + pairs.join("&") : "";
}

function redirect(location) {
  return {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: {
      location: { value: location },
      "cache-control": { value: "no-cache" }
    }
  };
}

function handler(event) {
  const request = event.request;
  const host = request.headers.host.value;
  if (host !== "the-energy-hour.com" && host !== "www.the-energy-hour.com") return request;

  const uri = request.uri;
  const first = uri.split("/")[1];
  if (OTHER_ARTISTS.indexOf(first) !== -1) {
    const rest = uri.slice(first.length + 1);
    return redirect("https://trakks.org/" + first + (rest || "/") + queryString(request.querystring));
  }
  // A track page without its trailing slash would otherwise get the
  // origin's temporary 302; send it to the canonical URL permanently.
  const path = /^\/tracks\/[a-z0-9]+(-[a-z0-9]+)*$/.test(uri) ? uri + "/" : uri;
  if (host === "www.the-energy-hour.com" || path !== uri) {
    return redirect("https://the-energy-hour.com" + path + queryString(request.querystring));
  }
  return request;
}
