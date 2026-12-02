function handler(event) {
  const request = event.request;
  const host = request.headers.host.value;
  if (host !== "the-energy-hour.com" && host !== "www.the-energy-hour.com") return request;

  const pairs = [];
  for (const [name, parameter] of Object.entries(request.querystring)) {
    for (const entry of parameter.multiValue || [parameter]) {
      pairs.push(name + "=" + entry.value);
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
