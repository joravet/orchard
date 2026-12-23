import { test } from "node:test";
import assert from "node:assert/strict";
import { apiError, apiFailure, isNotFound } from "../src/ui/lib/paging.ts";

// Shapes as MusicKit 2646.9.0 resolves them (recorded from the real library).
const failed = (status: number, code: string, title: string) => ({
  url: "https://amp-api.music.apple.com/v1/me/library/playlists",
  status,
  statusText: "",
  errors: [{ status: String(status), code, title }],
  data: { errors: [{ status: String(status), code, title }] },
});

test("apiFailure: HTTP errors that MusicKit no longer throws", () => {
  assert.deepEqual(apiFailure(failed(403, "40300", "Forbidden")), { status: 403, code: "40300", title: "Forbidden" });
  assert.deepEqual(apiFailure(failed(404, "40400", "Resource Not Found")), { status: 404, code: "40400", title: "Resource Not Found" });
  assert.equal(apiFailure(failed(429, "42900", "Too Many Requests"))?.status, 429);
});

test("apiFailure: an error list with no data and no status still fails", () => {
  assert.equal(apiFailure({ data: { errors: [{ status: "500", code: "50000" }] } })?.status, 500);
});

test("apiFailure: real answers pass, including empty ones", () => {
  assert.equal(apiFailure({ status: 200, data: { data: [{ id: "p.1", type: "library-playlists" }] } }), null);
  assert.equal(apiFailure({ data: { data: [] } }), null);
  assert.equal(apiFailure({ data: { results: {} } }), null); // search answers have no data list
  assert.equal(apiFailure(undefined), null);
});

test("apiError: thrown failures work with isNotFound", () => {
  const e = apiError("/v1/me/library/playlists/p.1/tracks?limit=100", { status: 404, code: "40400", title: "Resource Not Found" });
  assert.equal(isNotFound(e), true);
  assert.equal(e.status, 404);
  assert.match(e.message, /404 Resource Not Found: \/v1\/me\/library\/playlists\/p\.1\/tracks$/);
  assert.equal(isNotFound(apiError("/x", { status: 403 })), false);
});
