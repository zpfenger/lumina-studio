import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMFY_ASPECT_RATIOS, getComfyResolutionDefaults, restoreComfyResolution } from '../src/comfy-resolution.ts';

test('Comfy defaults preserve each workflow and prefer model capabilities', () => {
  assert.deepEqual(getComfyResolutionDefaults(undefined, 'moss-image'), { aspectRatio: '9:16', megapixels: 2 });
  assert.deepEqual(getComfyResolutionDefaults(undefined, 'qwen-image-2.1-edit'), { aspectRatio: '16:9', megapixels: 4 });
  assert.deepEqual(getComfyResolutionDefaults({ sizes: [], comfyResolution: { defaultAspectRatio: '3:2', defaultMegapixels: 1.5 } }), { aspectRatio: '3:2', megapixels: 1.5 });
});

test('explicit ratio and megapixels override saved request and old pixel values', () => {
  const result = restoreComfyResolution({ aspectRatio: '4:3', megapixels: 3, size: '1024x1536', request: { aspectRatio: '1:1', megapixels: 1 } }, getComfyResolutionDefaults());
  assert.deepEqual(result, { aspectRatio: '4:3', megapixels: 3 });
});

test('archived request parameters restore selections without exposing pixel controls', () => {
  assert.deepEqual(restoreComfyResolution({ request: { aspectRatio: '21:9', megapixels: 2.25 } }, getComfyResolutionDefaults()), { aspectRatio: '21:9', megapixels: 2.25 });
});

test('legacy pixel sizes become compatible aspect ratios and Comfy megapixels', () => {
  assert.deepEqual(restoreComfyResolution({ size: '1024x1536' }, getComfyResolutionDefaults()), { aspectRatio: '2:3', megapixels: 1.5 });
  const result = restoreComfyResolution({ size: '1024x1280' }, getComfyResolutionDefaults());
  assert.ok((COMFY_ASPECT_RATIOS as readonly string[]).includes(result.aspectRatio));
  assert.equal(result.megapixels, 1.25);
});

test('workflow markers and invalid selections preserve safe defaults', () => {
  const defaults = getComfyResolutionDefaults(undefined, 'qwen-image-2.1-edit');
  assert.deepEqual(restoreComfyResolution({ size: 'workflow', aspectRatio: 'bad', megapixels: Infinity }, defaults), defaults);
  assert.deepEqual(restoreComfyResolution({ megapixels: null }, defaults), defaults);
});
