import fs from 'node:fs';
import path from 'node:path';
import { all, get, insert, parseJson, run, tx, nowIso, uid } from './db.ts';
import { getSetting, setSetting } from './settings.ts';
import { ROOT, OUT_DIR, DATA_DIR, LEGACY_DIR } from './config.ts';
import { syncOutDir, type LegacyMeta } from './images.ts';
import { saveAccount } from './account.ts';
import { normalizeProxyUrl } from './net.ts';
import { initializeComfyPresets } from './comfyui-presets.ts';

function readJsonFile<T>(file: string): T | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** 解析老目录里的 提示词/*.txt（支持 "------文件名------" 分段，也支持整篇单模板） */
function parseLegacyPrompts(): { title: string; category: string; content: string }[] {
  const dir = path.join(ROOT, '提示词');
  if (!fs.existsSync(dir)) return [];
  const results: { title: string; category: string; content: string }[] = [];
  const files = fs.readdirSync(dir).filter((f) => /\.(txt|md)$/i.test(f));

  for (const file of files) {
    const category = path.basename(file, path.extname(file));
    const raw = fs.readFileSync(path.join(dir, file), 'utf8').trim();
    if (!raw) continue;

    // 检测 "----xxx----" 或纯 "--------" 分隔线（如 人像.txt）
    const sepRe = /^-{4,}\s*([^\r\n]*?)\s*-{4,}\s*$|^-{8,}\s*$/gm;
    const matches = [...raw.matchAll(sepRe)];
    if (matches.length >= 1) {
      for (let i = 0; i < matches.length; i += 1) {
        const m = matches[i];
        const start = (m.index ?? 0) + m[0].length;
        const end = i + 1 < matches.length ? matches[i + 1].index! : raw.length;
        const body = raw.slice(start, end).trim();
        if (!body) continue;
        const rawLabel = String(m[1] || '').replace(/^-+|-+$/g, '').trim().replace(/\.(png|jpe?g|webp)$/i, '');
        results.push({
          title: `${category} · ${rawLabel || `#${i + 1}`}`,
          category,
          content: body,
        });
      }
    } else {
      results.push({ title: category, category, content: raw });
    }
  }
  return results;
}

/** 首次启动自动迁移：proxy.txt、PixelGate 会话、老通道与模型、out/ 图片与 .gallery.json、提示词/*.txt */
export async function runMigration() {
  const migrated = getSetting<boolean>('migrated_v2', false);

  // 1. 首次迁移：通道、模型、代理、PixelGate 会话、提示词、默认项目与默认画布
  if (!migrated) {
    const now = nowIso();
    const seed = readJsonFile<any>(path.join(DATA_DIR, 'legacy-seed.json'));

    // 读取 proxy.txt（根目录优先，其次 legacy/）
    const proxyPath = fs.existsSync(path.join(ROOT, 'proxy.txt'))
      ? path.join(ROOT, 'proxy.txt')
      : path.join(LEGACY_DIR, 'proxy.txt');
    if (fs.existsSync(proxyPath)) {
      const rawLine = fs.readFileSync(proxyPath, 'utf8')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s && !s.startsWith('#')) || '';
      if (rawLine) {
        try {
          setSetting('proxy', { url: normalizeProxyUrl(rawLine), enabled: true });
        } catch {
          setSetting('proxy', { url: rawLine, enabled: false });
        }
      }
    }

    // 读取 .pixelgate-session.json
    const pgSession = readJsonFile<any>(path.join(ROOT, '.pixelgate-session.json'))
      || readJsonFile<any>(path.join(LEGACY_DIR, '.pixelgate-session.json'));

    tx(() => {
      // 迁移供应商
      if (seed?.providers) {
        seed.providers.forEach((p: any, idx: number) => {
          if (get('SELECT id FROM providers WHERE id = ?', p.id)) return;
          let apiKey = p.api_key || '';
          if (p.id === 'pixelgate' && pgSession?.key) apiKey = pgSession.key;
          insert('providers', {
            id: p.id,
            name: p.name,
            base_url: p.base_url,
            api_path: p.api_path || '/v1',
            api_key: apiKey,
            enabled: 1,
            concurrency: p.concurrency || 2,
            use_proxy: 1,
            options: p.options || {},
            note: p.note || '',
            sort: idx,
            created_at: now,
            updated_at: now,
          });
        });
      }

      if (pgSession?.token) {
        saveAccount('pixelgate', {
          token: pgSession.token || '',
          refreshToken: pgSession.refreshToken || '',
          user: pgSession.user || null,
          savedAt: pgSession.savedAt || Date.now(),
        });
      }

      // 迁移模型 & 供应商入口（支持一个模型多供应商）
      if (seed?.models) {
        const presets = seed.sizePresets || {};
        seed.models.forEach((m: any, idx: number) => {
          const modelId = `m_${m.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          if (get('SELECT id FROM models WHERE id = ?', modelId)) return;

          let sizes = presets[m.sizes] || presets.gpt || [];
          if (m.sizes === 'pixelgate+gpt') {
            sizes = [...(presets.pixelgate || []), ...(presets.gpt || []).filter((s: any) => s.group === '2K')];
          }

          const isXiaodeng = Boolean(m.xiaodeng);
          const caps = isXiaodeng
            ? {
                sizes,
                customSize: false,
                qualities: [],
                formats: [],
                backgrounds: [],
                maxCount: 1,
                edit: true,
                maxRefs: 1,
                negativePrompt: false,
              }
            : {
                sizes,
                customSize: m.endpoints.includes('pixelgate'),
                qualities: ['auto', 'low', 'medium', 'high'],
                formats: ['auto', 'png', 'jpeg', 'webp'],
                backgrounds: ['auto', 'opaque', 'transparent'],
                maxCount: 4,
                edit: true,
                maxRefs: 6,
                negativePrompt: false,
              };

          insert('models', {
            id: modelId,
            name: m.name,
            description: m.description || '',
            tag: m.tag || '',
            group_name: m.group || '默认',
            enabled: 1,
            sort: idx,
            caps,
            created_at: now,
          });

          (m.endpoints || []).forEach((pid: string, prio: number) => {
            insert('model_endpoints', {
              id: uid('ep_'),
              model_id: modelId,
              provider_id: pid,
              upstream_model: m.name,
              priority: prio + 1,
              enabled: 1,
            });
          });
        });
      }

      // 默认项目
      if (!get('SELECT id FROM projects LIMIT 1')) {
        insert('projects', { id: 'proj_default', name: '默认空间', color: '#6366f1', created_at: now });
      }

      // 迁移 提示词/*.txt
      const legacyPrompts = parseLegacyPrompts();
      for (const lp of legacyPrompts) {
        const pid = uid('p_');
        insert('prompts', {
          id: pid,
          title: lp.title,
          category: lp.category,
          content: lp.content,
          negative: '',
          params: {},
          favorite: 0,
          use_count: 0,
          created_at: now,
          updated_at: now,
        });
        insert('prompt_versions', {
          id: uid('pv_'),
          prompt_id: pid,
          content: lp.content,
          negative: '',
          note: '从老目录 提示词/ 导入',
          created_at: now,
        });
      }

      // 预置几个通用带变量的示例模板
      const starterTemplates = [
        {
          title: '胶片人像写真（带变量）',
          category: '模板示例',
          content: '{{主体}}，{{场景}}，{{光线}}，35mm 胶片质感，自然肤质，浅景深，电影级调色',
          negative: '畸形手指, 模糊, 过曝, 水印',
        },
        {
          title: '产品海报（带变量）',
          category: '模板示例',
          content: '极简商业产品摄影，{{产品名称}}放置在{{材质台面}}上，{{配色风格}}背景，柔光箱布光，高级质感，8K 超清',
          negative: '杂乱背景, 变形文字',
        },
      ];
      for (const tpl of starterTemplates) {
        const pid = uid('p_');
        insert('prompts', {
          id: pid,
          title: tpl.title,
          category: tpl.category,
          content: tpl.content,
          negative: tpl.negative,
          params: {},
          favorite: 1,
          use_count: 0,
          created_at: now,
          updated_at: now,
        });
        insert('prompt_versions', {
          id: uid('pv_'),
          prompt_id: pid,
          content: tpl.content,
          negative: tpl.negative,
          note: '初始版本',
          created_at: now,
        });
      }

      // 默认无限画布
      if (!get('SELECT id FROM canvases LIMIT 1')) {
        insert('canvases', {
          id: 'canvas_default',
          name: '主画布',
          data: { viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], groups: [] },
          created_at: now,
          updated_at: now,
        });
      }

      // 默认主题设置
      setSetting('theme', {
        mode: 'dark',
        primaryColor: '#6366f1',
        accentColor: '#10b981',
        surfaceOpacity: 0.88,
        bgImage: '',
        bgBlur: 8,
        bgOpacity: 0.28,
        radius: 12,
        density: 'comfortable',
      });
    });

    setSetting('migrated_v2', true);
    console.log('  [migrate] 老项目配置（4 个通道、12 个模型、代理、PixelGate 会话、提示词）已迁移进 SQLite');
  }

  initializeComfyPresets();

  // 2. 每次启动都扫描一次 out/ 目录并同步 .gallery.json 里的历史元数据
  const legacyGallery = readJsonFile<{ items?: Record<string, LegacyMeta> }>(path.join(OUT_DIR, '.gallery.json'))
    || readJsonFile<{ items?: Record<string, LegacyMeta> }>(path.join(LEGACY_DIR, 'gallery.json.bak'));
  const syncRes = await syncOutDir(legacyGallery?.items || {}, null);
  if (syncRes.added || syncRes.removed) {
    console.log(`  [gallery] 同步 out/ 目录：扫描 ${syncRes.scanned} 张，新收录 ${syncRes.added} 张，清理失效 ${syncRes.removed} 条`);
  }

  // 3. 补全老图片里 model_id 的关联（方便后续「恢复参数再次生成」）
  run(`
    UPDATE images
    SET model_id = (SELECT id FROM models WHERE models.name = images.model LIMIT 1)
    WHERE model_id IS NULL AND model != ''
  `);

  // 4. 补全 mengmaai / lupi 通道的账号能力标识（老库幂等升级，不覆盖用户自定义配置）
  const provRows = all('SELECT id, base_url, options FROM providers');
  for (const row of provRows) {
    const opts = parseJson<Record<string, unknown>>(row.options, {});
    const host = String(row.base_url || '').toLowerCase();
    let changed = false;
    if (!opts.account && (row.id === 'mengmaai' || host.includes('mengmaai.pro'))) {
      opts.account = 'mengmaai';
      if (!opts.quotaPath) opts.quotaPath = '/v1/usage';
      changed = true;
    } else if (!opts.account && (row.id === 'lupi' || host.includes('image.mlgb7.com'))) {
      opts.account = 'lupi';
      changed = true;
    }
    if (changed) {
      run('UPDATE providers SET options = ?, updated_at = ? WHERE id = ?', JSON.stringify(opts), nowIso(), row.id);
    }
  }

  // 5. 补全 smallbanana生图（api.freeshengtu.com）通道与模型路由（幂等升级，不覆盖已有配置）
  const nowSb = nowIso();
  if (!get('SELECT id FROM providers WHERE id = ?', 'smallbanana')) {
    insert('providers', {
      id: 'smallbanana',
      name: 'smallbanana生图',
      base_url: 'https://api.freeshengtu.com',
      api_path: '/v1',
      api_key: '',
      enabled: 1,
      concurrency: 2,
      use_proxy: 1,
      options: {
        modelsPath: '/v1/models',
        probePath: '/v1/models',
        sizeStyle: 'pixel',
        editMode: 'multipart',
        sendModel: true,
        sendN: true,
        maxN: 4,
        quotaText: '完全免费 · 每日额度 50（图片 1 / 视频 10）· 每日凌晨重置并清空图片',
      },
      note: '完全免费，无需签到与 LDC，遵守站点规则即可。每日额度 50（图片消耗 1，视频消耗 10），每日凌晨重置额度并清空图片（Muse 03:00 清理，请及时保存本地）。支持 GPT Image 2.6/2.5 与 Muse 2.0 生图/改图。',
      sort: 4,
      created_at: nowSb,
      updated_at: nowSb,
    });
  }

  const gptSizes = [
    { group: '1K', value: '1024x1024', label: '1:1', w: 1, h: 1 },
    { group: '1K', value: '864x1152', label: '3:4', w: 3, h: 4 },
    { group: '1K', value: '1152x864', label: '4:3', w: 4, h: 3 },
    { group: '1K', value: '1280x720', label: '16:9', w: 16, h: 9 },
    { group: '1K', value: '720x1280', label: '9:16', w: 9, h: 16 },
    { group: '1K', value: '1152x768', label: '3:2', w: 3, h: 2 },
    { group: '1K', value: '768x1152', label: '2:3', w: 2, h: 3 },
    { group: '1K', value: '1344x576', label: '21:9', w: 21, h: 9 },
    { group: '2K', value: '2048x2048', label: '1:1', w: 1, h: 1 },
    { group: '2K', value: '1728x2304', label: '3:4', w: 3, h: 4 },
    { group: '2K', value: '2304x1728', label: '4:3', w: 4, h: 3 },
    { group: '2K', value: '2560x1440', label: '16:9', w: 16, h: 9 },
    { group: '2K', value: '1440x2560', label: '9:16', w: 9, h: 16 },
    { group: '2K', value: '2304x1536', label: '3:2', w: 3, h: 2 },
    { group: '2K', value: '1536x2304', label: '2:3', w: 2, h: 3 },
    { group: '2K', value: '2688x1152', label: '21:9', w: 21, h: 9 },
  ];

  const museSizes = [
    { group: '自动', value: 'auto', label: '自动画幅', w: 0, h: 0 },
    { group: '1K', value: '1024x1024', label: '1:1', w: 1, h: 1 },
    { group: '1K', value: '1280x720', label: '16:9', w: 16, h: 9 },
    { group: '1K', value: '720x1280', label: '9:16', w: 9, h: 16 },
    { group: '1K', value: '1152x864', label: '4:3', w: 4, h: 3 },
    { group: '1K', value: '864x1152', label: '3:4', w: 3, h: 4 },
    { group: '1K', value: '1344x576', label: '21:9', w: 21, h: 9 },
    { group: '2K', value: '1536x1024', label: '3:2', w: 3, h: 2 },
    { group: '2K', value: '1024x1536', label: '2:3', w: 2, h: 3 },
  ];

  const ensureModel = (
    id: string,
    name: string,
    description: string,
    tag: string,
    groupName: string,
    sort: number,
    caps: Record<string, unknown>,
  ) => {
    if (!get('SELECT id FROM models WHERE id = ? OR name = ?', id, name)) {
      insert('models', {
        id,
        name,
        description,
        tag,
        group_name: groupName,
        enabled: 1,
        sort,
        caps,
        created_at: nowSb,
      });
    }
  };

  ensureModel('m_gpt-image-2.6', 'gpt-image-2.6', 'GPT Image 2.6 生图与改图（支持 PNG/JPEG/WebP/GIF）', '推荐', 'GPT-Image', 3, {
    sizes: gptSizes,
    customSize: false,
    qualities: ['auto', 'low', 'medium', 'high'],
    formats: ['auto', 'png', 'jpeg', 'webp', 'gif'],
    backgrounds: ['auto', 'opaque', 'transparent'],
    maxCount: 4,
    edit: true,
    maxRefs: 6,
    negativePrompt: false,
  });

  ensureModel('m_muse-image-2.0', 'muse-image-2.0', 'Muse 2.0 生图与参考图编辑（单次 1 张，最多 6 张参考图）', '免费', 'Muse', 12, {
    sizes: museSizes,
    customSize: false,
    qualities: [],
    formats: [],
    backgrounds: [],
    maxCount: 1,
    edit: true,
    maxRefs: 6,
    negativePrompt: false,
  });

  const sbModels = [
    'gpt-image-2.6',
    'gpt-image-2.6-flare',
    'gpt-image-2.6-sunburst',
    'gpt-image-2.5',
    'gpt-image-2.5-flare',
    'gpt-image-2.5-sunburst',
    'muse-image-2.0',
  ];
  for (const modelName of sbModels) {
    const m = get<{ id: string }>('SELECT id FROM models WHERE name = ?', modelName);
    if (!m) continue;
    const hasEp = get('SELECT id FROM model_endpoints WHERE model_id = ? AND provider_id = ?', m.id, 'smallbanana');
    if (!hasEp) {
      const cnt = get<{ n: number }>('SELECT COUNT(*) AS n FROM model_endpoints WHERE model_id = ?', m.id)?.n || 0;
      insert('model_endpoints', {
        id: uid('ep_'),
        model_id: m.id,
        provider_id: 'smallbanana',
        upstream_model: modelName,
        priority: cnt + 1,
        enabled: 1,
      });
    }
  }
}
