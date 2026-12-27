import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeReferenceSelection } from '../src/reference-selection.ts';
const ref = (assetId: string, file = `${assetId}.png`) => ({ kind: 'ref' as const, assetId, file, url: `/files/refs/${file}` });
test('deduplicates identical gallery content within one selection and against existing uploads', () => {
  const current = [ref('a')]; const incoming = [ref('b'), ref('a'), ref('b','renamed.png'), ref('c')];
  const result = mergeReferenceSelection(current,incoming,3); assert.equal(result.overflow,false); assert.equal(result.added,2); assert.deepEqual(result.items.map(r=>r.assetId),['a','b','c']);
});
test('counts unique references before applying max and rejects overflow atomically', () => {
  const current=[ref('a')]; assert.equal(mergeReferenceSelection(current,[ref('a'),ref('b'),ref('b')],2).overflow,false);
  const result=mergeReferenceSelection(current,[ref('b'),ref('c')],2); assert.equal(result.overflow,true); assert.deepEqual(result.items,current); assert.equal(result.added,0);
});
test('legacy local files and URLs deduplicate while preserving different content', () => {
  const a={kind:'image' as const,file:'one.png',url:'/files/out/one.png'};const b={kind:'url' as const,url:'https://example.com/ref.png'};
  assert.equal(mergeReferenceSelection([], [a,a,b,b,{...a,file:'other.png'}],3).items.length,3);
});
