import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { readFile } from "node:fs/promises";

test("admin migration creates isolated track tables and app grants", async () => {
  const ownerUrl = process.env.ADMIN_TEST_OWNER_URL;
  const appUrl = process.env.ADMIN_TEST_APP_URL;
  if (!ownerUrl || !appUrl) return;

  const owner = new pg.Pool({ connectionString: ownerUrl, ssl: false });
  const app = new pg.Pool({ connectionString: appUrl, ssl: false });
  try {
    await owner.query("INSERT INTO energy_hour.track(id,title,slug,status) VALUES($1,$2,$3,'draft')",
      ["migration-test", "Migration Test", "migration-test"]);
    await app.query("INSERT INTO energy_hour.track(id,title,slug,status) VALUES($1,$2,$3,'draft')",
      ["app-test", "App Test", "app-test"]);
    const result = await app.query("SELECT id,status FROM energy_hour.track ORDER BY id");
    assert.ok(result.rows.some((row) => row.id === "migration-test"));
    assert.ok(result.rows.some((row) => row.id === "app-test"));

    await owner.query("DELETE FROM energy_hour.track WHERE id='migration-test'");
    await owner.query("DELETE FROM energy_hour.track WHERE id='app-test'");
  } finally {
    await owner.end();
    await app.end();
  }
});
