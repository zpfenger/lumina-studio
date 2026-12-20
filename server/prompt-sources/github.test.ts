import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchGithubSource, parseGithubJson, parseGithubMarkdown } from './github.ts';

test('DavidWu uses its full structured dataset and preserves text, local images and original IDs', async () => {
  const calls: string[] = [];
  const row = {
    id: 1, title_cn: '实物+手绘涂鸦创意广告', title_en: 'Real Object & Hand-Drawn Doodle Creative Ad',
    category_cn: '广告设计', prompt: 'A minimalist and creative advertisement.\nKeep all details.',
    image: 'images/1.png', author: '@azed_ai',
  };
  const snapshot = await fetchGithubSource('davidwu-gpt-image2', async (url) => {
    calls.push(url); return Response.json([row]);
  });
  assert.deepEqual(calls, ['https://raw.githubusercontent.com/davidwuw0811-boop/awesome-gpt-image2-prompts/main/prompts.json']);
  assert.equal(snapshot.entries[0]!.content, row.prompt);
  assert.equal(snapshot.entries[0]!.title, row.title_cn);
  assert.equal(snapshot.entries[0]!.externalId, '1');
  assert.equal(snapshot.entries[0]!.images[0], 'https://raw.githubusercontent.com/davidwuw0811-boop/awesome-gpt-image2-prompts/main/images/1.png');
});

test('Freestylefly imports complete cases.json and resolves its website image path to the real repository asset', async () => {
  const snapshot = await fetchGithubSource('freestylefly-gpt-image2', async (url) => {
    assert.ok(url.endsWith('/data/cases.json'));
    return Response.json({ totalCases: 2, cases: [
      { id: 550, title: '动漫动作短片设定分镜板', prompt: 'TOP SECTION\nBOTTOM SECTION\n12 STORYBOARD FRAMES', image: '/images/case550.jpg',
        githubUrl: 'https://github.com/freestylefly/awesome-gpt-image-2/blob/main/docs/gallery-part-2.md#case-550' },
      { id: 1, title: '信息图可视化设计', prompt: 'Vertical 9:16 isometric cutaway infographic.', image: '/images/case1.jpg' },
    ] });
  });
  assert.equal(snapshot.entries.length, 2);
  assert.equal(snapshot.entries[0]!.images[0], 'https://raw.githubusercontent.com/freestylefly/awesome-gpt-image-2/main/data/images/case550.jpg');
  assert.equal(snapshot.entries[0]!.sourceUrl, 'https://github.com/freestylefly/awesome-gpt-image-2/blob/main/docs/gallery-part-2.md#case-550');
});

test('ZeroLu captures fenced prompts, heading-like prompt lines and every comparison image', () => {
  const text = `# Awesome GPT Image
## Photography
### Convenience Store Night Scene
| Nano Banana 2 | GPT-Image |
| <img src="https://github.com/user-attachments/assets/first" /> | <img src="https://github.com/user-attachments/assets/second" /> |
**Prompt:**
\`\`\`text
Create an ultra-realistic urban street group photo.
### This line belongs to the prompt
Keep this second paragraph.
\`\`\`
**Source:** [@flowersslop](https://x.com/flowersslop/status/2044334054380552438)
### Next example
![Example](assets/example.png)
**Prompt:**
\`\`\`text
Another full prompt.
\`\`\`
`;
  const snapshot = parseGithubMarkdown(text, 'ZeroLu/awesome-gpt-image');
  assert.equal(snapshot.entries.length, 2);
  assert.equal(snapshot.entries[0]!.images.length, 2);
  assert.ok(snapshot.entries[0]!.content.includes('### This line belongs to the prompt'));
  assert.equal(snapshot.entries[0]!.category, 'Photography');
  assert.equal(snapshot.entries[1]!.images[0], 'https://raw.githubusercontent.com/ZeroLu/awesome-gpt-image/main/assets/example.png');
});

test('ImgEdify multiline inline prompt fields stay complete and same-title entries retain distinct stable IDs', () => {
  const section = (prompt: string, image: string) => `### 3D Emoji
Short introduction, deliberately incomplete.
- **Model:** gpt4o
- **Prompt Text:** \`${prompt}\`
- **Example Image:**
<img src="${image}" alt="3D Emoji" height="400">
- **Author:** [Gizem Akdag](https://x.com/gizakdag/status/1912858535643197927)
---
`;
  const text = `# Awesome\n## Available Prompts\n${section('Create a high-resolution 3D render.\n\nUse a smooth matte texture.', 'https://cdn.imgedify.com/first.jpeg')}${section('Another 3D emoji prompt.', 'https://cdn.imgedify.com/second.jpeg')}`;
  const snapshot = parseGithubMarkdown(text, 'ImgEdify/Awesome-GPT4o-Image-Prompts');
  assert.equal(snapshot.entries.length, 2);
  assert.equal(snapshot.entries[0]!.content, 'Create a high-resolution 3D render.\n\nUse a smooth matte texture.');
  assert.ok(snapshot.entries[0]!.externalId.startsWith('url:'));
  assert.equal(snapshot.entries[1]!.externalId, `${snapshot.entries[0]!.externalId}:1`);
  assert.equal(snapshot.entries[0]!.author, 'Gizem Akdag');
  assert.equal(snapshot.failedCount, 0);
});

test('YouMind uses original entry ID, deduplicates featured repeats and imports public samples without false failure warnings', async () => {
  const section = (number: number, image: string) => `### No. ${number}: Momotaro Explainer Slide
![Language-JA](https://img.shields.io/badge/Language-JA-blue)
#### 📖 Description
A useful but shorter description.
#### 📝 Prompt

\`\`\`
Create an explanatory slide for Momotaro.
Keep the full two-line prompt.
\`\`\`

#### 🖼️ Generated Images
<img src="${image}" width="700" />
#### 📌 Details
- **Author:** [やまもん](https://x.com/yammamon)
**[👉 Try it now →](https://youmind.com/gpt-image-2-prompts?id=13460)**
---
`;
  const markdown = `## 🔥 Featured Prompts\n${section(1, 'https://cms-assets.youmind.com/a.jpg')}## 📋 All Prompts\n${section(42, 'https://cms-assets.youmind.com/b.jpg')}`;
  for (const id of ['youmind-gpt-image2', 'youmind-nano-banana-pro']) {
    const snapshot = await fetchGithubSource(id, async () => new Response(markdown));
    assert.equal(snapshot.entries.length, 1);
    assert.equal(snapshot.entries[0]!.externalId, 'prompt-13460');
    assert.equal(snapshot.entries[0]!.content, 'Create an explanatory slide for Momotaro.\nKeep the full two-line prompt.');
    assert.deepEqual(snapshot.entries[0]!.images, ['https://cms-assets.youmind.com/a.jpg', 'https://cms-assets.youmind.com/b.jpg']);
    assert.deepEqual(snapshot.warnings ?? [], []);
    assert.equal(snapshot.failedCount, 0);
  }
});

test('prepending same-title posts keeps the previous post identities and their same-article variants unchanged', () => {
  const section = (post: string, prompt: string) => `### Capsule
- **Prompt Text:** \`${prompt}\`
- **Example Image:**
<img src="https://cdn.imgedify.com/${prompt}.jpeg">
- **Author:** [Author](https://x.com/author/status/${post})
---
`;
  const existing = section('A', 'original-A') + section('A', 'variant-A') + section('B', 'original-B');
  const before = parseGithubMarkdown(existing, 'ImgEdify/Awesome-GPT4o-Image-Prompts');
  const after = parseGithubMarkdown(section('C', 'new-C') + existing, 'ImgEdify/Awesome-GPT4o-Image-Prompts');
  assert.equal(before.entries.length, 3);
  assert.equal(after.entries.length, 4);
  for (const entry of before.entries) {
    assert.equal(after.entries.find((candidate) => candidate.content === entry.content)?.externalId, entry.externalId);
  }
  assert.equal(new Set(after.entries.map((entry) => entry.externalId)).size, 4);
});

test('malformed actual records are counted while introductions and normal duplicates are not failures', () => {
  const json = parseGithubJson([
    { id: 1, title_cn: 'One', prompt: 'Complete prompt.', image: 'images/1.png' },
    { id: 1, title_cn: 'One duplicate', prompt: 'Complete prompt.', image: 'images/1.png' },
    { id: 2, title_cn: 'Missing content', prompt: '' },
  ], 'davidwuw0811-boop/awesome-gpt-image2-prompts', 'david');
  assert.equal(json.entries.length, 1);
  assert.equal(json.failedCount, 1);
  const markdown = parseGithubMarkdown('### Introduction\nNo prompt here.\n### Broken entry\n**Prompt:**\n', 'ZeroLu/awesome-gpt-image');
  assert.equal(markdown.entries.length, 0);
  assert.equal(markdown.failedCount, 1);
});

test('HTTP failures and changed formats never become a successful zero-entry sync', async () => {
  await assert.rejects(fetchGithubSource('awesome-gpt-image', async () => new Response('not found', { status: 404 })), /HTTP 404/);
  await assert.rejects(fetchGithubSource('davidwu-gpt-image2', async () => Response.json({ intro: 'changed format' })), /条目数组/);
  await assert.rejects(fetchGithubSource('awesome-gpt4o', async () => new Response('# Description only')), /未解析到提示词/);
});
