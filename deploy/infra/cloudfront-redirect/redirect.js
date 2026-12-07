// Other Trakks artists reachable as the-energy-hour.com/<slug>/, sent to their
// own Trakks page instead of a path under The Energy Hour. Add new artist slugs
// here; every other path keeps going to The Energy Hour's Trakks page.
const OTHER_ARTISTS = ["funkma", "hjalmar"];

function destinationPath(uri) {
  const first = uri.split("/")[1];
  if (OTHER_ARTISTS.indexOf(first) !== -1) {
    const rest = uri.slice(first.length + 1);
    return "/" + first + (rest || "/");
  }
  return "/the-energy-hour" + uri;
}

function handler(event) {
  const request = event.request;
  const host = request.headers.host.value;
  if (host !== "the-energy-hour.com" && host !== "www.the-energy-hour.com") return request;

  const pairs = [];
  const query = request.querystring;
  const names = Object.keys(query);
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const parameter = query[name];
    const entries = parameter.multiValue || [parameter];
    for (let j = 0; j < entries.length; j++) {
      pairs.push(name + "=" + entries[j].value);
    }
  }

  return {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: {
      location: {
        value: "https://trakks.org" + destinationPath(request.uri) + (pairs.length ? "?" + pairs.join("&") : "")
      },
      "cache-control": { value: "no-cache" }
    }
  };
}
