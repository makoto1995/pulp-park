// Run after pnpm build. Exercises MediaProxy content-type handling without network access.
import assert from 'node:assert/strict';
import { MediaProxy } from '../apps/api/dist/media.js';

const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
const now = () => 1_000_000;

async function readBody(result) {
  if (!result.body) return Buffer.alloc(0);
  const reader = result.body.getReader();
  const chunks = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(Buffer.from(next.value));
  }
  return Buffer.concat(chunks);
}

function makeProxy(responses) {
  const fetched = [];
  const fetchImpl = async (input, init) => {
    const url = String(input);
    fetched.push(url);
    const entry = responses.get(url);
    if (!entry) throw new Error(`Unexpected upstream request: ${url}`);
    return new Response(entry.body ?? null, {
      status: entry.status ?? 200,
      headers: { 'content-type': entry.type ?? 'application/octet-stream' },
    });
  };
  return { proxy: new MediaProxy(fetchImpl, now, lookup), fetched };
}

async function expectBlocked(promise) {
  let error;
  try {
    const result = await promise;
    await result.body?.cancel().catch(() => {});
  } catch (caught) {
    error = caught;
  }
  assert(error, 'expected media content type blocked');
  assert.equal(error.statusCode, 502);
  assert.match(String(error.message), /media content type blocked/);
}

async function issue(proxy, url, playlist) {
  const { token } = await proxy.issue({
    source: 'fixture',
    resourceKey: `fixture:${url}`,
    url,
    domains: ['media.example'],
    scope: 'session',
    playlist,
    ttlMs: 60_000,
  });
  return token;
}

async function resources(proxy, token) {
  const playlist = await proxy.fetch(token, {}, 'GET');
  assert.equal(playlist.status, 200);
  const text = (await readBody(playlist)).toString('utf8');
  assert(text.startsWith('#EXTM3U'));
  return [...text.matchAll(/resource=([A-Za-z0-9_-]+)/g)].map(match => match[1]);
}

{
  const key = Buffer.from('1234567890abcdef');
  const segment = Buffer.from([0x47, 0x40, 0x11, 0x10, 0x00, 0x42, 0xf0, 0x25]);
  const { proxy } = makeProxy(new Map([
    ['https://media.example/normal/index.m3u8', {
      type: 'application/vnd.apple.mpegurl',
      body: '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:1.0,\nseg1.ts\n#EXT-X-ENDLIST\n',
    }],
    ['https://media.example/normal/key.bin', { type: 'application/octet-stream', body: key }],
    ['https://media.example/normal/seg1.ts', { type: 'video/mp2t', body: segment }],
  ]));
  try {
    const token = await issue(proxy, 'https://media.example/normal/index.m3u8', true);
    const ids = await resources(proxy, token);
    assert.equal(ids.length, 2);
    const keyResult = await proxy.fetch(token, {}, 'GET', ids[0]);
    assert.equal(keyResult.status, 200);
    assert.equal(keyResult.headers.get('content-type'), 'application/octet-stream');
    assert.deepEqual(await readBody(keyResult), key);
    const segmentResult = await proxy.fetch(token, {}, 'GET', ids[1]);
    assert.equal(segmentResult.status, 200);
    assert.equal(segmentResult.headers.get('content-type'), 'video/mp2t');
    assert.deepEqual(await readBody(segmentResult), segment);
    console.log('PASS normal HLS key and segment');
  } finally {
    proxy.close();
  }
}

{
  const body = Buffer.from([0xbf, 0x76, 0x0a, 0x8e, 0xf7, 0x01, 0xab, 0x61]);
  const { proxy } = makeProxy(new Map([
    ['https://media.example/misreported/index.m3u8', {
      type: 'application/vnd.apple.mpegurl',
      body: '#EXTM3U\n#EXTINF:1.0,\nseg.ts\n#EXT-X-ENDLIST\n',
    }],
    ['https://media.example/misreported/seg.ts', {
      type: 'text/vnd.trolltech.linguist; charset=utf-8',
      body,
    }],
  ]));
  try {
    const token = await issue(proxy, 'https://media.example/misreported/index.m3u8', true);
    const ids = await resources(proxy, token);
    assert.equal(ids.length, 1);
    const result = await proxy.fetch(token, {}, 'GET', ids[0]);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'application/octet-stream');
    assert.deepEqual(await readBody(result), body);
    console.log('PASS misreported trolltech MIME on HLS child normalized');
  } finally {
    proxy.close();
  }
}

{
  const { proxy } = makeProxy(new Map([
    ['https://media.example/html/index.m3u8', {
      type: 'application/vnd.apple.mpegurl',
      body: '#EXTM3U\n#EXTINF:1.0,\nerror.ts\n#EXT-X-ENDLIST\n',
    }],
    ['https://media.example/html/error.ts', {
      type: 'text/html; charset=utf-8',
      body: '<html><body>upstream error</body></html>',
    }],
  ]));
  try {
    const token = await issue(proxy, 'https://media.example/html/index.m3u8', true);
    const ids = await resources(proxy, token);
    assert.equal(ids.length, 1);
    await expectBlocked(proxy.fetch(token, {}, 'GET', ids[0]));
    console.log('PASS HTML error page on HLS child blocked');
  } finally {
    proxy.close();
  }
}

{
  const { proxy } = makeProxy(new Map([
    ['https://media.example/video.mp4', {
      type: 'text/vnd.trolltech.linguist; charset=utf-8',
      body: Buffer.from([0x00, 0x01, 0x02, 0x03]),
    }],
  ]));
  try {
    const token = await issue(proxy, 'https://media.example/video.mp4', false);
    await expectBlocked(proxy.fetch(token, {}, 'GET'));
    console.log('PASS non-HLS request with misreported MIME blocked');
  } finally {
    proxy.close();
  }
}

console.log('ALL media proxy checks passed');
