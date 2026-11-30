import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCommand } from '../src/bot/commands.ts';
import { parseRange, parseTime } from '../src/core/time.ts';

test('parseTime aceita formatos comuns', () => {
  assert.equal(parseTime('42'), 42);
  assert.equal(parseTime('42s'), 42);
  assert.equal(parseTime('0:42'), 42);
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime('1,5'), 1.5);
  assert.equal(parseTime('abc'), undefined);
});

test('parseRange lê início e fim', () => {
  assert.deepEqual(parseRange('0:05'), { start: 5 });
  assert.deepEqual(parseRange('0:05-0:12'), { start: 5, seconds: 7 });
  assert.equal(parseRange('0:12-0:05'), undefined);
});

test('parseCommand reconhece /som, trechos e modo inteiro', () => {
  assert.deepEqual(parseCommand('/som'), { name: 'som', range: undefined, fit: 'cortar' });
  assert.deepEqual(parseCommand('/SOM 0:05-0:12 inteiro'), { name: 'som', range: { start: 5, seconds: 7 }, fit: 'inteiro' });
  assert.equal(parseCommand('!fig')?.name, 'fig');
  assert.equal(parseCommand('/ajuda')?.name, 'ajuda');
  assert.equal(parseCommand('som'), undefined);
  assert.equal(parseCommand('/qualquercoisa'), undefined);
  assert.equal(parseCommand('#som', '#')?.name, 'som');
});
