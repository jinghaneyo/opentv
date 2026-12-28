import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { transformAsync } from '@babel/core';
import { koPlugin } from '../web/ko-plugin.ts';
import { slotMentionToken } from '../shared/prompt-mentions.ts';
import { localPreferences } from '../web/src/store/preferences.ts';
import table from '../web/src/i18n/ko-text.json' with { type: 'json' };

// 영어 복수형 어미가 들어가는 자리("node{1}")는 한국어에서 빠져도 된다.
const slots = (text: string) => [...new Set(text.replace(/(?<=[a-z])\{\d+\}/g, '').match(/\{\d+\}/g) ?? [])].sort();
const known = (source: string, korean: string) => (korean.match(/\{\d+\}/g) ?? []).every(slot => source.includes(slot));

test('Korean table keeps every value slot of the source sentence', () => {
  const broken = Object.entries(table as Record<string, string>)
    .filter(([source, korean]) => !korean.trim() || !known(source, korean) || !slots(source).every(slot => korean.includes(slot)))
    .map(([source]) => source);
  assert.deepEqual(broken, []);
});

test('the build wraps the non-Chinese side of a sentence and leaves identifiers alone', async () => {
  const result = await transformAsync(
    "export const label = (isZh, n) => isZh ? `共 ${n} 个` : `${n} items total`; export const row = { id: 'node item' };",
    { filename: 'D:/repo/web/src/components/Sample.tsx', babelrc: false, configFile: false, plugins: [koPlugin] },
  );
  const code = result?.code ?? '';
  assert.match(code, /koText\("\{0\} items total", n\)/);
  assert.match(code, /`共 \$\{n\} 个`/);
  assert.match(code, /id: 'node item'/);
});

test('feedback reasons are sent in the source language and translated only on screen', async () => {
  const source = await readFile(new URL('../web/src/components/agent/ExecutionTimeline.tsx', import.meta.url), 'utf8');
  const tags = /const FEEDBACK_TAGS[\s\S]*?\n\}[^\n]*;/.exec(source)?.[0] ?? '';
  assert.match(tags, /en: \[/);
  const result = await transformAsync(
    stripTypeScriptTypes(tags),
    { filename: 'D:/repo/web/src/components/Sample.tsx', babelrc: false, configFile: false, plugins: [koPlugin] },
  );
  assert.doesNotMatch(result?.code ?? '', /koText/);
  assert.match(source, /koText\(tag\)/);
});

test('the Korean flag alone does not make a first desktop launch look used', () => {
  const store = (entries: Record<string, string>) => ({
    length: Object.keys(entries).length, getItem: (key: string) => entries[key] ?? null, setItem() {}, removeItem() {},
  });
  assert.equal(localPreferences(store({ 'opentv.koText': '1' })).hasStoredData?.(), false);
  assert.equal(localPreferences(store({ 'opentv.koText': '1', theme: 'dark' })).hasStoredData?.(), true);
  assert.equal(localPreferences(store({ theme: 'dark' })).hasStoredData?.(), true);
});

test('reference names saved in prompts stay in English', async () => {
  const file = 'D:/repo/shared/prompt-mentions.ts';
  const source = await readFile(new URL('../shared/prompt-mentions.ts', import.meta.url), 'utf8');
  const code = (await transformAsync(stripTypeScriptTypes(source), { filename: file, babelrc: false, configFile: false, plugins: [koPlugin] }))?.code ?? '';
  assert.match(code, /image: 'Image'/);
  assert.equal(slotMentionToken('image', 1), 'Image 1');
  assert.equal(slotMentionToken('script', 2), 'Asset 2');
});

test('model availability messages are Korean only on a page opened in Korean', () => {
  const run = (flag: string) => execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', `
    globalThis.document = {};
    globalThis.localStorage = { getItem: () => '${flag}', setItem() {}, removeItem() {} };
    const { compatibleBlockReason, describeCompatibleFailure } = await import('./web/src/i18n/provider-failures.ts');
    const provider = { id: 'relay', name: 'Relay', kind: 'openai-compatible', enabled: false, apiKey: '', baseUrl: 'https://example.invalid/v1', models: [] };
    const blocked = isZh => compatibleBlockReason({ provider, modality: 'image', data: {}, warnings: [] }, isZh);
    console.log(JSON.stringify([blocked(false), blocked(true), describeCompatibleFailure({ failure: { code: 'editing_unsupported' }, alternatives: [] }, provider, false)]));
  `], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  const korean = JSON.parse(run('1'));
  assert.match(korean[0], /꺼져 있습니다/);
  assert.match(korean[1], /[\u3400-\u9fff]/);
  assert.match(korean[2], /지원하지 않습니다/);
  assert.match(JSON.parse(run('0'))[0], /is disabled/);
});
