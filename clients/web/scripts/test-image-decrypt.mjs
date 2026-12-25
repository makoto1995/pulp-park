// Run after pnpm build. Checks manifest validation and runtime decryption share the same bytes rules.
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { decodeImage } from '../packages/source-host/dist/image.js';
import { validateManifest } from '../packages/source-contract/dist/validation.js';

const base = {
  apiVersion: 2,
  key: 'fixture',
  name: 'Fixture',
  version: '0.0.1',
  minAppVersion: '0.17.5',
  type: 'video',
  category: 'adult',
  homepage: 'https://example.com/',
  domains: ['example.com'],
};
const manifestWith = (decrypt) => ({ ...base, imageDecrypt: decrypt });
const prefixXor = (extra = {}) => ({ type: 'xor', key: '2020-zq3-888', ...extra });
const base64Xor = (extra = {}) => ({ type: 'xor', key: 'site-key', ...extra });

// Manifest validation matrix: only an omitted `bytes` keeps the existing Base64 XOR mode.
for (const [label, decrypt] of [
  ['base64 xor without bytes', base64Xor()],
  ['raw prefix minimum boundary', prefixXor({ bytes: 1 })],
  ['raw prefix typical', prefixXor({ bytes: 100 })],
  ['raw prefix maximum boundary', prefixXor({ bytes: 20 * 1024 * 1024 })],
  ['existing aes-cbc', { type: 'aes-cbc', key: '0123456789abcdef', iv: '0123456789abcdef' }],
  ['existing base-envelope', { type: 'base-envelope' }],
]) {
  validateManifest(manifestWith(decrypt));
  console.log(`PASS manifest valid: ${label}`);
}
for (const [label, decrypt] of [
  ['null bytes', prefixXor({ bytes: null })],
  ['zero bytes', prefixXor({ bytes: 0 })],
  ['negative bytes', prefixXor({ bytes: -1 })],
  ['fractional bytes', prefixXor({ bytes: 1.5 })],
  ['overflow bytes', prefixXor({ bytes: 20 * 1024 * 1024 + 1 })],
  ['string bytes', prefixXor({ bytes: '100' })],
  ['boolean bytes', prefixXor({ bytes: true })],
  ['array bytes', prefixXor({ bytes: [] })],
  ['object bytes', prefixXor({ bytes: {} })],
]) {
  assert.throws(() => validateManifest(manifestWith(decrypt)), /imageDecrypt\.bytes/);
  console.log(`PASS manifest rejected: ${label}`);
}
for (const [label, decrypt] of [
  ['empty xor key', { type: 'xor', key: '' }],
  ['too long xor key', { type: 'xor', key: 'a'.repeat(257) }],
  ['wrong type', { type: 'unknown', key: 'k' }],
]) {
  assert.throws(() => validateManifest(manifestWith(decrypt)));
  console.log(`PASS manifest rejected: ${label}`);
}

const plain = Buffer.alloc(64);
plain.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46], 0);

{
  // Existing Base64 text XOR behavior remains unchanged when bytes is omitted.
  const key = Buffer.from('site-key', 'utf8');
  const encrypted = Buffer.from(plain.map((byte, index) => byte ^ key[index % key.length]));
  const payload = Buffer.from(` \n${encrypted.toString('base64')}\n`);
  const decoded = decodeImage(payload, base64Xor());
  assert.equal(decoded.mime, 'image/jpeg');
  assert.deepEqual(decoded.bytes, plain);
  console.log('PASS decodeImage Base64 XOR without bytes');
}
{
  // Existing base-envelope behavior remains unchanged.
  const envelopeKey = '5y61x9w7c5ufwiqe';
  const digest = createHash('sha256').update(envelopeKey, 'utf8').digest();
  const cipher = createCipheriv('aes-256-ecb', digest, null);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const payload = Buffer.from(`base:${envelopeKey}::${encrypted.toString('base64url')}`);
  const decoded = decodeImage(payload, { type: 'base-envelope' });
  assert.equal(decoded.mime, 'image/jpeg');
  assert.deepEqual(decoded.bytes, plain);
  console.log('PASS decodeImage base-envelope');
}

const key = Buffer.from('2020-zq3-888', 'utf8');
const encryptPrefix = (count) => {
  const data = Buffer.from(plain);
  const length = Math.min(count, data.length);
  for (let index = 0; index < length; index++) data[index] ^= key[index % key.length];
  return data;
};
{
  const prefixed = decodeImage(encryptPrefix(10), prefixXor({ bytes: 10 }));
  assert.equal(prefixed.mime, 'image/jpeg');
  assert.deepEqual(prefixed.bytes, plain);
  const single = decodeImage(encryptPrefix(1), prefixXor({ bytes: 1 }));
  assert.equal(single.mime, 'image/jpeg');
  assert.deepEqual(single.bytes, plain);
  const max = decodeImage(encryptPrefix(plain.length), prefixXor({ bytes: 20 * 1024 * 1024 }));
  assert.equal(max.mime, 'image/jpeg');
  assert.deepEqual(max.bytes, plain);
  console.log('PASS decodeImage raw binary xor prefix (1, typical, max boundary)');
}
for (const [label, bytes] of [
  ['null', null],
  ['zero', 0],
  ['negative', -1],
  ['fraction', 1.5],
  ['overflow', 20 * 1024 * 1024 + 1],
  ['string', '100'],
  ['boolean', true],
]) {
  assert.throws(() => decodeImage(encryptPrefix(plain.length), prefixXor({ bytes })), { code: 'PARSE' });
  console.log(`PASS decodeImage rejected: ${label}`);
}

console.log('ALL image decrypt checks passed');
