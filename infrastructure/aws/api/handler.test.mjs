// Handler-level checks against an in-memory table and bucket. No AWS calls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";

process.env.TABLE_NAME = "test-table";
process.env.ORIGINALS_BUCKET = "test-originals";
process.env.WEB_BUCKET = "test-web";
process.env.PUBLIC_ORIGIN = "https://example.test";

const items = new Map();
const key = ({ pk, sk }) => `${pk}|${sk}`;
const objects = new Map();
const writes = [];

function applySet(item, expression, names = {}, values = {}) {
  const assignments = expression.replace(/^SET\s+/, "").split(/,\s*/);
  for (const assignment of assignments) {
    const [rawName, rawValue] = assignment.split(/\s*=\s*/);
    const name = names[rawName] ?? rawName;
    item[name] = values[rawValue];
  }
}

DynamoDBDocumentClient.prototype.send = async function send(command) {
  const input = command.input;
  switch (command.constructor.name) {
    case "GetCommand":
      return { Item: structuredClone(items.get(key(input.Key))) };
    case "PutCommand":
      items.set(key(input.Item), structuredClone(input.Item));
      return {};
    case "UpdateCommand": {
      const existing = items.get(key(input.Key));
      if (input.ConditionExpression === "attribute_exists(pk)" && !existing) {
        const error = new Error("condition"); error.name = "ConditionalCheckFailedException"; throw error;
      }
      const item = existing ?? { ...input.Key };
      applySet(item, input.UpdateExpression, input.ExpressionAttributeNames, input.ExpressionAttributeValues);
      items.set(key(input.Key), item);
      writes.push({ key: key(input.Key), expression: input.UpdateExpression });
      return {};
    }
    case "DeleteCommand":
      items.delete(key(input.Key));
      return {};
    case "QueryCommand": {
      const pk = input.ExpressionAttributeValues[":pk"];
      const prefix = input.ExpressionAttributeValues[":photo"];
      return { Items: [...items.values()].filter((item) => item.pk === pk && item.sk.startsWith(prefix)).map((item) => structuredClone(item)) };
    }
    case "ScanCommand": {
      const entity = input.ExpressionAttributeValues[":entity"];
      return { Items: [...items.values()].filter((item) => item.entity === entity).map((item) => structuredClone(item)) };
    }
    default:
      throw new Error(`Unexpected DynamoDB command ${command.constructor.name}`);
  }
};
S3Client.prototype.send = async function send(command) {
  if (command.constructor.name === "PutObjectCommand") {
    objects.set(`${command.input.Bucket}/${command.input.Key}`, command.input.Body);
    return {};
  }
  if (command.constructor.name === "DeleteObjectsCommand") return {};
  throw new Error(`Unexpected S3 command ${command.constructor.name}`);
};

const { handler } = await import("./index.mjs");

const token = "test-session-token";
items.set(`SESSION#${createHash("sha256").update(token).digest("hex")}|SESSION`, {
  pk: `SESSION#${createHash("sha256").update(token).digest("hex")}`, sk: "SESSION", entity: "session",
  userId: "admin-1", username: "tester", expiresAt: new Date(Date.now() + 3600_000).toISOString(),
});
const momentId = "11111111-2222-3333-4444-555555555555";
items.set(`MOMENT#${momentId}|META`, {
  pk: `MOMENT#${momentId}`, sk: "META", entity: "moment", id: momentId, date: "2026-09-26", title: "旅途",
  location: "乌兰察布", caption: null, status: "published", publishedAt: "2026-09-27T00:00:00.000Z",
  createdAt: "2026-09-26T00:00:00.000Z", updatedAt: "2026-09-26T00:00:00.000Z",
});
const photoIds = ["p1", "p2", "p3", "p4"];
photoIds.forEach((id, sortOrder) => {
  // Legacy items: no `layout` attribute at all.
  items.set(`MOMENT#${momentId}|PHOTO#${id}`, {
    pk: `MOMENT#${momentId}`, sk: `PHOTO#${id}`, entity: "photo", id, momentId,
    originalKey: `originals/moments/${momentId}/photos/${id}/source.jpg`,
    webKey: `moments/${momentId}/photos/${id}/display.webp`, thumbnailKey: `moments/${momentId}/photos/${id}/thumbnail.webp`,
    status: id === "p4" ? "processing" : "ready", width: 1536, height: 1024, sortOrder, createdAt: "2026-09-26T00:00:00.000Z",
  });
});

const call = (method, path, payload) => handler({
  requestContext: { http: { method } }, rawPath: path,
  headers: { origin: "https://example.test" }, cookies: [`our_pictures_session=${token}`],
  body: payload === undefined ? undefined : JSON.stringify(payload),
});
const base = `/api/admin/moments/${momentId}`;

// Legacy records read as "auto".
let response = await call("GET", base);
assert.equal(response.statusCode, 200);
assert.deepEqual(JSON.parse(response.body).photos.map(({ layout }) => layout), ["auto", "auto", "auto", "auto"]);

// Saving all-auto in the same order performs no writes (legacy data untouched).
writes.length = 0;
response = await call("PUT", `${base}/photos/arrangement`, { order: photoIds, layouts: Object.fromEntries(photoIds.map((id) => [id, "auto"])) });
assert.equal(response.statusCode, 200);
assert.equal(writes.length, 0);
assert.equal(items.get(`MOMENT#${momentId}|PHOTO#p1`).layout, undefined);

// Order and layout are stored together and published.
response = await call("PUT", `${base}/photos/arrangement`, { order: ["p2", "p1", "p3", "p4"], layouts: { p2: "pair", p1: "auto", p3: "series", p4: "portrait" } });
assert.equal(response.statusCode, 200);
response = await call("GET", base);
const saved = JSON.parse(response.body).photos;
assert.deepEqual(saved.map(({ id, layout }) => `${id}:${layout}`), ["p2:pair", "p1:auto", "p3:series", "p4:portrait"]);
const site = JSON.parse(objects.get("test-web/site-data.json"));
assert.deepEqual(site.moments[0].photos.map(({ id, layout }) => `${id}:${layout}`), ["p2:pair", "p1:auto", "p3:series"], "only ready photos are public");
assert.ok(site.moments[0].photos.every((photo) => !("pk" in photo) && !("sk" in photo)));

// Partial layouts keep the stored value; legacy reorder endpoint keeps layouts.
response = await call("PUT", `${base}/photos/arrangement`, { order: ["p2", "p1", "p3", "p4"], layouts: { p3: "large" } });
assert.equal(response.statusCode, 200);
assert.equal(items.get(`MOMENT#${momentId}|PHOTO#p2`).layout, "pair");
assert.equal(items.get(`MOMENT#${momentId}|PHOTO#p3`).layout, "large");
response = await call("PUT", `${base}/photos/reorder`, { order: ["p1", "p2", "p3", "p4"] });
assert.equal(response.statusCode, 200);
assert.equal(items.get(`MOMENT#${momentId}|PHOTO#p2`).layout, "pair");

// Validation.
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: ["p1", "p2", "p3"] })).statusCode, 409, "stale order");
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: ["p1", "p2", "p3", "p4"], layouts: { p1: "huge" } })).statusCode, 400);
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: ["p1", "p2", "p3", "p4"], layouts: { p9: "auto" } })).statusCode, 409);
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: ["p1", "p1", "p3", "p4"] })).statusCode, 400);
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: "p1" })).statusCode, 400);
assert.equal((await call("PUT", `${base}/photos/arrangement`, { order: ["p1", "p2", "p3", "p4"], layouts: ["auto"] })).statusCode, 400);
assert.equal((await call("PUT", "/api/admin/moments/missing/photos/arrangement", { order: [] })).statusCode, 404);

// Same-origin and session are still required.
assert.equal((await handler({ requestContext: { http: { method: "PUT" } }, rawPath: `${base}/photos/arrangement`, headers: { origin: "https://evil.test" }, cookies: [`our_pictures_session=${token}`], body: "{}" })).statusCode, 403);
assert.equal((await handler({ requestContext: { http: { method: "PUT" } }, rawPath: `${base}/photos/arrangement`, headers: { origin: "https://example.test" }, body: "{}" })).statusCode, 401);

// Deleting a photo keeps the others' layouts; renumbering is unchanged.
response = await call("DELETE", `${base}/photos/p2`);
assert.equal(response.statusCode, 200);
assert.deepEqual(
  [...items.values()].filter(({ entity }) => entity === "photo").sort((a, b) => a.sortOrder - b.sortOrder).map(({ id, layout, sortOrder }) => `${sortOrder}:${id}:${layout ?? "-"}`),
  ["0:p1:auto", "1:p3:large", "2:p4:portrait"],
);

console.log("serverless API handler checks passed");
