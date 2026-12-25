import { createHash, randomBytes, randomUUID } from "node:crypto";
import argon2 from "argon2";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const s3 = new S3Client({});
const cookieName = "our_pictures_session";
const sessionSeconds = 30 * 24 * 60 * 60;
const maxUploadBytes = 250 * 1024 * 1024;
const uploadTypes = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/tiff", "tif"],
]);

export async function handler(event) {
  try {
    const method = event.requestContext?.http?.method ?? "GET";
    const path = (event.rawPath ?? "/").replace(/\/$/, "") || "/";
    if (event.source === "our-pictures-migration" && path === "/internal/refresh") {
      await writeSiteData();
      return json(200, { ok: true });
    }
    if (method === "GET" && path === "/api/health") return json(200, { status: "ok" });
    if (method === "POST" && path === "/api/auth/login") return await login(event);
    if (method === "POST" && path === "/api/auth/logout") return await logout(event);
    if (!validOrigin(event)) throw new HttpError(403, "请求来源无效。");

    const admin = await requireAdmin(event);
    if (method === "GET" && path === "/api/admin/moments") {
      return json(200, { admin, moments: await listMomentSummaries() });
    }
    if (method === "POST" && path === "/api/admin/moments") {
      const input = validateMomentInput(body(event));
      const now = new Date().toISOString();
      const id = randomUUID();
      await ddb.send(new PutCommand({ TableName: table(), Item: {
        pk: `MOMENT#${id}`, sk: "META", entity: "moment", id, ...input,
        status: "draft", publishedAt: null, createdAt: now, updatedAt: now,
      }}));
      return json(201, { id });
    }

    let match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})$/);
    if (match) {
      const id = recordId(match[1]);
      if (method === "GET") {
        const moment = await getMoment(id);
        if (!moment) throw new HttpError(404, "找不到这条记录。");
        return json(200, moment);
      }
      if (method === "PUT") {
        const input = validateMomentInput(body(event));
        await updateMoment(id, input);
        await writeSiteData();
        return json(200, { ok: true });
      }
      if (method === "DELETE") {
        await deleteMoment(id);
        return json(200, { ok: true });
      }
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/status$/);
    if (method === "PUT" && match) {
      const id = recordId(match[1]);
      const status = body(event).status;
      if (status !== "draft" && status !== "published") throw new HttpError(400, "发布状态无效。");
      const moment = await getMoment(id);
      if (!moment) throw new HttpError(404, "找不到这条记录。");
      if (status === "published" && !moment.photos.some(({ status: value }) => value === "ready")) {
        throw new HttpError(409, "至少需要一张处理完成的照片才能发布记录。");
      }
      const now = new Date().toISOString();
      await ddb.send(new UpdateCommand({ TableName: table(), Key: momentKey(id),
        ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(pendingRemoval)",
        UpdateExpression: "SET #status = :status, publishedAt = :publishedAt, updatedAt = :now",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": status, ":publishedAt": status === "published" ? now : null, ":now": now },
      }));
      await writeSiteData();
      return json(200, { ok: true });
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/uploads$/);
    if (method === "POST" && match) return await initializeUploads(recordId(match[1]), body(event));

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/uploads\/([A-Za-z0-9-]{1,36})\/(complete|retry)$/);
    if (method === "POST" && match) {
      const momentId = recordId(match[1]);
      const photoId = recordId(match[2]);
      return await (match[3] === "complete" ? completeUpload(momentId, photoId) : retryUpload(momentId, photoId));
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/photos\/reconcile$/);
    if (method === "POST" && match) {
      const outcomes = await reconcile(recordId(match[1]));
      await writeSiteData();
      return json(200, { photos: outcomes });
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/photos\/reorder$/);
    if (method === "PUT" && match) {
      await arrangePhotos(recordId(match[1]), body(event), true);
      await writeSiteData();
      return json(200, { ok: true });
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/photos\/arrangement$/);
    if (method === "PUT" && match) {
      await arrangePhotos(recordId(match[1]), body(event));
      await writeSiteData();
      return json(200, { ok: true });
    }

    match = path.match(/^\/api\/admin\/moments\/([A-Za-z0-9-]{1,36})\/photos\/([A-Za-z0-9-]{1,36})$/);
    if (method === "DELETE" && match) {
      await removePhoto(recordId(match[1]), recordId(match[2]));
      return json(200, { ok: true });
    }
    throw new HttpError(404, "找不到请求的接口。");
  } catch (error) {
    if (error.name === "ConditionalCheckFailedException" ||
        (error.name === "TransactionCanceledException" && error.CancellationReasons?.some(r => r.Code === "ConditionalCheckFailed"))) {
      return json(409, { error: "照片或排版已变化，请刷新后再保存。" });
    }
    if (error instanceof HttpError) return json(error.status, { error: error.message });
    console.error("API request failed", error);
    return json(500, { error: "服务暂时不可用。" });
  }
}

async function login(event) {
  if (!validOrigin(event)) throw new HttpError(403, "请求来源无效。");
  const { username, password } = body(event);
  if (typeof username !== "string" || typeof password !== "string" || username.length > 64 || password.length > 200) {
    throw new HttpError(401, "账号或密码错误。");
  }
  const normalized = username.trim();
  const { Item: admin } = await ddb.send(new GetCommand({ TableName: table(), Key: { pk: `ADMIN#${normalized}`, sk: "PROFILE" } }));
  const valid = admin?.passwordHash ? await argon2.verify(admin.passwordHash, password).catch(() => false) : false;
  if (!valid) {
    if (!admin) await argon2.hash(password || "invalid-password");
    throw new HttpError(401, "账号或密码错误。");
  }
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hash(token);
  const expiresAt = new Date(Date.now() + sessionSeconds * 1000);
  await ddb.send(new PutCommand({ TableName: table(), Item: {
    pk: `SESSION#${tokenHash}`, sk: "SESSION", entity: "session", id: randomUUID(),
    userId: admin.id, username: admin.username, expiresAt: expiresAt.toISOString(), ttl: Math.floor(expiresAt.getTime() / 1000),
  }}));
  return json(200, { admin: { id: admin.id, username: admin.username } }, {
    cookies: [`${cookieName}=${token}; Path=/; Max-Age=${sessionSeconds}; HttpOnly; Secure; SameSite=Lax`],
  });
}

async function logout(event) {
  if (!validOrigin(event)) throw new HttpError(403, "请求来源无效。");
  const token = requestCookies(event)[cookieName];
  if (token) await ddb.send(new DeleteCommand({ TableName: table(), Key: { pk: `SESSION#${hash(token)}`, sk: "SESSION" } }));
  return json(200, { ok: true }, { cookies: [`${cookieName}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`] });
}

async function requireAdmin(event) {
  const token = requestCookies(event)[cookieName];
  if (!token || token.length > 128) throw new HttpError(401, "请先登录。");
  const { Item: session } = await ddb.send(new GetCommand({ TableName: table(), Key: { pk: `SESSION#${hash(token)}`, sk: "SESSION" } }));
  if (!session || Date.parse(session.expiresAt) <= Date.now()) throw new HttpError(401, "请先登录。");
  return { id: session.userId, username: session.username };
}

async function listMomentSummaries() {
  const metas = await scanEntity("moment");
  const rows = await Promise.all(metas.map(async (meta) => ({ ...meta, photoCount: (await photoItems(meta.id)).length })));
  return rows.sort(sortMoments).map(stripInternal);
}

async function getMoment(id) {
  const { Item: meta } = await ddb.send(new GetCommand({ TableName: table(), Key: momentKey(id), ConsistentRead: true }));
  if (!meta) return null;
  return adminMoment(meta, await photoItems(id));
}

async function updateMoment(id, input) {
  const now = new Date().toISOString();
  const result = await ddb.send(new UpdateCommand({ TableName: table(), Key: momentKey(id),
    UpdateExpression: "SET #date = :date, title = :title, #location = :location, caption = :caption, updatedAt = :now",
    ConditionExpression: "attribute_exists(pk)",
    ExpressionAttributeNames: { "#date": "date", "#location": "location" },
    ExpressionAttributeValues: { ":date": input.date, ":title": input.title, ":location": input.location, ":caption": input.caption, ":now": now },
  })).catch((error) => { if (error.name === "ConditionalCheckFailedException") throw new HttpError(404, "找不到这条记录。"); throw error; });
  return result;
}

async function initializeUploads(momentId, payload) {
  if (!await getMoment(momentId)) throw new HttpError(404, "找不到这条记录。");
  const files = parseUploadBatch(payload);
  const current = await photoItems(momentId);
  let sortOrder = Math.max(-1, ...current.map(({ sortOrder: value }) => value)) + 1;
  const uploads = [];
  for (const file of files) {
    const photoId = randomUUID();
    const prefix = `moments/${momentId}/photos/${photoId}`;
    const photo = {
      pk: `MOMENT#${momentId}`, sk: `PHOTO#${photoId}`, entity: "photo", id: photoId, momentId,
      originalKey: `originals/${prefix}/source.${file.extension}`, webKey: `${prefix}/display.webp`, thumbnailKey: `${prefix}/thumbnail.webp`,
      originalFilename: file.filename, originalContentType: file.contentType, originalByteSize: file.byteSize, checksum: file.checksum,
      status: "pending", processingError: null, processedAt: null, width: null, height: null, altText: null,
      sortOrder: sortOrder++, createdAt: new Date().toISOString(),
    };
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: table(), Key: momentKey(momentId),
        ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(pendingRemoval)",
        UpdateExpression: "SET photoEpoch = :epoch", ExpressionAttributeValues: { ":epoch": randomUUID() } } },
      { Put: { TableName: table(), Item: photo, ConditionExpression: "attribute_not_exists(pk)" } },
    ] }));
    try {
      uploads.push({ clientId: file.clientId, photoId, upload: await signedUpload(photo) });
    } catch {
      await setPhotoStatus(photo, "failed", "无法创建 S3 上传地址。");
      uploads.push({ clientId: file.clientId, photoId, error: "无法创建 S3 上传地址。" });
    }
  }
  return json(201, { uploads });
}

async function completeUpload(momentId, photoId) {
  const photo = await photoItem(momentId, photoId);
  if (!photo) throw new HttpError(404, "找不到这张照片。");
  if (photo.status === "processing" || photo.status === "ready") return json(200, { photoId, status: photo.status });
  if (photo.status !== "pending") throw new HttpError(409, "请先重新上传失败的文件。");
  const object = await s3.send(new HeadObjectCommand({ Bucket: originalsBucket(), Key: photo.originalKey, ChecksumMode: "ENABLED" }));
  if (object.ContentLength !== photo.originalByteSize || object.ContentType?.toLowerCase() !== photo.originalContentType || object.ChecksumSHA256 !== photo.checksum) {
    await setPhotoStatus(photo, "failed", "S3 中的文件与所选文件不一致。");
    throw new HttpError(422, "S3 中的文件与所选文件不一致。");
  }
  await setPhotoStatus(photo, "processing", null);
  return json(200, { photoId, status: "processing" });
}

async function retryUpload(momentId, photoId) {
  const photo = await photoItem(momentId, photoId);
  if (!photo) throw new HttpError(404, "找不到这张照片。");
  if (photo.status === "processing" || photo.status === "ready") return json(200, { photoId, status: photo.status });
  await setPhotoStatus(photo, "pending", null);
  return json(200, { photoId, upload: await signedUpload(photo) });
}

async function reconcile(momentId) {
  const candidates = (await photoItems(momentId)).filter(({ status }) => status !== "ready");
  const outcomes = [];
  for (const photo of candidates) {
    const result = await processingResult(photo.id);
    if (!result) { outcomes.push({ photoId: photo.id, status: photo.status }); continue; }
    if (result.photoId !== photo.id || result.momentId !== momentId || result.sourceKey !== photo.originalKey || result.checksumSha256 !== photo.checksum) {
      outcomes.push({ photoId: photo.id, status: photo.status, error: "处理结果与原图不匹配。" }); continue;
    }
    if (result.status === "ready" && result.webKey === photo.webKey && result.thumbnailKey === photo.thumbnailKey) {
      await ddb.send(new UpdateCommand({ TableName: table(), Key: photoKey(momentId, photo.id),
        ConditionExpression: "attribute_exists(pk)",
        UpdateExpression: "SET #status = :ready, width = :width, height = :height, processedAt = :at, processingError = :none",
        ExpressionAttributeNames: { "#status": "status" }, ExpressionAttributeValues: { ":ready": "ready", ":width": result.width, ":height": result.height, ":at": result.processedAt, ":none": null },
      }));
      outcomes.push({ photoId: photo.id, status: "ready" });
    } else {
      const message = `${result.errorCode ?? "PROCESSING_FAILED"}: ${result.errorMessage ?? "图片处理失败。"}`.slice(0, 10000);
      await setPhotoStatus(photo, "failed", message);
      outcomes.push({ photoId: photo.id, status: "failed", error: message });
    }
  }
  return outcomes;
}

// Store the entire layout on META. One conditional update covers all 500 photos.
// Old rows remain readable without migration. Membership changes also invalidate
// a concurrent write between reading the photos and committing the new layout.
function currentPhotos(moment) {
  return {
    ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(pendingRemoval) AND " +
      (moment.layoutVersion !== undefined ? "layoutVersion = :previous" : "attribute_not_exists(layoutVersion)") +
      (moment.photoEpoch ? " AND photoEpoch = :epoch" : " AND attribute_not_exists(photoEpoch)"),
    ExpressionAttributeValues: {
      ...(moment.layoutVersion !== undefined ? { ":previous": moment.layoutVersion } : {}),
      ...(moment.photoEpoch ? { ":epoch": moment.photoEpoch } : {}),
    },
  };
}

async function arrangePhotos(momentId, payload, reorderOnly = false) {
  const moment = await getMoment(momentId);
  if (!moment) throw new HttpError(404, "找不到这条记录。");
  if (moment.pendingRemoval) throw new HttpError(409, "请先完成上一次删除。");
  const photos = moment.photos;
  const order = validateArrangement(reorderOnly ? { order: payload?.order } : payload, photos.map(p => p.id));
  const byId = new Map(photos.map(p => [p.id, p]));
  const next = order.map(({ id, layout }) => ({ id, layout: layout ?? byId.get(id).layout }));
  // A retry after a successful database write may only need to republish.
  if (next.every(({ id, layout }, i) => photos[i].id === id && photos[i].layout === layout)) return;
  const version = moment.layoutVersion ?? 0;
  if ((!reorderOnly || payload.version !== undefined) && (payload.version ?? 0) !== version) {
    throw new HttpError(409, "排版已被其他页面修改，请刷新后核对。");
  }
  const check = currentPhotos(moment);
  await ddb.send(new UpdateCommand({
    TableName: table(), Key: momentKey(momentId), ConditionExpression: check.ConditionExpression,
    UpdateExpression: "SET photoArrangement = :arrangement, layoutVersion = :version",
    ExpressionAttributeValues: { ...check.ExpressionAttributeValues, ":arrangement": next, ":version": version + 1 },
  }));
}

// Unpublish first. The marker and all remaining object keys survive failures,
// so repeating DELETE resumes the same request even after a Lambda timeout.
async function beginRemoval(moment, target) {
  if (moment.pendingRemoval && moment.pendingRemoval !== target) {
    throw new HttpError(409, "上一次删除尚未完成，请先重试原操作。");
  }
  if (!moment.pendingRemoval) {
    const check = currentPhotos(moment);
    await ddb.send(new UpdateCommand({
      TableName: table(), Key: momentKey(moment.id),
      ConditionExpression: check.ConditionExpression + " AND #status = :status",
      ExpressionAttributeNames: { "#status": "status" },
      UpdateExpression: "SET pendingRemoval = :target",
      ExpressionAttributeValues: { ...check.ExpressionAttributeValues, ":target": target, ":status": moment.status },
    }));
  }
  await writeSiteData();
}

async function removePhoto(momentId, photoId) {
  const moment = await getMoment(momentId);
  if (!moment) throw new HttpError(404, "找不到这条记录。");
  const photo = moment.photos.find(p => p.id === photoId);
  if (!photo) throw new HttpError(404, "找不到这张照片。");
  if (moment.status === "published" && photo.status === "ready" && moment.photos.filter(p => p.status === "ready").length === 1) {
    throw new HttpError(409, "请先将记录转回草稿，再移除最后一张已就绪的照片。");
  }
  await beginRemoval(moment, photoId);
  await deletePhotoObjects([photo]);
  const remaining = moment.photos.filter(p => p.id !== photoId).map(({ id, layout }) => ({ id, layout }));
  await ddb.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: table(), Key: momentKey(momentId),
      ConditionExpression: "pendingRemoval = :target",
      UpdateExpression: "SET photoArrangement = :arrangement, photoEpoch = :epoch REMOVE pendingRemoval",
      ExpressionAttributeValues: { ":target": photoId, ":arrangement": remaining, ":epoch": randomUUID() } } },
    { Delete: { TableName: table(), Key: photoKey(momentId, photoId) } },
  ] }));
}

const incomplete = () => new HttpError(503, "删除尚未完成，已保留进度，请重试原操作。");
const backoff = attempt => new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt));

async function deleteMoment(id) {
  const moment = await getMoment(id);
  if (!moment) throw new HttpError(404, "找不到这条记录。");
  if (moment.photos.some(p => p.status === "pending" || p.status === "processing")) throw new HttpError(409, "仍有照片正在上传或处理。");
  await beginRemoval(moment, "*");
  await deletePhotoObjects(moment.photos);
  // Keep META until every photo row has gone. BatchWrite can partially succeed.
  for (let offset = 0; offset < moment.photos.length; offset += 25) {
    let batch = moment.photos.slice(offset, offset + 25).map(photo => ({ DeleteRequest: { Key: photoKey(id, photo.id) } }));
    for (let attempt = 0; batch.length; attempt++) {
      if (attempt === 4) throw incomplete();
      if (attempt) await backoff(attempt - 1);
      const result = await ddb.send(new BatchWriteCommand({ RequestItems: { [table()]: batch } }));
      batch = result.UnprocessedItems?.[table()] ?? [];
    }
  }
  await ddb.send(new DeleteCommand({ TableName: table(), Key: momentKey(id),
    ConditionExpression: "pendingRemoval = :target", ExpressionAttributeValues: { ":target": "*" } }));
}

async function deleteKeys(Bucket, keys) {
  for (let offset = 0; offset < keys.length; offset += 1000) {
    let Objects = keys.slice(offset, offset + 1000).map(Key => ({ Key }));
    for (let attempt = 0; Objects.length; attempt++) {
      if (attempt === 4) throw incomplete();
      if (attempt) await backoff(attempt - 1);
      const { Errors = [] } = await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Quiet: true, Objects } }));
      if (Errors.some(e => !Objects.some(o => o.Key === e.Key))) throw incomplete();
      const failed = new Set(Errors.map(e => e.Key));
      Objects = Objects.filter(o => failed.has(o.Key));
    }
  }
}

async function deletePhotoObjects(photos) {
  const originals = [], derivatives = [];
  for (const photo of photos) {
    const prefix = `moments/${photo.momentId}/photos/${photo.id}/`;
    if (!photo.originalKey?.startsWith("originals/" + prefix) || !photo.webKey?.startsWith(prefix) ||
        (photo.thumbnailKey && !photo.thumbnailKey.startsWith(prefix))) throw incomplete();
    originals.push(photo.originalKey, `processing-results/${photo.id}.json`);
    derivatives.push(photo.webKey);
    if (photo.thumbnailKey) derivatives.push(photo.thumbnailKey);
  }
  await deleteKeys(webBucket(), derivatives);
  await deleteKeys(originalsBucket(), originals);
}

async function signedUpload(photo) {
  const ttl = 900;
  const command = new PutObjectCommand({ Bucket: originalsBucket(), Key: photo.originalKey, ContentType: photo.originalContentType, ChecksumSHA256: photo.checksum });
  return {
    url: await getSignedUrl(s3, command, { expiresIn: ttl, signableHeaders: new Set(["content-type"]), unhoistableHeaders: new Set(["x-amz-checksum-sha256"]) }),
    headers: { "content-type": photo.originalContentType, "x-amz-checksum-sha256": photo.checksum },
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
  };
}

async function setPhotoStatus(photo, status, error) {
  await ddb.send(new UpdateCommand({ TableName: table(), Key: photoKey(photo.momentId, photo.id),
    ConditionExpression: "attribute_exists(pk)",
    UpdateExpression: "SET #status = :status, processingError = :error",
    ExpressionAttributeNames: { "#status": "status" }, ExpressionAttributeValues: { ":status": status, ":error": error },
  }));
}

async function processingResult(photoId) {
  try {
    const response = await s3.send(new GetObjectCommand({ Bucket: originalsBucket(), Key: `processing-results/${photoId}.json` }));
    return JSON.parse(await response.Body.transformToString());
  } catch (error) {
    if (
      error.name === "NoSuchKey" ||
      error.$metadata?.httpStatusCode === 404 ||
      error.name === "AccessDenied" && error.$metadata?.httpStatusCode === 403
    ) return null;
    throw error;
  }
}

async function writeSiteData() {
  // Read the current manifest BEFORE scanning. A delayed publisher cannot
  // overwrite a more recent publication without rebuilding from fresh rows.
  const target = { Bucket: webBucket(), Key: "site-data.json" };
  for (let attempt = 0; attempt < 4; attempt++) {
    let etag;
    try {
      etag = (await s3.send(new HeadObjectCommand(target))).ETag;
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404 && error.$metadata?.httpStatusCode !== 403 && error.name !== "NotFound") throw error;
    }
    const metas = (await scanEntity("moment")).filter(m => m.status === "published" && m.pendingRemoval !== "*");
    const moments = (await Promise.all(metas.sort(sortMoments).map(async meta => publicMoment(meta, await photoItems(meta.id)))))
      .filter(m => m.photos.length);
    try {
      await s3.send(new PutObjectCommand({ ...target, Body: JSON.stringify({ moments }),
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: "*" }),
        ContentType: "application/json; charset=utf-8", CacheControl: "no-store" }));
      return;
    } catch (error) {
      if (![409, 412].includes(error.$metadata?.httpStatusCode)) throw error;
    }
  }
  throw new HttpError(503, "公开清单更新冲突，请重试。");
}

async function scanEntity(entity) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await ddb.send(new ScanCommand({ TableName: table(), ConsistentRead: true, ExclusiveStartKey,
      FilterExpression: "#entity = :entity", ExpressionAttributeNames: { "#entity": "entity" }, ExpressionAttributeValues: { ":entity": entity },
    }));
    items.push(...(result.Items ?? [])); ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function photoItems(momentId) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await ddb.send(new QueryCommand({ TableName: table(), ConsistentRead: true, ExclusiveStartKey,
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :photo)",
      ExpressionAttributeValues: { ":pk": `MOMENT#${momentId}`, ":photo": "PHOTO#" } }));
    items.push(...(result.Items ?? []));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function photoItem(momentId, photoId) {
  const { Item } = await ddb.send(new GetCommand({ TableName: table(), Key: photoKey(momentId, photoId) }));
  return Item ?? null;
}

function publicMoment(meta, items) {
  const { id, date, title, location, caption, photos } = adminMoment(meta, items.filter(p => p.id !== meta.pendingRemoval));
  return { id, date, title, location, caption, photos: photos
    .filter(p => p.status === "ready")
    .map(({ id, layout, webUrl, thumbnailUrl, width, height, altText, sortOrder }) =>
      ({ id, layout, webUrl, thumbnailUrl, width, height, altText, sortOrder })) };
}

function adminMoment(meta, items) {
  const positions = new Map((meta.photoArrangement ?? []).map(({ id, layout }, index) => [id, { layout, index }]));
  const position = p => positions.get(p.id)?.index ?? positions.size + p.sortOrder;
  const moment = stripInternal(meta);
  return { ...moment, photos: items.sort((a, b) => position(a) - position(b)).map((item, sortOrder) => {
    const photo = stripInternal(item);
    return { ...photo, sortOrder, layout: normalizeLayout(positions.get(item.id)?.layout ?? photo.layout), webUrl: objectPath(photo.webKey), thumbnailUrl: photo.thumbnailKey ? objectPath(photo.thumbnailKey) : null };
  }) };
}

function stripInternal(item) {
  const result = { ...item };
  delete result.pk; delete result.sk; delete result.entity; delete result.photoArrangement;
  return result;
}

function sortMoments(a, b) { return b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt); }
function momentKey(id) { return { pk: `MOMENT#${id}`, sk: "META" }; }
function photoKey(momentId, photoId) { return { pk: `MOMENT#${momentId}`, sk: `PHOTO#${photoId}` }; }
function table() { if (!process.env.TABLE_NAME) throw new Error("TABLE_NAME is required."); return process.env.TABLE_NAME; }
function originalsBucket() { if (!process.env.ORIGINALS_BUCKET) throw new Error("ORIGINALS_BUCKET is required."); return process.env.ORIGINALS_BUCKET; }
function webBucket() { if (!process.env.WEB_BUCKET) throw new Error("WEB_BUCKET is required."); return process.env.WEB_BUCKET; }

function body(event) {
  try { return JSON.parse(event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString() : event.body ?? "{}"); }
  catch { throw new HttpError(400, "JSON 请求内容无效。"); }
}

export function validateMomentInput(value) {
  if (!value || typeof value !== "object") throw new HttpError(400, "记录内容无效。");
  const date = text(value.date, 10, true);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new HttpError(400, "日期无效。");
  return { date, title: text(value.title, 160), location: text(value.location, 160), caption: text(value.caption, 10000) };
}

export const photoLayouts = Object.freeze(["auto", "large", "small", "pair", "portrait", "series"]);

export function normalizeLayout(value) {
  return photoLayouts.includes(value) ? value : "auto";
}

/**
 * `order` must list every current photo exactly once (stale editors get 409).
 * `layouts` is an optional map of photoId → layout; omitted photos keep theirs.
 */
export function validateArrangement(value, existingIds) {
  if (!value || typeof value !== "object" || !Array.isArray(value.order)) throw new HttpError(400, "照片排版无效。");
  const { order } = value;
  if (order.length > 500 || order.some((id) => typeof id !== "string" || !/^[A-Za-z0-9-]{1,36}$/.test(id)) || new Set(order).size !== order.length) {
    throw new HttpError(400, "照片顺序无效。");
  }
  if (order.length !== existingIds.length || order.some((id) => !existingIds.includes(id))) {
    throw new HttpError(409, "照片列表已变化，请刷新后再保存。");
  }
  const layouts = value.layouts ?? {};
  if (!layouts || typeof layouts !== "object" || Array.isArray(layouts)) throw new HttpError(400, "照片排版无效。");
  for (const [id, layout] of Object.entries(layouts)) {
    if (!order.includes(id)) throw new HttpError(409, "照片列表已变化，请刷新后再保存。");
    if (!photoLayouts.includes(layout)) throw new HttpError(400, "排版选项无效。");
  }
  return order.map((id, sortOrder) => ({ id, sortOrder, layout: Object.hasOwn(layouts, id) ? layouts[id] : undefined }));
}

export function parseUploadBatch(value) {
  if (!value || !Array.isArray(value.files) || value.files.length < 1 || value.files.length > 30) throw new HttpError(400, "每次请选择 1–30 个文件。");
  const files = value.files.map((file) => {
    if (!file || typeof file !== "object") throw new HttpError(400, "上传信息无效。");
    const clientId = text(file.clientId, 64, true); const filename = text(file.filename, 255, true);
    const contentType = text(file.contentType, 100, true).toLowerCase(); const extension = uploadTypes.get(contentType);
    if (!/^[A-Za-z0-9-]+$/.test(clientId) || !extension) throw new HttpError(400, "上传信息无效。");
    if (!Number.isSafeInteger(file.byteSize) || file.byteSize < 1 || file.byteSize > maxUploadBytes) throw new HttpError(400, "单张图片必须在 1 字节到 250 MiB 之间。");
    const checksum = text(file.checksum, 44, true);
    if (!/^[A-Za-z0-9+/]{43}=$/.test(checksum)) throw new HttpError(400, "SHA-256 校验值无效。");
    return { clientId, filename, contentType, extension, byteSize: file.byteSize, checksum };
  });
  if (new Set(files.map(({ clientId }) => clientId)).size !== files.length) throw new HttpError(400, "上传标识不能重复。");
  return files;
}

function text(value, max, required = false) {
  if (typeof value !== "string" || value.length > max) throw new HttpError(400, "输入内容无效。");
  const result = value.trim();
  if (required && !result) throw new HttpError(400, "输入内容无效。");
  return result || null;
}
export function recordId(value) { if (!/^[A-Za-z0-9-]{1,36}$/.test(value)) throw new HttpError(400, "记录标识无效。"); return value; }
export function objectPath(value) { return `/${value.replace(/^\/+/, "")}`; }
function validOrigin(event) { const origin = event.headers?.origin; return !origin || !process.env.PUBLIC_ORIGIN || origin === process.env.PUBLIC_ORIGIN; }
function hash(value) { return createHash("sha256").update(value).digest("hex"); }
function requestCookies(event) { return parseCookieHeader((event.cookies ?? []).join("; ") || event.headers?.cookie || ""); }
export function parseCookieHeader(header) { return Object.fromEntries(header.split(";").map((part) => part.trim().split("=")).filter(([name, value]) => name && value)); }
function json(statusCode, payload, extra = {}) { return { statusCode, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, body: JSON.stringify(payload), ...extra }; }
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
