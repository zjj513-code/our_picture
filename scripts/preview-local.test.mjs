import assert from 'node:assert/strict';
const origin = `http://127.0.0.1:${Number(process.env.PREVIEW_PORT) || 3000}`;
async function call(path, method = 'GET', body) {
  const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
assert.equal((await call('/api/admin/moments')).body.admin.id, 'local');
const { body: { id } } = await call('/api/admin/moments', 'POST', { date: '2026-09-09', title: 'Preview check', location: 'Local', caption: '' });
try {
  const path = `/api/admin/moments/${id}`;
  assert.equal((await call(path + '/status', 'PUT', { status: 'published' })).status, 400);
  await call(path, 'PUT', { date: '2026-09-09', title: 'Saved check', location: 'Local', caption: '' });
  assert.equal((await call(path)).body.title, 'Saved check');
  assert.equal((await call('/site-data.json')).body.moments.some((item) => item.id === id), false);
  assert.equal((await call(path + '/photos/reorder', 'PUT', { order: ['unknown'] })).status, 400);
} finally {
  assert.equal((await call(`/api/admin/moments/${id}`, 'DELETE')).status, 200);
}
// Photo layouts: legacy photos read as auto; saved layouts reach the public manifest.
const sample = (await call('/site-data.json')).body.moments.find((item) => item.photos.length >= 3);
assert.ok(sample, 'sample data needs a published moment with three photos');
const samplePath = `/api/admin/moments/${sample.id}`;
const {photos: original, layoutVersion: version = 0} = (await call(samplePath)).body;
assert.ok(sample.photos.every(p => !('originalKey' in p) && !('originalFilename' in p) && !('checksum' in p)));
assert.ok(original.every((photo) => typeof photo.layout === 'string'));
const order = original.map((photo) => photo.id);
try {
  assert.equal((await call(samplePath + '/photos/arrangement', 'PUT', { order: order.slice(1) })).status, 409);
  assert.equal((await call(samplePath + '/photos/arrangement', 'PUT', { order, layouts: { [order[0]]: 'giant' } })).status, 400);
  const reversed = [...order].reverse();
  assert.equal((await call(samplePath + '/photos/arrangement', 'PUT', { version, order: reversed, layouts: { [reversed[0]]: 'pair', [reversed[1]]: 'series' } })).status, 200);
  assert.equal((await call(samplePath + '/photos/arrangement', 'PUT', {version, order})).status, 409);
  const saved = (await call(samplePath)).body.photos;
  assert.deepEqual(saved.map((photo) => photo.id), reversed);
  assert.equal(saved[0].layout, 'pair');
  const published = (await call('/site-data.json')).body.moments.find((item) => item.id === sample.id);
  assert.deepEqual(published.photos.map((photo) => `${photo.id}:${photo.layout}`), saved.map((photo) => `${photo.id}:${photo.layout}`));
} finally {
  assert.equal((await call(samplePath + '/photos/arrangement', 'PUT', { version: version + 1, order, layouts: Object.fromEntries(original.map((photo) => [photo.id, photo.layout])) })).status, 200);
}
console.log('Local preview checks passed');
