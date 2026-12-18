import { existsSync, readFileSync } from 'node:fs';

const nvmrcUrl = new URL('../.nvmrc', import.meta.url);
export const nodeBaseline = existsSync(nvmrcUrl) ? readFileSync(nvmrcUrl, 'utf8').trim() : '24.22.3';
export function assertSupportedNode(version = process.versions.node) {
  const minimum = nodeBaseline.split('.').map(Number);
  const actual = version.split('.').map(Number);
  const supported =
    /^\d+\.\d+\.\d+$/.test(version) &&
    (actual[0] > minimum[0] ||
      (actual[0] === minimum[0] &&
        (actual[1] > minimum[1] || (actual[1] === minimum[1] && actual[2] >= minimum[2]))));
  if (!supported) {
    throw Error(`需要 Node.js ${nodeBaseline}+，当前为 ${version}。`);
  }
}
