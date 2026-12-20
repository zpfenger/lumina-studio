<template>
  <div class="page-wrap glass-panel">
    <div class="page-title-row">
      <div class="page-title">
        <Plug :size="20" class="pv-primary" />
        <span>API 配置与模型路由</span>
      </div>
      <div class="pv-row">
        <n-button size="small" secondary @click="showProxyModal = true">
          <template #icon><Globe :size="14" /></template>
          代理：{{ studio.proxy.enabled && studio.proxy.url ? studio.proxy.url : '直连' }}
        </n-button>
        <n-button v-if="tab === 'providers'" size="small" type="primary" @click="openProviderEditor()">
          <template #icon><Plus :size="14" /></template>添加供应商
        </n-button>
        <n-button v-else size="small" type="primary" @click="openModelEditor()">
          <template #icon><Plus :size="14" /></template>添加模型
        </n-button>
      </div>
    </div>

    <n-tabs v-model:value="tab" type="segment" size="small" class="page-tabs">
      <n-tab name="providers" :tab="`API 供应商 (${studio.providers.length})`" />
      <n-tab name="models" :tab="`模型与多入口路由 (${studio.models.length})`" />
    </n-tabs>

    <!-- Tab 1: 供应商卡片列表 -->
    <div v-if="tab === 'providers'" class="page-scroll">
      <div class="pv-grid">
        <div v-for="p in studio.providers" :key="p.id" class="pv-card glass-subtle" :class="{ disabled: !p.enabled }">
          <div class="pv-head">
            <div>
              <div class="pv-name">
                <b>{{ p.name }}</b>
                <n-tag size="tiny" :type="isComfy(p) || p.hasKey ? 'success' : 'warning'" :bordered="false">
                  {{ isComfy(p) ? 'ComfyUI · 无需密钥' : p.hasKey ? '已配密钥' : '未配密钥' }}
                </n-tag>
                <n-tag v-if="accountDriverOf(p)" size="tiny" type="info" :bordered="false">账号型</n-tag>
              </div>
              <div class="pv-url mono muted">{{ p.baseUrl }}{{ p.apiPath }}</div>
            </div>
            <n-switch :value="p.enabled" size="small" @update:value="(v: boolean) => toggleProvider(p, v)" />
          </div>

          <div class="pv-meta">
            <span v-if="!isComfy(p)">密钥：<code class="mono">{{ p.keyMasked || '未设置' }}</code></span>
            <span>并发上限：<b>{{ p.concurrency }}</b></span>
            <span>代理：<b>{{ p.useProxy ? '跟随全局' : '直连' }}</b></span>
            <span>绑定模型：<b>{{ modelCountFor(p.id) }} 个</b></span>
          </div>

          <div v-if="p.note" class="pv-note muted">{{ p.note }}</div>

          <!-- 探测 / 额度反馈 -->
          <div v-if="testResults[p.id]" class="pv-feedback" :class="testResults[p.id].ok ? 'ok' : 'err'">
            <span>{{ testResults[p.id].ok ? '✓' : '✕' }} HTTP {{ testResults[p.id].status }} · {{ testResults[p.id].latency }}ms</span>
            <span>{{ testResults[p.id].message }}</span>
          </div>
          <div v-if="quotaResults[p.id]" class="pv-feedback info">
            {{ quotaResults[p.id] }}
          </div>

          <!-- 统一账号面板（支持 PixelGate / 犸 mengmaai / Lupi 主通道：余额、每日签到、盲盒、一键建密钥） -->
          <div v-if="accountDriverOf(p)" class="pg-box">
            <div class="pg-head">
              <div class="pv-row pv-gap-6">
                <b>{{ p.name }} 账号</b>
                <n-tag
                  v-if="accState[p.id]?.loggedIn && accState[p.id]?.account?.checkedInToday"
                  size="tiny"
                  type="success"
                  :bordered="false"
                >
                  今日已签
                </n-tag>
              </div>

              <div v-if="accState[p.id]?.loggedIn" class="pv-row pv-gap-6">
                <n-button size="tiny" secondary :loading="accRefreshing[p.id]" @click="refreshAccount(p)">刷新</n-button>
                <n-button
                  size="tiny"
                  :type="accState[p.id]?.account?.checkedInToday ? 'success' : 'primary'"
                  secondary
                  :disabled="Boolean(accState[p.id]?.account?.checkedInToday)"
                  :loading="accCheckinBusy[p.id]"
                  @click="accountCheckin(p)"
                >
                  {{ accState[p.id]?.account?.checkedInToday ? '已签到' : '每日签到' }}
                </n-button>
                <n-button
                  v-if="accountDriverOf(p) === 'mengmaai' && (accState[p.id]?.account?.chances || 0) > 0"
                  size="tiny"
                  type="warning"
                  secondary
                  :loading="accDrawBusy[p.id]"
                  @click="mengmaDraw(p)"
                >
                  开盲盒 ({{ accState[p.id]?.account?.chances }})
                </n-button>
                <n-button
                  v-if="accountDriverOf(p) === 'pixelgate' || accountDriverOf(p) === 'lupi'"
                  size="tiny"
                  secondary
                  @click="accountCreateKey(p)"
                >
                  一键建密钥
                </n-button>
                <n-button size="tiny" text type="error" @click="accountLogout(p)">退出</n-button>
              </div>

              <div v-else-if="accountDriverOf(p) !== 'pixelgate'" class="pv-row pv-gap-6">
                <n-button
                  size="tiny"
                  text
                  :type="getLoginForm(p.id).mode === 'linuxdo' ? 'primary' : 'default'"
                  @click="setLoginMode(p.id, 'linuxdo')"
                >
                  Linux DO
                </n-button>
                <span class="muted-3">·</span>
                <n-button
                  size="tiny"
                  text
                  :type="getLoginForm(p.id).mode === 'password' ? 'primary' : 'default'"
                  @click="setLoginMode(p.id, 'password')"
                >
                  密码
                </n-button>
                <span class="muted-3">·</span>
                <n-button
                  size="tiny"
                  text
                  :type="getLoginForm(p.id).mode === 'credential' ? 'primary' : 'default'"
                  @click="setLoginMode(p.id, 'credential')"
                >
                  凭据
                </n-button>
              </div>
            </div>

            <!-- 已登录：统一展示用户名、余额与签到/附加信息 -->
            <div v-if="accState[p.id]?.loggedIn" class="pg-user">
              <span>用户：<b>{{ accState[p.id]?.account?.username || accState[p.id]?.user?.username || '-' }}</b></span>
              <span>余额：<b class="pv-primary">{{ formatAccountBalance(accState[p.id]?.account) }}</b></span>
              <span v-if="accountDriverOf(p) === 'pixelgate'" class="muted">
                赠额 {{ accState[p.id]?.account?.detail?.gift ?? 0 }} · 充值 {{ accState[p.id]?.account?.detail?.recharge ?? 0 }}
              </span>
              <span v-else-if="accountDriverOf(p) === 'mengmaai'" class="muted">
                连签 {{ accState[p.id]?.account?.streakDays ?? 0 }} 天<template v-if="(accState[p.id]?.account?.chances || 0) > 0"> · 盲盒 {{ accState[p.id]?.account?.chances }} 次</template>
              </span>
              <span v-else-if="accountDriverOf(p) === 'lupi'" class="muted">
                连签 {{ accState[p.id]?.account?.streakDays ?? 0 }} 天<template v-if="accState[p.id]?.account?.detail?.totalGenerated"> · 累计 {{ accState[p.id]?.account?.detail?.totalGenerated }} 张</template>
              </span>
            </div>

            <!-- 未登录：Linux DO 一键登录 / 密码登录 / 网页会话凭据登录 -->
            <template v-else>
              <div v-if="getLoginForm(p.id).mode === 'linuxdo' && accountDriverOf(p) !== 'pixelgate'" class="pg-login">
                <n-button
                  size="tiny"
                  type="primary"
                  :loading="accOAuthBusy[p.id]"
                  @click="accountLinuxDoLogin(p)"
                >
                  {{ accOAuthBusy[p.id] ? '等待授权窗口完成…' : '使用 Linux DO 一键登录' }}
                </n-button>
                <n-button
                  v-if="accOAuthBusy[p.id]"
                  size="tiny"
                  quaternary
                  type="error"
                  @click="cancelLinuxDoLogin(p)"
                >
                  取消
                </n-button>
                <span v-else class="muted-3" style="font-size: 11px">弹出独立窗口授权后自动保存会话</span>
              </div>
              <div v-else-if="getLoginForm(p.id).mode === 'password'" class="pg-login">
                <n-input
                  v-model:value="getLoginForm(p.id).username"
                  size="tiny"
                  :placeholder="accountDriverOf(p) === 'mengmaai' ? '邮箱' : '用户名 / 邮箱'"
                  class="pv-field-140"
                />
                <n-input
                  v-model:value="getLoginForm(p.id).password"
                  size="tiny"
                  type="password"
                  placeholder="密码"
                  class="pv-field-130"
                  @keydown.enter="accountLogin(p)"
                />
                <n-button size="tiny" type="primary" :loading="accLoginBusy[p.id]" @click="accountLogin(p)">登录</n-button>
              </div>
              <div v-else class="pg-login">
                <n-input
                  v-model:value="getLoginForm(p.id).credential"
                  size="tiny"
                  type="password"
                  show-password-on="click"
                  :placeholder="accountDriverOf(p) === 'lupi' ? '粘贴浏览器 Cookie（LinuxDO 登录用户适用）' : '粘贴网页端 access_token（LinuxDO 登录适用）'"
                  class="pv-flex-1"
                  @keydown.enter="accountLogin(p)"
                />
                <n-button size="tiny" type="primary" :loading="accLoginBusy[p.id]" @click="accountLogin(p)">验证登录</n-button>
              </div>
            </template>
          </div>

          <!-- 操作按钮 -->
          <div class="pv-ops">
            <n-button size="tiny" secondary :loading="testing[p.id]" @click="runTest(p)">连接测试</n-button>
            <n-button size="tiny" secondary :loading="discovering[p.id]" @click="runDiscover(p)">发现模型</n-button>
            <n-button v-if="!isComfy(p)" size="tiny" secondary @click="runQuota(p)">查询额度</n-button>
            <n-button size="tiny" secondary @click="openProviderEditor(p)">编辑配置</n-button>
            <n-button size="tiny" quaternary type="error" @click="removeProvider(p)">删除</n-button>
          </div>
        </div>
      </div>
    </div>

    <!-- Tab 2: 模型配置 & 多供应商入口 -->
    <div v-else class="page-scroll">
      <div class="model-list">
        <div v-for="m in studio.models" :key="m.id" class="model-row glass-subtle" :class="{ disabled: !m.enabled }">
          <div class="m-main">
            <div class="m-top">
              <b>{{ m.name }}</b>
              <n-tag v-if="m.group" size="tiny" :bordered="false">{{ m.group }}</n-tag>
              <n-tag v-if="m.tag" size="tiny" type="primary" :bordered="false">{{ m.tag }}</n-tag>
              <span class="muted pv-text-xs">{{ m.description }}</span>
            </div>
            <div class="m-caps">
              <span class="cap-pill">{{ m.caps.sizes?.length || 0 }} 种尺寸</span>
              <span v-if="m.caps.customSize" class="cap-pill">自定义尺寸</span>
              <span v-if="m.caps.edit" class="cap-pill">参考图 ≤{{ m.caps.maxRefs || 6 }}</span>
              <span v-if="(m.caps.maxCount || 1) > 1" class="cap-pill">批量 ≤{{ m.caps.maxCount }}</span>
              <span v-if="m.caps.qualities?.length" class="cap-pill">质量档位</span>
              <span v-if="m.caps.formats?.length" class="cap-pill">输出格式</span>
              <span v-if="m.caps.backgrounds?.length" class="cap-pill">背景控制</span>
              <span v-if="m.caps.negativePrompt" class="cap-pill">负面提示词</span>
            </div>
            <div class="m-eps">
              <span class="muted-3 pv-text-xs">供应商入口（按优先级）：</span>
              <n-tag
                v-for="(ep, idx) in m.endpoints"
                :key="ep.id"
                size="small"
                :type="ep.enabled ? 'info' : 'default'"
                :bordered="false"
              >
                #{{ idx + 1 }} {{ studio.providerMap.get(ep.providerId)?.name || ep.providerId }}
                <span v-if="ep.upstreamModel && ep.upstreamModel !== m.name" class="mono"> → {{ ep.upstreamModel }}</span>
              </n-tag>
              <span v-if="!m.endpoints.length" class="pv-warn">未绑定供应商</span>
            </div>
          </div>

          <div class="m-ops">
            <n-switch :value="m.enabled" size="small" @update:value="(v: boolean) => toggleModel(m, v)" />
            <n-button size="tiny" secondary @click="openModelEditor(m)">编辑能力与入口</n-button>
            <n-button size="tiny" quaternary type="error" @click="removeModel(m)">删除</n-button>
          </div>
        </div>
      </div>
    </div>

    <!-- 弹窗：编辑供应商 -->
    <n-modal v-model:show="pvModal" preset="card" :title="pvForm.isNew ? '添加 API 供应商' : `编辑供应商 · ${pvForm.name}`" class="pv-modal-md">
      <n-form label-placement="left" label-width="110" size="small">
        <n-form-item label="接口协议">
          <n-select
            v-model:value="pvForm.type"
            :options="[{ label: 'OpenAI 兼容图像接口', value: 'openai-compatible' }, { label: 'ComfyUI 工作流', value: 'comfyui' }]"
            @update:value="onProviderTypeChange"
          />
        </n-form-item>
        <n-form-item label="显示名称">
          <n-input v-model:value="pvForm.name" placeholder="例如：OpenAI / 中转站" />
        </n-form-item>
        <n-form-item label="Base URL">
          <n-input v-model:value="pvForm.baseUrl" :placeholder="pvForm.type === 'comfyui' ? 'http://127.0.0.1:8188' : 'https://api.openai.com'" />
        </n-form-item>
        <n-form-item label="API 前缀">
          <n-input v-model:value="pvForm.apiPath" :placeholder="pvForm.type === 'comfyui' ? '本地 ComfyUI 留空' : '/v1（虾登为 /draw-api/v1）'" />
        </n-form-item>
        <n-form-item v-if="pvForm.type !== 'comfyui'" label="API Key">
          <n-input
            v-model:value="pvForm.apiKey"
            type="password"
            show-password-on="click"
            :placeholder="pvForm.isNew ? '粘贴 sk-... 密钥' : '留空则保持原密钥不变'"
          />
        </n-form-item>
        <n-form-item label="并发限制">
          <n-input-number v-model:value="pvForm.concurrency" :min="1" :max="20" />
        </n-form-item>
        <n-form-item label="使用全局代理">
          <n-switch v-model:value="pvForm.useProxy" />
        </n-form-item>
        <n-form-item v-if="pvForm.type !== 'comfyui'" label="参考图方式">
          <n-select
            v-model:value="pvForm.editMode"
            :options="[
              { label: '标准 multipart (/images/edits)', value: 'multipart' },
              { label: 'generations 携带 image 字段', value: 'image-field' },
              { label: '不支持参考图', value: 'none' },
            ]"
          />
        </n-form-item>
        <n-form-item v-if="pvForm.type !== 'comfyui'" label="尺寸风格">
          <n-select
            v-model:value="pvForm.sizeStyle"
            :options="[
              { label: '标准像素 (1024x1024)', value: 'pixel' },
              { label: '比例白名单 (1*1 / 16*9 / 2K)', value: 'ratio' },
            ]"
          />
        </n-form-item>
        <n-form-item v-if="pvForm.type !== 'comfyui'" label="探测 / 额度路径">
          <div class="pv-row pv-w-full">
            <n-input v-model:value="pvForm.probePath" placeholder="探测路径（默认 /v1/models）" />
            <n-input v-model:value="pvForm.quotaPath" placeholder="额度路径（可选如 /v1/usage）" />
          </div>
        </n-form-item>
        <n-form-item v-if="pvForm.type !== 'comfyui'" label="账号能力">
          <n-select
            v-model:value="pvForm.account"
            clearable
            placeholder="无（仅 API Key）"
            :options="[
              { label: 'PixelGate（登录 / 余额 / 签到 / 建密钥）', value: 'pixelgate' },
              { label: 'MengMa AI（登录 / 余额 / 签到 / 盲盒）', value: 'mengmaai' },
              { label: 'Lupi（登录 / 积分 / 签到 / 建密钥）', value: 'lupi' },
            ]"
          />
        </n-form-item>
        <n-form-item label="备注">
          <n-input v-model:value="pvForm.note" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
        </n-form-item>
      </n-form>
      <template #footer>
        <div class="pv-row-end">
          <n-button @click="pvModal = false">取消</n-button>
          <n-button type="primary" @click="saveProvider">保存</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：发现模型并勾选导入 -->
    <n-modal v-model:show="discModal" preset="card" :title="`模型发现 · ${discProvider?.name || ''}`" class="pv-modal-md">
      <div class="muted pv-text-xs pv-mb-10">来源：{{ discSource }}</div>
      <div v-if="discError" class="pv-warn pv-mb-10">{{ discError }}</div>
      <n-checkbox-group v-if="discModels.length" v-model:value="discPicked">
        <div class="pv-grid-2 pv-scroll-360">
          <n-checkbox v-for="m in discModels" :key="m" :value="m" :label="m" />
        </div>
      </n-checkbox-group>
      <div v-else-if="!discError" class="muted">接口返回空列表</div>
      <template #footer>
        <div class="pv-row-between">
          <n-button text size="small" @click="discPicked = discModels.slice()">全选</n-button>
          <div class="pv-row">
            <n-button @click="discModal = false">关闭</n-button>
            <n-button type="primary" :disabled="!discPicked.length" @click="importDiscovered">
              导入并绑定所选 ({{ discPicked.length }})
            </n-button>
          </div>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：编辑模型能力与多供应商入口 -->
    <n-modal v-model:show="mModal" preset="card" :title="mForm.id ? `编辑模型 · ${mForm.name}` : '添加模型'" class="pv-modal-lg">
      <div class="pv-stack pv-scroll-70vh">
        <div class="pv-grid-model">
          <n-input v-model:value="mForm.name" size="small" placeholder="模型名称（如 gpt-image-2.5）" />
          <n-input v-model:value="mForm.group" size="small" placeholder="分组" />
          <n-input v-model:value="mForm.tag" size="small" placeholder="标签" />
        </div>
        <n-input v-model:value="mForm.description" size="small" placeholder="简短描述" />

        <n-divider class="pv-divider">支持的参数能力（仅开启项会在创作页展示）</n-divider>
        <div class="caps-edit-grid">
          <n-checkbox v-model:checked="mForm.caps.edit">支持参考图生图</n-checkbox>
          <n-checkbox v-model:checked="mForm.caps.customSize">支持自定义像素宽高</n-checkbox>
          <n-checkbox v-model:checked="mForm.caps.negativePrompt">支持负面提示词</n-checkbox>
          <n-checkbox v-model:checked="mForm.caps.requireRefs">必须添加参考图</n-checkbox>
          <n-checkbox v-model:checked="mForm.caps.seed">支持随机种子</n-checkbox>
          <n-checkbox v-model:checked="mForm.caps.loras">支持 LoRA</n-checkbox>
          <n-checkbox v-model:checked="mForm.hasQuality">支持质量档位 (quality)</n-checkbox>
          <n-checkbox v-model:checked="mForm.hasFormat">支持输出格式 (output_format)</n-checkbox>
          <n-checkbox v-model:checked="mForm.hasBackground">支持背景设置 (background)</n-checkbox>
        </div>
        <div class="pv-row pv-gap-12">
          <span class="pv-text-xs">单次最大张数：</span>
          <n-input-number v-model:value="mForm.caps.maxCount" :min="1" :max="8" size="tiny" class="pv-field-90" />
          <span class="pv-text-xs">最多参考图：</span>
          <n-input-number v-model:value="mForm.caps.maxRefs" :min="1" :max="12" size="tiny" class="pv-field-90" />
        </div>
        <div>
          <div class="muted pv-text-xs pv-mb-4">支持的尺寸列表（每行一个，格式：值,标签,分组，例如 1024x1024,1:1,1K）</div>
          <n-input v-model:value="mForm.sizesText" type="textarea" :autosize="{ minRows: 4, maxRows: 8 }" class="mono" />
        </div>

        <n-divider class="pv-divider">供应商入口（支持多供应商，数字越小优先级越高）</n-divider>
        <div v-for="(ep, idx) in mForm.endpoints" :key="idx" class="ep-edit-row">
          <n-input-number v-model:value="ep.priority" :min="1" :max="99" size="tiny" class="pv-field-74" />
          <n-select
            v-model:value="ep.providerId"
            size="small"
            class="pv-field-170"
            :options="studio.providers.map((p) => ({ label: p.name, value: p.id }))"
          />
          <n-input v-model:value="ep.upstreamModel" size="small" placeholder="上游模型名（留空同模型名）" class="pv-flex-1" />
          <n-switch v-model:value="ep.enabled" size="small" />
          <n-button size="tiny" quaternary type="error" @click="mForm.endpoints.splice(idx, 1)">×</n-button>
        </div>
        <n-button size="tiny" dashed @click="addEndpointRow">+ 添加一个供应商入口</n-button>
      </div>

      <template #footer>
        <div class="pv-row-end">
          <n-button @click="mModal = false">取消</n-button>
          <n-button type="primary" @click="saveModel">保存模型</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：全局代理设置 -->
    <n-modal v-model:show="showProxyModal" preset="card" title="全局本地 HTTP 代理" class="pv-modal-sm">
      <div class="pv-stack">
        <div class="pv-row-between">
          <span>启用本地代理</span>
          <n-switch v-model:value="proxyForm.enabled" />
        </div>
        <n-input v-model:value="proxyForm.url" placeholder="例如 http://127.0.0.1:7890" />
        <div class="muted pv-text-xs">
          已自动从老项目 proxy.txt 迁移。仅支持 HTTP 代理（如 Clash / Mihomo / v2rayN 的 HTTP 端口）。每个供应商也可单独关闭代理走直连。
        </div>
      </div>
      <template #footer>
        <div class="pv-row-end">
          <n-button @click="showProxyModal = false">取消</n-button>
          <n-button type="primary" @click="saveProxy">保存</n-button>
        </div>
      </template>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useDialog, useMessage } from 'naive-ui';
import { Plug, Globe, Plus } from 'lucide-vue-next';
import { get, post, put, patch, del } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { Model, Provider, SizeOption } from '@/types';

const studio = useStudioStore();
const msg = useMessage();
const dialog = useDialog();

const tab = ref('providers');
const testing = reactive<Record<string, boolean>>({});
const testResults = reactive<Record<string, any>>({});
const discovering = reactive<Record<string, boolean>>({});
const quotaResults = reactive<Record<string, string>>({});

// 统一账号型通道状态（PixelGate / MengMa AI / Lupi）
const accState = reactive<Record<string, any>>({});
const accForms = reactive<Record<string, { mode: 'linuxdo' | 'password' | 'credential'; username: string; password: string; credential: string }>>({});
const accLoginBusy = reactive<Record<string, boolean>>({});
const accOAuthBusy = reactive<Record<string, boolean>>({});
const accRefreshing = reactive<Record<string, boolean>>({});
const accCheckinBusy = reactive<Record<string, boolean>>({});
const accDrawBusy = reactive<Record<string, boolean>>({});

function accountDriverOf(p: Provider): 'pixelgate' | 'mengmaai' | 'lupi' | null {
  if (isComfy(p)) return null;
  const acc = (p.options?.account || '').toLowerCase();
  if (acc === 'pixelgate' || acc === 'mengmaai' || acc === 'lupi') return acc;
  const host = (p.baseUrl || '').toLowerCase();
  if (host.includes('mengmaai.pro')) return 'mengmaai';
  if (host.includes('image.mlgb7.com')) return 'lupi';
  return null;
}

function getLoginForm(pid: string) {
  if (!accForms[pid]) {
    const prov = studio.providers.find((x) => x.id === pid);
    const driver = prov ? accountDriverOf(prov) : null;
    // MengMa AI 和 Lupi 默认展示「Linux DO 一键登录」，PixelGate 默认密码登录
    accForms[pid] = { mode: driver === 'pixelgate' ? 'password' : 'linuxdo', username: '', password: '', credential: '' };
  }
  return accForms[pid];
}

function setLoginMode(pid: string, mode: 'linuxdo' | 'password' | 'credential') {
  getLoginForm(pid).mode = mode;
}

function formatAccountBalance(acc: any): string {
  if (!acc || acc.balance === undefined || acc.balance === null) return '-';
  const num = Number(acc.balance);
  if (Number.isNaN(num)) return '-';
  if (acc.currencyPrefix) return `${acc.currencyPrefix}${num.toFixed(2)}`;
  return `${Number.isInteger(num) ? num : Number(num.toFixed(2))} ${acc.unit || ''}`.trim();
}

// 代理设置
const showProxyModal = ref(false);
const proxyForm = reactive({ url: studio.proxy.url, enabled: studio.proxy.enabled });

// 供应商编辑弹窗
const pvModal = ref(false);
const pvForm = reactive({
  type: 'openai-compatible' as 'openai-compatible' | 'comfyui',
  isNew: true,
  id: '',
  name: '',
  baseUrl: '',
  apiPath: '/v1',
  apiKey: '',
  concurrency: 2,
  useProxy: true,
  editMode: 'multipart' as 'multipart' | 'image-field' | 'none',
  sizeStyle: 'pixel' as 'pixel' | 'ratio',
  probePath: '',
  quotaPath: '',
  account: null as string | null,
  note: '',
});

// 模型发现弹窗
const discModal = ref(false);
const discProvider = ref<Provider | null>(null);
const discSource = ref('');
const discError = ref('');
const discModels = ref<string[]>([]);
const discPicked = ref<string[]>([]);

// 模型编辑弹窗
const mModal = ref(false);
const mForm = reactive({
  id: '',
  name: '',
  group: '',
  tag: '',
  description: '',
  hasQuality: true,
  hasFormat: true,
  hasBackground: false,
  sizesText: '',
  caps: { edit: true, customSize: false, negativePrompt: false, requireRefs: false, seed: false, loras: false, maxCount: 4, maxRefs: 6 },
  endpoints: [] as { providerId: string; upstreamModel: string; priority: number; enabled: boolean }[],
});

function modelCountFor(pid: string) {
  return studio.models.filter((m) => m.endpoints.some((e) => e.providerId === pid)).length;
}

function isComfy(p: Provider) { return p.options.type === 'comfyui'; }

function onProviderTypeChange(type: 'openai-compatible' | 'comfyui') {
  if (type === 'comfyui') {
    if (!pvForm.baseUrl || pvForm.baseUrl === 'https://api.openai.com') pvForm.baseUrl = 'http://127.0.0.1:8188';
    pvForm.apiPath = '';
    pvForm.concurrency = 1;
    pvForm.useProxy = false;
    pvForm.account = null;
  } else if (!pvForm.apiPath) pvForm.apiPath = '/v1';
}

async function toggleProvider(p: Provider, enabled: boolean) {
  await patch(`/api/providers/${p.id}`, { enabled });
  await studio.refreshProviders();
}

function openProviderEditor(p?: Provider) {
  if (p) {
    Object.assign(pvForm, {
      isNew: false,
      type: p.options.type || 'openai-compatible',
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      apiPath: p.apiPath,
      apiKey: '',
      concurrency: p.concurrency,
      useProxy: p.useProxy,
      editMode: p.options.editMode || 'multipart',
      sizeStyle: p.options.sizeStyle || 'pixel',
      probePath: p.options.probePath || '',
      quotaPath: p.options.quotaPath || '',
      account: p.options.account || null,
      note: p.note || '',
    });
  } else {
    Object.assign(pvForm, {
      isNew: true, type: 'openai-compatible', id: '', name: '', baseUrl: '', apiPath: '/v1', apiKey: '',
      concurrency: 2, useProxy: true, editMode: 'multipart', sizeStyle: 'pixel',
      probePath: '', quotaPath: '', account: null, note: '',
    });
  }
  pvModal.value = true;
}

async function saveProvider() {
  if (!pvForm.name.trim() || !pvForm.baseUrl.trim()) return msg.warning('请填写名称与 Base URL');
  const payload = {
    name: pvForm.name.trim(),
    baseUrl: pvForm.baseUrl.trim(),
    apiPath: pvForm.apiPath.trim(),
    apiKey: pvForm.apiKey,
    concurrency: pvForm.concurrency,
    useProxy: pvForm.useProxy,
    note: pvForm.note,
    options: {
      ...(studio.providers.find((p) => p.id === pvForm.id)?.options || {}),
      type: pvForm.type,
      editMode: pvForm.editMode,
      sizeStyle: pvForm.sizeStyle,
      probePath: pvForm.probePath.trim() || undefined,
      quotaPath: pvForm.quotaPath.trim() || undefined,
      account: pvForm.type === 'comfyui' ? undefined : pvForm.account || undefined,
    },
  };
  if (pvForm.isNew) await post('/api/providers', payload);
  else await patch(`/api/providers/${pvForm.id}`, payload);
  pvModal.value = false;
  await studio.refreshProviders();
  msg.success('供应商配置已保存');
}

function removeProvider(p: Provider) {
  dialog.warning({
    title: `删除供应商「${p.name}」？`,
    content: '该供应商下绑定的模型入口也会一并移除（不会影响已有图片）。',
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await del(`/api/providers/${p.id}`);
      await studio.refreshProviders();
      await studio.refreshModels();
    },
  });
}

async function runTest(p: Provider) {
  testing[p.id] = true;
  try {
    testResults[p.id] = await post(`/api/providers/${p.id}/test`);
  } catch (err: any) {
    testResults[p.id] = { ok: false, status: 0, latency: 0, message: err.message };
  } finally {
    testing[p.id] = false;
  }
}

async function runDiscover(p: Provider) {
  discovering[p.id] = true;
  try {
    const r = await post(`/api/providers/${p.id}/discover`);
    discProvider.value = p;
    discSource.value = r.source || '';
    discError.value = r.error || '';
    discModels.value = r.models || [];
    discPicked.value = (r.models || []).filter((id: string) => /image|draw|flux|dall|seedream|qwen/i.test(id));
    discModal.value = true;
  } catch (err: any) {
    msg.error(err.message || '模型发现失败');
  } finally {
    discovering[p.id] = false;
  }
}

async function importDiscovered() {
  if (!discProvider.value || !discPicked.value.length) return;
  const r = await post(`/api/providers/${discProvider.value.id}/import-models`, { models: discPicked.value });
  discModal.value = false;
  await studio.refreshModels();
  msg.success(`新建 ${r.created} 个模型，新增 ${r.bound} 条入口绑定`);
}

function formatQuotaPayload(r: any): string {
  if (r.account && r.balance !== undefined) {
    const bal = formatAccountBalance(r);
    if (r.driver === 'pixelgate') {
      return `余额 ${bal}（充值 ${r.detail?.recharge ?? 0} / 赠额 ${r.detail?.gift ?? 0}）`;
    }
    const parts: string[] = [];
    if (r.checkedInToday !== undefined) parts.push(r.checkedInToday ? '今日已签到' : '今日未签到');
    if (r.streakDays) parts.push(`连签 ${r.streakDays} 天`);
    if (r.chances) parts.push(`盲盒 ${r.chances} 次`);
    return `余额 ${bal}${parts.length ? `（${parts.join(' · ')}）` : ''}`;
  }
  if (r.summary) return r.summary;
  if (r.balance !== undefined) {
    const bal = formatAccountBalance(r);
    return `余额 ${bal}`;
  }
  if (r.text) return r.text;
  return '该供应商未提供额度查询接口';
}

async function runQuota(p: Provider, silent = false) {
  try {
    const r = await get(`/api/providers/${p.id}/quota`);
    quotaResults[p.id] = formatQuotaPayload(r);
  } catch (err: any) {
    if (!silent) quotaResults[p.id] = `查询失败：${err.message}`;
  }
}

/* 统一账号型通道操作（PixelGate / MengMa AI / Lupi） */
async function refreshAccount(p: Provider) {
  accRefreshing[p.id] = true;
  try {
    const session = await get(`/api/providers/${p.id}/account/session`);
    accState[p.id] = session;
    if (session?.loggedIn) {
      const acc = await get(`/api/providers/${p.id}/account/account`).catch(() => null);
      if (acc) {
        accState[p.id].account = acc;
        if (acc.user) accState[p.id].user = acc.user;
        quotaResults[p.id] = formatQuotaPayload({ ...acc, account: true });
      }
    } else if (p.options.quotaPath && p.hasKey) {
      // 未登录账号但配置了 API Key 余额接口（如 mengmaai /v1/usage）时，自动展示格式化余额
      await runQuota(p, true);
    }
  } catch { /* ignore */ } finally {
    accRefreshing[p.id] = false;
  }
}

async function accountLogin(p: Provider) {
  const form = getLoginForm(p.id);
  accLoginBusy[p.id] = true;
  try {
    const payload = form.mode === 'credential'
      ? { credential: form.credential }
      : { username: form.username, email: form.username, password: form.password };
    await post(`/api/providers/${p.id}/account/login`, payload);
    form.password = '';
    form.credential = '';
    await refreshAccount(p);
    msg.success(`${p.name} 登录成功`);
  } catch (err: any) {
    msg.error(err.message || '登录失败');
  } finally {
    accLoginBusy[p.id] = false;
  }
}

async function accountLinuxDoLogin(p: Provider) {
  accOAuthBusy[p.id] = true;
  try {
    await post(`/api/providers/${p.id}/account/oauth-linuxdo`);
    await refreshAccount(p);
    msg.success(`${p.name} Linux DO 登录成功`);
  } catch (err: any) {
    const text = err?.message || 'Linux DO 登录未完成';
    if (text.includes('取消') || text.includes('已关闭')) msg.info(text);
    else msg.error(text);
  } finally {
    accOAuthBusy[p.id] = false;
  }
}

async function cancelLinuxDoLogin(p: Provider) {
  await post(`/api/providers/${p.id}/account/oauth-cancel`).catch(() => null);
}

async function accountLogout(p: Provider) {
  await post(`/api/providers/${p.id}/account/logout`);
  delete quotaResults[p.id];
  await refreshAccount(p);
  msg.info(`已退出 ${p.name} 账号`);
}

async function accountCheckin(p: Provider) {
  accCheckinBusy[p.id] = true;
  try {
    const r = await post(`/api/providers/${p.id}/account/checkin`);
    msg.success(r.message || '签到成功');
    await refreshAccount(p);
  } catch (err: any) {
    msg.warning(err.message || '签到失败');
  } finally {
    accCheckinBusy[p.id] = false;
  }
}

async function mengmaDraw(p: Provider) {
  accDrawBusy[p.id] = true;
  try {
    const r = await post(`/api/providers/${p.id}/account/draw`);
    msg.success(r.message || '盲盒已开启');
    await refreshAccount(p);
  } catch (err: any) {
    msg.warning(err.message || '开盒失败');
  } finally {
    accDrawBusy[p.id] = false;
  }
}

async function accountCreateKey(p: Provider) {
  try {
    const r = await post(`/api/providers/${p.id}/account/keys`, { name: 'lumina-studio' });
    await studio.refreshProviders();
    msg.success(`已新建并启用密钥（尾号 ${r.keyTail}）`);
  } catch (err: any) {
    msg.error(err.message || '新建密钥失败');
  }
}

/* 模型编辑 */
function openModelEditor(m?: Model) {
  if (m) {
    mForm.id = m.id;
    mForm.name = m.name;
    mForm.group = m.group;
    mForm.tag = m.tag;
    mForm.description = m.description;
    mForm.hasQuality = Boolean(m.caps.qualities?.length);
    mForm.hasFormat = Boolean(m.caps.formats?.length);
    mForm.hasBackground = Boolean(m.caps.backgrounds?.length);
    mForm.caps = {
      edit: Boolean(m.caps.edit),
      customSize: Boolean(m.caps.customSize),
      negativePrompt: Boolean(m.caps.negativePrompt),
      requireRefs: Boolean(m.caps.requireRefs),
      seed: Boolean(m.caps.seed),
      loras: Boolean(m.caps.loras),
      maxCount: m.caps.maxCount || 1,
      maxRefs: m.caps.maxRefs || 4,
    };
    mForm.sizesText = (m.caps.sizes || []).map((s) => `${s.value},${s.label},${s.group || '默认'}`).join('\n');
    mForm.endpoints = m.endpoints.map((e) => ({
      providerId: e.providerId,
      upstreamModel: e.upstreamModel,
      priority: e.priority,
      enabled: e.enabled,
    }));
  } else {
    mForm.id = '';
    mForm.name = '';
    mForm.group = '自定义';
    mForm.tag = '';
    mForm.description = '';
    mForm.hasQuality = true;
    mForm.hasFormat = true;
    mForm.hasBackground = false;
    mForm.caps = { edit: true, customSize: false, negativePrompt: false, requireRefs: false, seed: false, loras: false, maxCount: 4, maxRefs: 4 };
    mForm.sizesText = '1024x1024,1:1,常用\n1280x720,16:9,常用\n720x1280,9:16,常用';
    mForm.endpoints = studio.providers[0]
      ? [{ providerId: studio.providers[0].id, upstreamModel: '', priority: 1, enabled: true }]
      : [];
  }
  mModal.value = true;
}

function addEndpointRow() {
  mForm.endpoints.push({
    providerId: studio.providers[0]?.id || '',
    upstreamModel: mForm.name,
    priority: mForm.endpoints.length + 1,
    enabled: true,
  });
}

function parseSizesText(raw: string): SizeOption[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [value, label, group] = line.split(',').map((s) => s.trim());
      const m = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec(value || '');
      return {
        value: value || '1024x1024',
        label: label || value || '1:1',
        group: group || '常用',
        w: m ? Number(m[1]) : 0,
        h: m ? Number(m[2]) : 0,
      };
    });
}

async function saveModel() {
  if (!mForm.name.trim()) return msg.warning('请填写模型名称');
  const payload = {
    name: mForm.name.trim(),
    group: mForm.group.trim() || '自定义',
    tag: mForm.tag.trim(),
    description: mForm.description.trim(),
    caps: {
      ...(studio.models.find((m) => m.id === mForm.id)?.caps || {}),
      sizes: parseSizesText(mForm.sizesText),
      customSize: mForm.caps.customSize,
      qualities: mForm.hasQuality ? ['auto', 'low', 'medium', 'high'] : [],
      formats: mForm.hasFormat ? ['auto', 'png', 'jpeg', 'webp'] : [],
      backgrounds: mForm.hasBackground ? ['auto', 'opaque', 'transparent'] : [],
      maxCount: mForm.caps.maxCount,
      edit: mForm.caps.edit,
      maxRefs: mForm.caps.maxRefs,
      negativePrompt: mForm.caps.negativePrompt,
      requireRefs: mForm.caps.requireRefs,
      seed: mForm.caps.seed,
      loras: mForm.caps.loras,
    },
    endpoints: mForm.endpoints.filter((e) => e.providerId),
  };
  if (mForm.id) await patch(`/api/models/${mForm.id}`, payload);
  else await post('/api/models', payload);
  mModal.value = false;
  await studio.refreshModels();
  msg.success('模型配置已保存');
}

async function toggleModel(m: Model, enabled: boolean) {
  await patch(`/api/models/${m.id}`, { enabled });
  await studio.refreshModels();
}

function removeModel(m: Model) {
  dialog.warning({
    title: `删除模型「${m.name}」？`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await del(`/api/models/${m.id}`);
      await studio.refreshModels();
    },
  });
}

async function saveProxy() {
  try {
    const r = await put('/api/settings/proxy', { value: { url: proxyForm.url.trim(), enabled: proxyForm.enabled } });
    studio.proxy = r.value;
    showProxyModal.value = false;
    msg.success('全局代理设置已更新');
  } catch (err: any) {
    msg.error(err.message || '代理地址无效');
  }
}

onMounted(() => {
  proxyForm.url = studio.proxy.url;
  proxyForm.enabled = studio.proxy.enabled;
  for (const p of studio.providers) {
    if (accountDriverOf(p)) refreshAccount(p);
  }
});
</script>

<style scoped>
.pv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
  gap: 12px;
}

.pv-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pv-card.disabled, .model-row.disabled {
  opacity: 0.6;
}

.pv-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.pv-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
}

.pv-url {
  font-size: 12px;
  margin-top: 2px;
}

.pv-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--pc-text-2);
}

.pv-note {
  font-size: 12px;
  line-height: 1.5;
}

.pv-feedback {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.pv-feedback.ok { background: rgba(16, 185, 129, 0.14); color: #34d399; }
.pv-feedback.err { background: rgba(244, 63, 94, 0.14); color: #fb7185; }
.pv-feedback.info { background: rgba(var(--pc-primary-rgb), 0.12); color: var(--pc-text); }

.pg-box {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--pc-border);
  background: rgba(var(--pc-primary-rgb), 0.06);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pg-head, .pg-user, .pg-login {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.pv-ops {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--pc-border);
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.model-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.model-row {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.m-main {
  flex: 1;
  min-width: 280px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.m-top, .m-caps, .m-eps, .m-ops {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cap-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--pc-surface);
  border: 1px solid var(--pc-border);
  color: var(--pc-text-2);
}

.caps-edit-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.ep-edit-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ---------------------------------------------------------------
 * 表单/弹窗内部的小工具类：替代原先散落的内联 style，便于主题化
 * --------------------------------------------------------------- */
.pv-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pv-row.pv-gap-6 { gap: 6px; }
.pv-row.pv-gap-12 { gap: 12px; }

.pv-row-end {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.pv-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.pv-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pv-scroll-70vh {
  max-height: 70vh;
  overflow-y: auto;
  padding-right: 4px;
}

.pv-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.pv-scroll-360 {
  max-height: 360px;
  overflow-y: auto;
}

.pv-grid-model {
  display: grid;
  grid-template-columns: 1fr 120px 100px;
  gap: 8px;
}

.pv-text-xs { font-size: 12px; }
.pv-text-xs.pv-mb-10 { margin-bottom: 10px; }
.pv-text-xs.pv-mb-4 { margin-bottom: 4px; }
.pv-mb-10 { margin-bottom: 10px; }

.pv-primary { color: var(--pc-primary); }
.pv-warn { color: #fb7185; font-size: 12px; }

.pv-w-full { width: 100%; }
.pv-flex-1 { flex: 1; }

.pv-field-74 { width: 74px; }
.pv-field-90 { width: 90px; }
.pv-field-130 { width: 130px; }
.pv-field-140 { width: 140px; }
.pv-field-170 { width: 170px; }

/* 弹窗宽度见文件末的全局样式块：组件经 Teleport 渲染，拿不到 scoped 属性 */

.pv-divider { margin: 4px 0; }
</style>

<style>
/* 弹窗经 Teleport 渲染到 body，元素没有 scoped 属性，宽度类只能全局声明；
   .n-modal 前缀用于压过 naive-ui 的 .n-card.n-modal 宽度 */
.n-modal.pv-modal-sm { width: 460px; max-width: calc(100vw - 32px); }
.n-modal.pv-modal-md { width: 580px; max-width: calc(100vw - 32px); }
.n-modal.pv-modal-lg { width: 680px; max-width: calc(100vw - 32px); }
</style>

