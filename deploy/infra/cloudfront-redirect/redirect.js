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
        value: "https://trakks.org/the-energy-hour" + request.uri + (pairs.length ? "?" + pairs.join("&") : "")
      },
      "cache-control": { value: "no-cache" }
    }
  };
}
