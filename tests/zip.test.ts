import test from 'node:test';
import assert from 'node:assert/strict';
import { zipStore, unzip } from '../src/shared/zip';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
test('zip round trip + readable by system unzip', async () => {
  const a = new Uint8Array(70000).map((_, i) => i % 251);
  const z = zipStore([{ name: 'scan.json', data: new TextEncoder().encode('{"é":1}') }, { name: 'images/a b.jpg', data: a }]);
  const m = await unzip(z);
  assert.deepEqual([...m.keys()], ['scan.json', 'images/a b.jpg']);
  assert.deepEqual(m.get('images/a b.jpg'), a);
  fs.writeFileSync('/tmp/zt.zip', z);
  assert.match(execFileSync('unzip', ['-t', '/tmp/zt.zip']).toString(), /No errors detected/);
});
test('reads deflated zip made by system zip', async () => {
  fs.writeFileSync('/tmp/zd.txt', 'hello '.repeat(5000));
  execFileSync('zip', ['-qj', '/tmp/zd.zip', '/tmp/zd.txt']);
  const m = await unzip(new Uint8Array(fs.readFileSync('/tmp/zd.zip')));
  assert.equal(new TextDecoder().decode(m.get('zd.txt')!), 'hello '.repeat(5000));
});
