import { readFileSync } from "node:fs";
import http from "node:http";

const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}).listen(4174, "127.0.0.1", () => console.log("http://127.0.0.1:4174"));
