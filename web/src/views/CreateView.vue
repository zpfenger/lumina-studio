<template>
  <div class="create-shell">
    <!-- 顶部一体化创作窗口：参考图 + 提示词 + 紧凑参数栏 + 醒目生成按钮 -->
    <section
      class="composer-box glass-panel"
      :class="{ dragging }"
      @paste="onPaste"
      @dragover.prevent="onComposerDragOver"
      @dragleave="onComposerDragLeave"
      @drop.prevent="onDrop"
    >
      <!-- 内嵌参考图条（仅当模型支持参考图时显示，支持点击查看大图与拖拽排序） -->
      <div class="composer-top">
        <div v-if="referenceCaps.canUseRefs || refs.length" class="ref-inline-bar">
          <div
            v-for="(r, idx) in refs"
            :key="`${r.url}-${idx}`"
            class="ref-pill"
            :class="{
              'drag-src': draggingRefIdx === idx,
              'drag-over': dragOverRefIdx === idx && draggingRefIdx !== null && draggingRefIdx !== idx,
            }"
            draggable="true"
            :title="refs.length > 1 ? `${r.name || '参考图'}（点击查看大图，拖拽可调整顺序）` : `${r.name || '参考图'}（点击查看大图）`"
            @click="openRefPreview(idx)"
            @dragstart="onRefDragStart(idx, $event)"
            @dragenter.prevent="onRefDragEnter(idx)"
            @dragover.prevent
            @drop.stop.prevent="onRefDrop(idx)"
            @dragend="onRefDragEnd"
          >
            <img :src="r.url" :alt="r.name || 'ref'" draggable="false" />
            <span v-if="refs.length > 1" class="ref-order-tag">{{ idx + 1 }}</span>
            <button class="ref-pill-del" :title="isGalleryRef(r) ? '移除参考图' : '删除参考图'" @click.stop="removeRef(idx, r)">×</button>
          </div>

          <button
            v-if="referenceCaps.canUseRefs && refs.length < referenceCaps.maxRefs"
            type="button"
            class="ref-trigger"
            @click="refInput?.click()"
          >
            <ImagePlus :size="14" />
            <span>{{ refs.length ? `添加参考图 (${refs.length}/${referenceCaps.maxRefs})` : '添加参考图 / 拖入或粘贴' }}</span>
          </button>
          <button
            v-if="referenceCaps.canUseRefs && refs.length < referenceCaps.maxRefs"
            type="button"
            class="ref-trigger subtle"
            @click="showPicker = true"
          >
            <Images :size="14" />
            <span>选择参考图</span>
          </button>
          <button v-if="refs.length" type="button" class="ref-clear" @click="refs = []">清空</button>
          <input ref="refInput" type="file" accept="image/*" multiple hidden @change="onFileSelect" />
        </div>

        <!-- 模板 / 预设 / 灵感：与参考图能力无关，任何模型都保留入口 -->
        <div class="ref-right-tools" :class="{ 'no-refs': !referenceCaps.canUseRefs }">
          <n-button text size="tiny" @click="openTemplatePicker">
            <template #icon><BookMarked :size="13" /></template>提示词模板
          </n-button>
          <n-dropdown :options="presetDropdownOptions" trigger="click" @select="onPresetSelect">
            <n-button text size="tiny">
              <template #icon><SlidersHorizontal :size="13" /></template>预设
            </n-button>
          </n-dropdown>
          <n-button text size="tiny" :disabled="!prompt.trim()" title="把当前提示词存成模板，下次一键套用" @click="openSaveTpl">
            <template #icon><BookmarkPlus :size="13" /></template>存为模板
          </n-button>
          <n-button text size="tiny" :loading="ideaLoading" :disabled="optimizing || ideaLoading" title="随机填入提示词模板" @click="fillIdea">灵感</n-button>
          <n-button text size="tiny" :class="{ 'tool-active': assistantInlineOpen }" @click="openAssistant('generate')">AI 生成提示词</n-button>
        </div>
      </div>

      <!-- 主提示词输入区 -->
      <div class="prompt-area">
        <textarea
          ref="promptEl"
          v-model="prompt"
          class="prompt-input"
          rows="2"
          placeholder="描述你想生成的画面…（Ctrl + Enter 生成）"
          @input="autoGrowPrompt"
          @keydown.ctrl.enter.prevent="submit"
          @keydown.meta.enter.prevent="submit"
        />
        <button v-if="prompt" class="clear-prompt-btn" title="清空提示词" @click="prompt = ''">
          <X :size="14" />
        </button>
        <div class="prompt-assistant-actions">
          <button v-if="lastOptimized && prompt === lastOptimized.after" type="button" class="prompt-undo-btn" @click="undoOptimize">撤销优化</button>
          <button
            type="button"
            class="prompt-inspire-btn"
            :class="{ 'is-busy': optimizing || ideaLoading }"
            :disabled="!prompt.trim() || optimizing || ideaLoading"
            :title="optimizing ? '优化中…' : '优化提示词'"
            aria-label="优化提示词"
            @click="runOptimize"
          >
            <Sparkles :size="15" />
            <span>{{ optimizing ? '优化中…' : '优化提示词' }}</span>
          </button>
        </div>
      </div>
      <div v-if="pendingPromptEdit" class="prompt-result-status" role="status">
        <span>输入已修改，{{ pendingPromptEdit.kind === 'optimize' ? '优化结果' : '模板灵感' }}已保留。</span>
        <n-button size="tiny" text @click="applyPendingPromptEdit">应用结果</n-button>
        <n-button size="tiny" text @click="copyPendingPromptEdit">复制</n-button>
        <button type="button" aria-label="关闭提示词结果提示" @click="pendingPromptEdit = null"><X :size="12" /></button>
      </div>
      <div v-else-if="promptEditError" class="prompt-result-status creation-channel-error" role="alert"><span>{{ promptEditError }}</span><n-button size="tiny" text :disabled="optimizing || ideaLoading" @click="lastPromptAction === 'optimize' ? runOptimize() : fillIdea()">重试</n-button></div>

      <!-- AI 生成提示词：直接在输入区下方填写并应用 -->
      <div v-show="assistantInlineOpen" class="composer-assistant">
        <PromptAssistantPanel
          embedded
          :show="assistantInlineOpen"
          operation="generate"
          :text="prompt"
          @update:show="assistantInlineOpen = $event"
          @apply="applyAssistant"
        />
      </div>

      <!-- 负面提示词（仅模型支持时出现） -->
      <div v-if="referenceCaps.canUseNegative" class="neg-row">
        <span class="neg-label">负面</span>
        <input
          v-model="negativePrompt"
          class="neg-input"
          placeholder="不希望出现的元素（可选）…"
        />
      </div>

      <!-- 底部紧凑控制栏 + 最醒目的「立即生成」按钮 -->
      <div class="toolbar">
        <div class="toolbar-controls">
          <!-- 模型选择器（按供应商分组，无需单独选供应商） -->
          <n-select
            v-model:value="selectedEntry"
            :options="providerGroupedModelOptions"
            filterable
            size="small"
            placeholder="选择供应商与模型"
            class="model-select"
            :consistent-menu-width="false"
          />

          <template v-if="isComfyProvider">
            <label class="comfy-resolution-control">
              <span>宽高比</span>
              <n-select v-model:value="aspectRatio" :options="COMFY_ASPECT_RATIO_OPTIONS" size="small" style="width: 100px" />
            </label>
            <label class="comfy-resolution-control">
              <span>百万像素</span>
              <n-input-number v-model:value="megapixels" :min="0.1" :max="16" :step="0.01" :precision="2" size="small" style="width: 110px" placeholder="MP" />
            </label>
          </template>

          <!-- 尺寸与比例：收进紧凑 Popover，彻底释放屏幕空间 -->
          <n-popover
            v-if="!isComfyProvider && sizeGroups.length"
            v-model:show="sizePopover"
            trigger="click"
            placement="bottom-start"
            :style="{ padding: '12px', maxWidth: '420px' }"
          >
            <template #trigger>
              <button type="button" class="pill-control">
                <span class="mini-ratio" :style="ratioBoxStyle(activeSizeOption)" :class="{ dashed: !activeSizeOption?.w }" />
                <span class="pill-main">{{ activeSizeLabel }}</span>
                <span v-if="resolvedSize !== 'workflow'" class="pill-sub mono">{{ resolvedSize }}</span>
                <ChevronDown :size="13" class="muted-3" />
              </button>
            </template>

            <div class="size-pop">
              <div v-for="grp in sizeGroups" :key="grp.name" class="size-grp">
                <div v-if="sizeGroups.length > 1" class="size-grp-title">{{ grp.name }}</div>
                <div class="size-pop-grid">
                  <button
                    v-for="s in grp.items"
                    :key="s.value"
                    type="button"
                    class="size-tile"
                    :class="{ active: !useCustomSize && size === s.value }"
                    @click="pickSize(s.value)"
                  >
                    <span class="mini-ratio" :style="ratioBoxStyle(s)" :class="{ dashed: !s.w || !s.h }" />
                    <span class="tile-label">{{ s.label }}</span>
                    <span v-if="s.value !== 'workflow'" class="tile-val mono">{{ s.value }}</span>
                  </button>
                </div>
              </div>
              <div v-if="caps.customSize" class="custom-size-row">
                <n-checkbox v-model:checked="useCustomSize" size="small">自定义像素</n-checkbox>
                <template v-if="useCustomSize">
                  <n-input-number v-model:value="customW" :min="64" :max="4096" :step="64" size="tiny" style="width:88px" />
                  <span class="muted">×</span>
                  <n-input-number v-model:value="customH" :min="64" :max="4096" :step="64" size="tiny" style="width:88px" />
                </template>
              </div>
            </div>
          </n-popover>

          <!-- 生成张数（仅 maxCount > 1 时显示） -->
          <n-select
            v-if="(caps.maxCount || 1) > 1"
            v-model:value="count"
            size="small"
            style="width: 78px"
            :options="countOptions.map((n) => ({ label: `${n} 张`, value: n }))"
          />

          <!-- 质量（仅支持时显示） -->
          <n-select
            v-if="caps.qualities && caps.qualities.length"
            v-model:value="quality"
            size="small"
            style="width: 108px"
            :options="caps.qualities.map((v) => ({ label: `质量: ${qualityLabel(v)}`, value: v }))"
          />

          <!-- 格式（仅支持时显示） -->
          <n-select
            v-if="caps.formats && caps.formats.length"
            v-model:value="format"
            size="small"
            style="width: 108px"
            :options="caps.formats.map((v) => ({ label: v === 'auto' ? '格式: 自动' : v.toUpperCase(), value: v }))"
          />

          <!-- 背景（仅支持时显示） -->
          <n-select
            v-if="caps.backgrounds && caps.backgrounds.length"
            v-model:value="background"
            size="small"
            style="width: 108px"
            :options="caps.backgrounds.map((v) => ({ label: `背景: ${bgLabel(v)}`, value: v }))"
          />

          <!-- 归类项目 -->
          <n-select
            v-model:value="projectId"
            size="small"
            clearable
            placeholder="项目"
            style="width: 104px"
            :options="projectOptions"
          />
        </div>

        <div class="toolbar-submit">
          <n-button size="small" secondary @click="showChannels = true">渠道设置{{ generationChannels.length > 1 ? ` (${generationChannels.length})` : '' }}</n-button>
          <button
            type="button"
            class="gen-primary-btn"
            :disabled="submitting"
            @click="submit"
          >
            <Sparkles :size="16" />
            <span>{{ submitting ? '提交中…' : `生成图像 (${plannedImages})` }}</span>
          </button>
        </div>
      </div>
      <div v-if="caps.seed || caps.loras || isComfyProvider" class="comfy-controls" :class="{ 'comfy-controls-comfy': isComfyProvider }">
        <div v-if="isComfyProvider" class="comfy-assets">
          <label class="comfy-asset-field">
            <span>模型</span>
            <n-select v-model:value="unetName" :options="unetOptions" :loading="lorasLoading" filterable clearable size="small" placeholder="工作流默认模型" :consistent-menu-width="false" />
          </label>
          <label class="comfy-asset-field">
            <span>CLIP</span>
            <n-select v-model:value="clipName" :options="clipOptions" :loading="lorasLoading" filterable clearable size="small" placeholder="工作流默认 CLIP" :consistent-menu-width="false" />
          </label>
        </div>
        <div v-if="isComfyProvider" class="comfy-sampling">
          <div class="comfy-sampling-heading">
            <span>采样参数</span>
            <n-button size="tiny" text :disabled="!hasSamplingOverrides" @click="resetSamplingParams">恢复默认</n-button>
          </div>
          <div class="comfy-sampling-row">
            <label class="comfy-sampling-field">
              <span>步数</span>
              <n-input-number v-model:value="steps" :min="1" :max="100" :precision="0" size="small" :show-button="false" :placeholder="samplingPlaceholder('steps')" />
            </label>
            <label class="comfy-sampling-field">
              <span>CFG</span>
              <n-input-number v-model:value="cfg" :min="0" :max="30" :step="0.1" size="small" :show-button="false" :placeholder="samplingPlaceholder('cfg')" />
            </label>
            <label class="comfy-sampling-field comfy-sampling-select">
              <span>采样器</span>
              <n-select v-model:value="sampler" :options="samplerOptions" filterable tag clearable size="small" :placeholder="samplingPlaceholder('sampler')" :consistent-menu-width="false" />
            </label>
            <label class="comfy-sampling-field comfy-sampling-select">
              <span>调度器</span>
              <n-select v-model:value="scheduler" :options="schedulerOptions" filterable tag clearable size="small" :placeholder="samplingPlaceholder('scheduler')" :consistent-menu-width="false" />
            </label>
            <label class="comfy-sampling-field">
              <span>降噪</span>
              <n-input-number v-model:value="denoise" :min="0.01" :max="1" :step="0.05" :precision="2" size="small" :show-button="false" :placeholder="samplingPlaceholder('denoise')" />
            </label>
          </div>
        </div>
        <label v-if="caps.seed" class="comfy-seed">
          <span>种子</span>
          <n-input-number v-model:value="seed" :min="0" :max="Number.MAX_SAFE_INTEGER" :precision="0" size="small" placeholder="随机（留空）" :show-button="false" />
        </label>
        <div v-if="caps.loras" class="comfy-loras">
          <div class="comfy-lora-heading">
            <span>LoRA</span>
            <n-button size="tiny" secondary :disabled="loras.length >= 3" @click="loras.push({ name: '', strength: 1 })">添加 LoRA</n-button>
            <n-button size="tiny" text :loading="lorasLoading" @click="loadLoras">刷新列表</n-button>
          </div>
          <div v-for="(lora, idx) in loras" :key="idx" class="comfy-lora-row">
            <n-select v-model:value="lora.name" :options="loraOptions" :loading="lorasLoading" filterable size="small" placeholder="选择适配当前底模的 LoRA" :consistent-menu-width="false" />
            <n-input-number v-model:value="lora.strength" :min="-2" :max="2" :step="0.1" size="small" placeholder="强度" />
            <n-button size="tiny" quaternary type="error" @click="loras.splice(idx, 1)">移除</n-button>
          </div>
          <span v-if="lorasError" class="comfy-lora-error">{{ lorasError }}</span>
          <span v-else-if="!lorasLoading && !loraFiles.length" class="muted-3">当前没有可用的 LoRA 文件</span>
          <span v-else-if="loras.length" class="muted-3">仅使用适配当前底模的 LoRA，强度和触发词按模型说明设置。</span>
        </div>
      </div>
      <div v-if="referenceCaps.requiresRefs && !refs.length" class="muted">当前模型需要至少一张参考图</div>
      <p v-for="error in channelErrors" :key="error" class="creation-channel-error" role="alert">{{ error }}</p>
    </section>

    <!-- 下方大视野：实时生成流 + 最近本地作品 -->
    <section class="results-area glass-panel">
      <div class="results-head">
        <div class="res-title">
          <span>创作画廊</span>
          <n-tag v-if="studio.stats.running" size="small" type="info" :bordered="false">
            {{ studio.stats.running }} 生成中
          </n-tag>
          <n-tag v-if="studio.stats.counts.queued" size="small" :bordered="false">
            {{ studio.stats.counts.queued }} 排队中
          </n-tag>
        </div>
        <div class="res-tabs">
          <button class="tab-chip" :class="{ active: feedTab === 'tasks' }" @click="feedTab = 'tasks'">
            本次任务 ({{ batches.length + standaloneTasks.length }})
          </button>
          <button class="tab-chip" :class="{ active: feedTab === 'recent' }" @click="feedTab = 'recent'; loadRecent()">
            最近作品 ({{ studio.facets.total }})
          </button>
          <router-link v-if="feedTab === 'recent'" to="/gallery" class="res-all-link" title="打开图库筛选与批量管理">
            查看全部 →
          </router-link>
        </div>
      </div>

      <div ref="resultsScrollRef" class="results-scroll" @scroll="onResultsScroll">
        <!-- 实时任务流 -->
        <div v-if="feedTab === 'tasks' && batchesError" class="creation-channel-error" role="alert">{{ batchesError }} <n-button size="tiny" text @click="loadBatches">重试加载</n-button></div>
        <template v-if="feedTab === 'tasks' && (batches.length || standaloneTasks.length || pendingSubmissions.length)">
          <div v-for="pending in pendingSubmissions" :key="pending.submissionKey" class="creation-pending">
            <span>提交待确认 · {{ pending.body.channels.length }} 个渠道 · {{ cleanPrompt(pending.body.prompt).slice(0, 60) }}</span>
            <n-button size="tiny" :disabled="submitting" @click="recoverPending(pending)">恢复这次提交</n-button>
          </div>
          <GenerationBatchFeed :batches="batches" :models="studio.models" :providers="studio.providers" :now="nowTick" :submitting="submitting"
            @updated="rememberBatch" @restore="restoreBatch" @repeat="repeatBatch" @detail="image => openDetail(image.id, allTaskImages)"
            @reference="addImageAsRef" @canvas="sendOneToCanvas" @trash="trashOneImage" @pull="openPullModal" @quick-pull="quickPullTask" @removed="removeBatchRecord" />
          <div class="task-feed">
            <div v-for="t in standaloneTasks.slice(0, 30)" :key="t.id" class="feed-card glass-subtle">
              <div class="feed-head">
                <div class="feed-badges">
                  <n-tag size="tiny" :type="statusType(t.status)" :bordered="false">{{ statusText(t.status) }}</n-tag>
                  <b style="font-size: 13px">{{ t.modelName }}</b>
                  <n-tag v-if="t.providerId" size="tiny" :bordered="false">{{ providerName(t.providerId) }}</n-tag>
                  <span v-if="t.params.size" class="mono muted-3" style="font-size: 11px">{{ t.params.size === 'workflow' ? '工作流默认尺寸' : t.params.size }}</span>
                </div>
                <div class="feed-ops">
                  <span class="muted-3" style="font-size: 12px">{{ fmtDuration(liveElapsed(t)) }}</span>
                  <n-button v-if="t.status === 'running' || t.status === 'queued'" text size="tiny" type="error" @click="cancel(t.id)">取消</n-button>
                  <n-button
                    v-if="(t.status === 'failed' || t.status === 'canceled') && t.pullUrls?.length"
                    text
                    size="tiny"
                    type="primary"
                    :loading="pullingTaskIds.has(t.id)"
                    @click="quickPullTask(t)"
                  >
                    拉取图片 ({{ t.pullUrls.length }})
                  </n-button>
                  <n-button
                    v-if="t.status === 'failed' || t.status === 'canceled'"
                    text
                    size="tiny"
                    @click="openPullModal(t)"
                  >
                    手动拉取
                  </n-button>
                  <n-button v-if="t.status === 'failed' || t.status === 'canceled'" text size="tiny" type="warning" @click="retry(t.id)">重试</n-button>
                  <n-button v-if="t.prompt" text size="tiny" @click="copyTaskPrompt(t.prompt)">复制</n-button>
                  <n-button text size="tiny" @click="reuseTask(t)">复用</n-button>
                  <n-popconfirm @positive-click="removeTask(t.id)">
                    <template #trigger>
                      <n-button text size="tiny" type="error" title="删除这条任务记录（已生成的图片不受影响）">删除</n-button>
                    </template>
                    删除这条任务记录？已生成的图片仍保留在图库。
                  </n-popconfirm>
                </div>
              </div>

              <div class="feed-prompt line-clamp-2">{{ cleanPrompt(t.prompt) }}</div>

              <div v-if="t.status === 'running' || t.status === 'queued'" class="feed-progress">
                <n-progress type="line" :percentage="progressPct(t)" :processing="t.status === 'running'" :height="6" :show-indicator="false" />
                <span class="muted" style="font-size: 12px">
                  {{ t.status === 'queued' ? '正在排队等待通道空闲…' : `正在调用上游出图，预计约 ${fmtDuration(t.estimateMs || 45000)}…` }}
                </span>
              </div>

              <div v-if="t.warning" class="feed-warning" role="status">{{ t.warning }}</div>

              <div v-if="t.status === 'failed'" class="feed-error">
                <AlertCircle :size="14" />
                <span>{{ t.error || '生成失败' }}</span>
              </div>

              <div v-if="t.images?.length" class="feed-images">
                <div
                  v-for="img in t.images"
                  :key="img.id"
                  class="result-card"
                  role="button"
                  tabindex="0"
                  @click="openDetail(img.id, allTaskImages)"
                  @keydown.enter.prevent="openDetail(img.id, allTaskImages)"
                >
                  <img :src="`${img.thumb}?w=512`" loading="lazy" :alt="img.file" />
                  <div class="card-ov" @click.stop>
                    <button class="ov-btn" title="设为参考图" @click="addImageAsRef(img)"><ImagePlus :size="14" /></button>
                    <button class="ov-btn" title="发送到无限画布" @click="sendOneToCanvas(img)"><InfinityIcon :size="14" /></button>
                    <a class="ov-btn" title="下载原图" :href="`${img.url}?download=1`" :download="img.file"><Download :size="14" /></a>
                    <button class="ov-btn danger" title="移入回收站" @click="trashOneImage(img)"><Trash2 :size="14" /></button>
                  </div>
                  <span class="saved-pill">✓ 已存本地</span>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- 最近本地作品墙（最短列瀑布流，按时间从左到右排列） -->
        <template v-else>
          <div v-if="recentImages.length" class="recent-masonry" :style="{ gridTemplateColumns: `repeat(${recentColCount}, minmax(0, 1fr))` }">
            <div v-for="(col, ci) in recentColumns" :key="ci" class="recent-col">
              <div
                v-for="img in col"
                :key="img.id"
                class="recent-card"
                :style="{ aspectRatio: img.width && img.height ? `${img.width} / ${img.height}` : '1 / 1' }"
                role="button"
                tabindex="0"
                @click="openDetail(img.id, recentImages)"
                @keydown.enter.prevent="openDetail(img.id, recentImages)"
              >
                <img
                  :src="`${img.thumb}?w=512`"
                  loading="lazy"
                  decoding="async"
                  :alt="img.file"
                />
                <div class="card-ov" @click.stop>
                  <button class="ov-btn" title="用作参考图" @click="addImageAsRef(img)"><ImagePlus :size="14" /></button>
                  <button class="ov-btn" title="发送到画布" @click="sendOneToCanvas(img)"><InfinityIcon :size="14" /></button>
                  <a class="ov-btn" title="下载原图" :href="`${img.url}?download=1`" :download="img.file"><Download :size="14" /></a>
                  <button class="ov-btn danger" title="移入回收站" @click="trashOneImage(img)"><Trash2 :size="14" /></button>
                </div>
                <div class="recent-meta">
                  <span class="line-clamp-2">{{ img.prompt || img.file }}</span>
                </div>
              </div>
            </div>
          </div>

          <div v-if="recentImages.length" class="recent-more">
            <PagerBar
              :mode="recentMode"
              :page="recentPage"
              :last-page="recentLastPage"
              :total-pages="recentTotalPages"
              :total="recentTotal || studio.facets.total"
              :loaded-count="recentImages.length"
              :page-size="recentPageSize"
              :page-sizes="recentPageSizes"
              :has-more="recentHasMore"
              :loading="recentLoading"
              :loading-more="loadingMoreRecent"
              unit="张"
              @update:mode="setRecentMode"
              @update:page="goRecentPage"
              @update:page-size="setRecentPageSize"
              @more="loadMoreRecent"
            />
            <router-link to="/gallery" class="recent-more-link">去图库查看全部</router-link>
          </div>
          <div v-else class="empty-stage">
            <Sparkles :size="32" style="color:var(--pc-primary)" />
            <p class="muted">输入提示词并点击「生成图像」开始创作</p>
          </div>
        </template>
      </div>

      <transition name="fade">
        <button
          v-if="showBackTop"
          type="button"
          class="back-top-btn glass-panel"
          title="回到顶部"
          @click="scrollResultsTop"
        >
          <ArrowUp :size="16" />
        </button>
      </transition>
    </section>

    <!-- 弹窗：参考图大图预览 -->
    <n-modal v-model:show="refPreviewShow" preset="card" :title="previewRefItem?.name || `参考图 #${refPreviewIdx + 1}`" style="width: min(760px, 92vw)">
      <div v-if="previewRefItem" class="ref-preview-stage">
        <img :src="previewRefItem.url" :alt="previewRefItem.name || 'ref'" />
      </div>
      <template #footer>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px">
          <span class="muted-3" style="font-size: 12px">
            第 {{ refPreviewIdx + 1 }} / {{ refs.length }} 张参考图{{ refs.length > 1 ? '（可在顶部拖拽缩略图调整顺序）' : '' }}
          </span>
          <div style="display:flex; gap:8px">
            <n-button size="small" secondary @click="reversePreviewRef">反推提示词</n-button>
            <n-button size="small" secondary @click="togglePreviewCommon">{{ commonReferences.some(asset => asset.id === previewRefItem?.assetId) ? '取消常用' : '设为常用' }}</n-button>
            <n-button size="small" type="error" secondary @click="removePreviewRef">移出参考图</n-button>
            <n-button size="small" @click="refPreviewShow = false">关闭</n-button>
          </div>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：把当前提示词存成模板 -->
    <n-modal v-model:show="showSaveTpl" preset="card" title="保存为提示词模板" style="width: 540px">
      <template #default>
      <div class="stpl">
        <div class="stpl-row">
          <span class="stpl-label">标题</span>
          <n-input v-model:value="tplTitle" size="small" placeholder="模板标题（默认取提示词首行）" />
        </div>
        <div class="stpl-row">
          <span class="stpl-label">分类</span>
          <n-input v-model:value="tplCategory" size="small" placeholder="留空则归入「默认」" />
        </div>
        <div class="stpl-row">
          <span class="stpl-label">内容</span>
          <div class="stpl-preview">{{ prompt }}</div>
        </div>
      </div>
      </template>
      <template #footer>
        <div class="stpl-foot">
          <n-button size="small" secondary @click="showSaveTpl = false">取消</n-button>
          <n-button size="small" type="primary" :loading="savingTpl" @click="saveAsTemplate">保存模板</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：从图库选参考图 -->
    <ReferencePickerModal v-model:show="showPicker" :max="Math.max(1, referenceCaps.maxRefs - refs.length)" :existing="refs" @select="onPickRefs" />
    <n-modal v-model:show="showChannels" preset="card" title="生图渠道" style="width: min(900px, 94vw)">
      <GenerationChannels v-model="generationChannels" :models="studio.models" :providers="studio.providers" :refs="refs" :negative-prompt="negativePrompt" />
      <template #footer><n-button size="small" @click="showChannels = false">完成</n-button></template>
    </n-modal>
    <PromptAssistantModal v-model:show="showAssistant" :operation="assistantOperation" :text="prompt" :image="assistantImage" @apply="applyAssistant" />
    <n-modal v-model:show="showAssistantConflict" preset="card" title="当前提示词已更新" style="width: min(760px, 94vw)">
      <p class="muted">请求期间你修改了提示词，请确认要应用的内容。</p>
      <div class="assistant-conflict"><div><b>当前提示词</b><pre>{{ prompt }}</pre></div><div><b>AI 建议</b><pre>{{ assistantCandidate }}</pre></div></div>
      <template #footer><div class="idea-footer"><n-button @click="showAssistantConflict = false">保留当前内容</n-button><n-button type="primary" @click="confirmAssistant">应用 AI 建议</n-button></div></template>
    </n-modal>

    <!-- 弹窗：选择提示词模板 -->
    <n-modal v-model:show="showTemplates" preset="card" title="选择提示词模板" style="width: min(740px, 92vw)">
      <div>
      <n-input v-model:value="tplSearch" placeholder="搜索模板标题或内容…" size="small" clearable style="margin-bottom: 12px" />
      <div class="tpl-list">
        <div v-for="tpl in filteredTemplates" :key="tpl.id" class="tpl-card" @click="pickTemplate(tpl)">
          <div class="tpl-head">
            <b>{{ tpl.title }}</b>
            <n-tag size="tiny" :bordered="false">{{ tpl.category || '默认' }}</n-tag>
          </div>
          <div class="muted line-clamp-2" style="font-size: 12px">{{ tpl.content }}</div>
        </div>
      </div>
      </div>
    </n-modal>

    <!-- 弹窗：模板变量替换 -->
    <n-modal v-model:show="showVarModal" preset="card" :title="`填充变量 · ${activeTpl?.title || ''}`" style="width: 520px">
      <div style="display:flex; flex-direction:column; gap:10px">
        <div v-for="v in tplVars" :key="v">
          <div style="font-size: 12px; font-weight:600; margin-bottom:4px">{{ v }}</div>
          <n-input v-model:value="varValues[v]" :placeholder="`输入 ${v}`" />
        </div>
        <div>
          <div class="muted" style="font-size: 12px; margin-bottom:4px">预览效果</div>
          <div class="preview-box">{{ renderedTemplate }}</div>
        </div>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="showVarModal = false">取消</n-button>
          <n-button type="primary" @click="applyTemplate">填入提示词</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 弹窗：保存常用参数预设 -->
    <n-modal v-model:show="showSavePreset" preset="card" title="保存当前参数为预设" style="width: 420px">
      <n-input v-model:value="newPresetName" placeholder="例如：竖版 2K 写实人像" @keydown.enter="savePreset" />
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="showSavePreset = false">取消</n-button>
          <n-button type="primary" @click="savePreset">保存</n-button>
        </div>
      </template>
    </n-modal>

    <ImageDetailModal
      v-model:show="detailVisible"
      :image-id="detailId"
      :items="detailItems"
      @update:image-id="(id) => detailId = id"
      @updated="onDetailUpdated"
      @deleted="onDetailDeleted"
    />

    <PullImageModal
      v-model:show="pullModalVisible"
      :task="pullModalTask"
      @pulled="onPulled"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import {
  ImagePlus, Images, BookMarked, BookmarkPlus, SlidersHorizontal, X, ChevronDown,
  Sparkles, AlertCircle, Infinity as InfinityIcon, Download, ArrowUp, Trash2,
} from 'lucide-vue-next';
import { get, post, patch, del, fileToDataUrl, fmtDuration, cleanPrompt, copyToClipboard } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { GenParams, ImageItem, ModelCaps, ParamPreset, PromptTemplate, RefItem, SizeOption, TaskItem } from '@/types';
import { COMFY_ASPECT_RATIO_OPTIONS, getComfyResolutionDefaults, restoreComfyResolution } from '@/comfy-resolution';
import { COMFY_SAMPLING_FIELDS, restoreComfySampling, type ComfySamplingDefaults } from '@/comfy-sampling';
import ReferencePickerModal from '@/components/ReferencePickerModal.vue';
import { mergeReferenceSelection } from '@/reference-selection';
import ImageDetailModal from '@/components/ImageDetailModal.vue';
import PullImageModal from '@/components/PullImageModal.vue';
import GenerationChannels from '@/components/GenerationChannels.vue';
import GenerationBatchFeed from '@/components/GenerationBatchFeed.vue';
import PromptAssistantModal from '@/components/PromptAssistantModal.vue';
import PromptAssistantPanel from '@/components/PromptAssistantPanel.vue';
import PagerBar from '@/components/PagerBar.vue';
import { usePagedFeed } from '@/paged-feed';
import { channelEntryOptions, newSubmissionKey, plannedChannelImages, syncBatchTasks, validateGenerationChannel, type GenerationBatch, type GenerationChannel } from '@/generation-channels';
import { completeCreationPromptEdit, creationBatchImages, creationReferenceCapabilities, mergeCreationBatchRecords, prepareCreationSubmission, primaryCreationChannel, resolveCreationEntry, resolveCreationSubmission, undoCreationPromptEdit, ungroupedCreationTasks, type CreationPromptUndo, type PendingCreationSubmission } from '@/create-batches';
import type { LlmImageInput, LlmOperation } from '@/llm-types';
import { runLlmJob } from '@/llm-direct';

defineOptions({ name: 'CreateView' });

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();

/** 选中项格式：`modelId::providerId`，按供应商分组选择模型，无需额外供应商下拉 */
const selectedEntry = ref('');
const prompt = ref('');
const promptEl = ref<HTMLTextAreaElement | null>(null);
/**
 * 输入框高度自适应：内容撑开，最多长到视口 60%（约 6/4 分），画廊保底 300px。
 * chrome（参考图条 + 工具栏 + 内边距）现场量，窄屏工具栏换行时也算得准。
 */
function autoGrowPrompt() {
  const el = promptEl.value;
  if (!el) return;
  el.style.height = 'auto';
  const contentH = el.scrollHeight;
  const box = el.closest('.composer-box') as HTMLElement | null;
  let chrome = 140;
  if (box) {
    // 逐个子元素求和（参考图条 + 工具栏 + 间距 + 内边距），比用总高相减更稳
    const cs = getComputedStyle(box);
    const gap = parseFloat(cs.rowGap) || 0;
    const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const borderV = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    let others = 0;
    for (const child of Array.from(box.children)) {
      if (child === el || child.contains(el)) continue;
      others += (child as HTMLElement).getBoundingClientRect().height;
    }
    chrome = Math.round(others + gap * Math.max(0, box.children.length - 1) + padV + borderV);
  }
  // 输入区最多长到视口 60%，同时给下方画廊留 300px 底线，避免小窗口压成半行
  const limit = Math.min(Math.round(window.innerHeight * 0.6), window.innerHeight - 300) - chrome - 12;
  el.style.height = `${Math.min(contentH, Math.max(52, limit))}px`;
}

function onWinResize() {
  autoGrowPrompt();
}

watch(prompt, () => nextTick(autoGrowPrompt));
onMounted(() => {
  nextTick(autoGrowPrompt);
  window.addEventListener('resize', onWinResize);
});
const negativePrompt = ref('');
const size = ref('');
const sizePopover = ref(false);
const useCustomSize = ref(false);
const customW = ref(1024);
const customH = ref(1024);
const aspectRatio = ref('9:16');
const megapixels = ref<number | null>(2);
const count = ref(1);
const quality = ref('auto');
const format = ref('auto');
const background = ref('auto');
const seed = ref<number | null>(null);
const loras = ref<{ name: string; strength: number | null }[]>([]);
const loraFiles = ref<string[]>([]);
const comfyModels = ref<string[]>([]);
const comfyClips = ref<string[]>([]);
const unetName = ref<string | null>(null);
const clipName = ref<string | null>(null);
const steps = ref<number | null>(null);
const cfg = ref<number | null>(null);
const sampler = ref<string | null>(null);
const scheduler = ref<string | null>(null);
const denoise = ref<number | null>(null);
const comfySamplers = ref<string[]>([]);
const comfySchedulers = ref<string[]>([]);
const samplingDefaults = ref<Record<string, ComfySamplingDefaults>>({});
const lorasLoading = ref(false);
const lorasError = ref('');
let loraRequest = 0;
const projectId = ref<string | null>(null);
const refs = ref<RefItem[]>([]);
const secondaryChannels = ref<GenerationChannel[]>([]);
const primaryPromptOnly = ref(false);
const primaryChannelId = ref('primary');
const showChannels = ref(false);
const batchRecords = ref<GenerationBatch[]>([]);
const removedBatchIds = reactive(new Set<string>());
const removedTaskIds = reactive(new Set<string>());
const pendingSubmissions = ref<PendingCreationSubmission[]>([]);
const batchesError = ref('');
let loadingBatches = false;
let batchTimer: ReturnType<typeof setInterval> | null = null;
const showAssistant = ref(false);
const assistantInlineOpen = ref(false);
const assistantOperation = ref<LlmOperation>('generate');
const assistantImage = ref<LlmImageInput>();
const optimizing = ref(false);
const lastOptimized = ref<CreationPromptUndo | null>(null);
const pendingPromptEdit = ref<{ kind: 'optimize' | 'idea'; result: string; negative?: string; templateId?: string } | null>(null);
const promptEditError = ref('');
const lastPromptAction = ref<'optimize' | 'idea'>('optimize');
let promptRevision = 0, negativePromptRevision = 0, promptEditToken = 0;
watch(prompt, () => { promptRevision += 1; }, { flush: 'sync' });
watch(negativePrompt, () => { negativePromptRevision += 1; }, { flush: 'sync' });
const showAssistantConflict = ref(false);
const assistantCandidate = ref('');
const assistantCandidateImage = ref<LlmImageInput>();
const draggingRefIdx = ref<number | null>(null);
const dragOverRefIdx = ref<number | null>(null);
const refPreviewShow = ref(false);
const refPreviewIdx = ref(0);
const previewRefItem = computed(() => refs.value[refPreviewIdx.value] || null);
const showBackTop = ref(false);
const submitting = ref(false);
const dragging = ref(false);
const refInput = ref<HTMLInputElement | null>(null);

const feedTab = ref<'tasks' | 'recent'>('recent');
// 最近作品：与图库同源分页，连续加载（保留「加载更多」）与翻页共用，切页后可继续追加
const recentFeed = usePagedFeed<ImageItem>({
  key: 'create-recent',
  pageSize: 36,
  pageSizes: [18, 36, 72],
  maxLimit: 500,
  keyOf: (item) => item.id,
  fetch: async ({ offset, limit }) => get(`/api/images?limit=${limit}&offset=${offset}&facets=0`),
});
const {
  items: recentImages, total: recentTotal, hasMore: recentHasMore, loading: recentLoading, loadingMore: loadingMoreRecent,
  mode: recentMode, page: recentPage, lastPage: recentLastPage, totalPages: recentTotalPages,
  pageSize: recentPageSize, pageSizes: recentPageSizes,
} = recentFeed;
const { reload: loadRecent, loadMore: loadMoreRecent, goPage: goRecentPage, setPageSize: setRecentPageSize } = recentFeed;
function setRecentMode(mode: 'more' | 'pages') { return recentFeed.setMode(mode); }
const showSaveTpl = ref(false);
const tplTitle = ref('');
const tplCategory = ref('');
const savingTpl = ref(false);
let createActive = true;
let recentDirtyWhileAway = false;

const showPicker = ref(false);
watch(showPicker, visible => { if (!visible) loadCommonReferences(); });
const detailVisible = ref(false);
const detailId = ref<number | null>(null);
const detailItems = ref<ImageItem[]>([]);
const pullModalVisible = ref(false);
const pullModalTask = ref<TaskItem | null>(null);
const pullingTaskIds = reactive(new Set<string>());

const resultsScrollRef = ref<HTMLElement | null>(null);
const resultsWidth = ref(1080);
let resultsRO: ResizeObserver | null = null;
const recentColCount = computed(() => Math.max(2, Math.min(5, Math.floor((resultsWidth.value + 12) / 225))));
const recentColumns = computed(() => {
  const n = recentColCount.value;
  const cols: ImageItem[][] = Array.from({ length: n }, () => []);
  const heights = new Array<number>(n).fill(0);
  for (const item of recentImages.value) {
    let best = 0;
    for (let i = 1; i < n; i += 1) {
      if (heights[i] < heights[best]) best = i;
    }
    cols[best].push(item);
    const ratio = item.width && item.height ? item.height / item.width : 1;
    heights[best] += Math.max(0.45, Math.min(2.2, ratio)) + 0.06;
  }
  return cols;
});

// 模板 & 预设
const showTemplates = ref(false);
const templates = ref<PromptTemplate[]>([]);
const tplSearch = ref('');
const showVarModal = ref(false);
const activeTpl = ref<PromptTemplate | null>(null);
const tplVars = ref<string[]>([]);
const varValues = ref<Record<string, string>>({});

const presets = ref<ParamPreset[]>([]);
const showSavePreset = ref(false);
const newPresetName = ref('');

const nowTick = ref(Date.now());
let clockTimer: any = null;

/** 按供应商分组的模型选项 */
const providerGroupedModelOptions = computed(() => channelEntryOptions(studio.models, studio.providers));

const allEntryValues = computed(() =>
  providerGroupedModelOptions.value.flatMap((g) => g.children.map((c: any) => c.value as string)),
);

const parsedEntry = computed(() => {
  const [mid, pid, endpointId] = (selectedEntry.value || '').split('::');
  return {
    model: studio.models.find((m) => m.id === mid) || studio.models.find((m) => m.enabled) || null,
    providerId: pid || null,
    endpointId: endpointId || null,
  };
});

const currentModel = computed(() => parsedEntry.value.model);
const currentProviderId = computed(() => parsedEntry.value.providerId);
const caps = computed<ModelCaps>(() => currentModel.value?.caps || { sizes: [] });
const isComfyProvider = computed(() => studio.providerMap.get(currentProviderId.value || '')?.options.type === 'comfyui');
const comfyUpstreamModel = computed(() => currentModel.value?.endpoints.filter(endpoint => endpoint.enabled && endpoint.providerId === currentProviderId.value && (!parsedEntry.value.endpointId || endpoint.id === parsedEntry.value.endpointId)).sort((a, b) => a.priority - b.priority)[0]?.upstreamModel || currentModel.value?.id || '');
const comfyDefaults = computed(() => getComfyResolutionDefaults(caps.value, comfyUpstreamModel.value));
const samplingDefault = computed(() => samplingDefaults.value[comfyUpstreamModel.value]);
const hasSamplingOverrides = computed(() => COMFY_SAMPLING_FIELDS.some(field => ({ steps: steps.value, cfg: cfg.value, sampler: sampler.value, scheduler: scheduler.value, denoise: denoise.value })[field] !== null));
const samplerOptions = computed(() => [...new Set([...(samplingDefault.value ? [samplingDefault.value.sampler] : []), ...comfySamplers.value, ...(sampler.value ? [sampler.value] : [])])].map(value => ({ label: value, value })));
const schedulerOptions = computed(() => [...new Set([...(samplingDefault.value ? [samplingDefault.value.scheduler] : []), ...comfySchedulers.value, ...(scheduler.value ? [scheduler.value] : [])])].map(value => ({ label: value, value })));
function samplingPlaceholder(field: keyof ComfySamplingDefaults) {
  const defaults = samplingDefault.value;
  return defaults ? `默认 ${defaults[field]}` : '默认';
}
function resetSamplingParams() {
  steps.value = null; cfg.value = null; sampler.value = null; scheduler.value = null; denoise.value = null;
}
const loraOptions = computed(() => [...new Set([...loraFiles.value, ...loras.value.map((l) => l.name).filter(Boolean)])].map((name) => ({ label: name, value: name })));
const unetOptions = computed(() => [...new Set([...comfyModels.value, ...(unetName.value ? [unetName.value] : [])])].map((name) => ({ label: name, value: name })));
const clipOptions = computed(() => [...new Set([...comfyClips.value, ...(clipName.value ? [clipName.value] : [])])].map((name) => ({ label: name, value: name })));

async function loadLoras() {
  const request = ++loraRequest;
  const pid = currentProviderId.value;
  loraFiles.value = [];
  comfyModels.value = [];
  comfyClips.value = [];
  comfySamplers.value = [];
  comfySchedulers.value = [];
  samplingDefaults.value = {};
  lorasError.value = '';
  if (!pid || studio.providerMap.get(pid)?.options.type !== 'comfyui') {
    lorasLoading.value = false;
    return;
  }
  lorasLoading.value = true;
  try {
    const result = await get<{ loras: string[]; models?: string[]; clips?: string[]; samplers?: string[]; schedulers?: string[]; samplingDefaults?: Record<string, ComfySamplingDefaults>; error?: string }>(`/api/providers/${encodeURIComponent(pid)}/comfyui-resources`);
    if (request === loraRequest) {
      loraFiles.value = result.loras || [];
      comfyModels.value = result.models || [];
      comfyClips.value = result.clips || [];
      comfySamplers.value = result.samplers || [];
      comfySchedulers.value = result.schedulers || [];
      samplingDefaults.value = result.samplingDefaults || {};
      lorasError.value = result.error || '';
    }
  } catch (err: any) {
    if (request === loraRequest) lorasError.value = err.message || '模型与 LoRA 列表加载失败，请检查 ComfyUI 连接';
  } finally {
    if (request === loraRequest) lorasLoading.value = false;
  }
}

watch(currentProviderId, loadLoras, { immediate: true });

const sizeGroups = computed(() => {
  const list = caps.value.sizes || [];
  const map = new Map<string, SizeOption[]>();
  for (const s of list) {
    const g = s.group || '常用';
    const arr = map.get(g) || [];
    arr.push(s);
    map.set(g, arr);
  }
  return [...map.entries()].map(([name, items]) => ({ name, items }));
});

const activeSizeOption = computed(() => (caps.value.sizes || []).find((s) => s.value === size.value));
const activeSizeLabel = computed(() => {
  if (caps.value.customSize && useCustomSize.value) return '自定义';
  return activeSizeOption.value?.label || '尺寸';
});

const countOptions = computed(() => {
  const max = Math.min(8, Math.max(1, caps.value.maxCount || 1));
  return Array.from({ length: max }, (_, i) => i + 1);
});

const projectOptions = computed(() => studio.projects.map((p) => ({ label: p.name, value: p.id })));

const resolvedSize = computed(() => {
  if (caps.value.customSize && useCustomSize.value) {
    return `${Math.round(customW.value || 1024)}x${Math.round(customH.value || 1024)}`;
  }
  return size.value;
});

const primaryChannel = computed(() => primaryCreationChannel(selectedEntry.value, generationParams(), primaryPromptOnly.value, studio.models, studio.providers, primaryChannelId.value));
const generationChannels = computed<GenerationChannel[]>({
  get: () => [primaryChannel.value, ...secondaryChannels.value],
  set: channels => {
    const [first, ...rest] = channels; if (!first) return;
    secondaryChannels.value = rest;
    restorePrimaryChannel(first);
  },
});
const referenceCaps = computed(() => creationReferenceCapabilities(generationChannels.value, studio.models));
const plannedImages = computed(() => plannedChannelImages(generationChannels.value));
const channelErrors = computed(() => generationChannels.value.flatMap((channel, index) => validateGenerationChannel(channel, studio.models, studio.providers, refs.value).map(error => `渠道 ${index + 1}：${error}`)));
const batches = computed(() => batchRecords.value.map(batch => syncBatchTasks(batch, studio.tasks)));
const standaloneTasks = computed(() => ungroupedCreationTasks(studio.tasks, batches.value, removedTaskIds));
const allTaskImages = computed(() => creationBatchImages(batches.value, standaloneTasks.value));

// 同步清理切换底模后的 LoRA、模型与 CLIP 选择，让随后恢复的预设参数可以正常保留。
watch(() => currentModel.value?.id, () => { loras.value = []; unetName.value = null; clipName.value = null; }, { flush: 'sync' });
// Update defaults synchronously so restored task/preset values are applied afterwards.
watch(selectedEntry, () => {
  resetSamplingParams();
  if (!isComfyProvider.value) return;
  aspectRatio.value = comfyDefaults.value.aspectRatio;
  megapixels.value = comfyDefaults.value.megapixels;
  sizePopover.value = false;
}, { immediate: true, flush: 'sync' });

watch(currentModel, (m) => {
  if (!m) return;
  const c = m.caps;
  const values = (c.sizes || []).map((s) => s.value);
  if (values.length && !values.includes(size.value)) size.value = values[0];
  if (!c.customSize) useCustomSize.value = false;
  if (!c.qualities?.length) quality.value = 'auto';
  else if (!c.qualities.includes(quality.value)) quality.value = c.qualities[0];
  if (!c.formats?.length) format.value = 'auto';
  else if (!c.formats.includes(format.value)) format.value = c.formats[0];
  if (!c.backgrounds?.length) background.value = 'auto';
  else if (!c.backgrounds.includes(background.value)) background.value = c.backgrounds[0];
  if (c.edit && refs.value.length > (c.maxRefs || 6)) msg.warning(`该模型最多支持 ${c.maxRefs || 6} 张参考图，请修改该渠道或参考图后提交`);
}, { immediate: true });

watch([selectedEntry, prompt, negativePrompt, size, count, quality, format, background, projectId, seed, loras, unetName, clipName, steps, cfg, sampler, scheduler, denoise, aspectRatio, megapixels, secondaryChannels, primaryChannelId, refs, useCustomSize, customW, customH], () => {
  try {
    localStorage.setItem('lumina.create.v2', JSON.stringify({
      selectedEntry: selectedEntry.value, prompt: prompt.value, size: size.value, count: count.value,
      quality: quality.value, format: format.value, background: background.value, projectId: projectId.value,
      seed: seed.value, loras: loras.value, unet: unetName.value, clip: clipName.value,
      steps: steps.value, cfg: cfg.value, sampler: sampler.value, scheduler: scheduler.value, denoise: denoise.value,
      aspectRatio: aspectRatio.value, megapixels: megapixels.value,
      negativePrompt: negativePrompt.value, secondaryChannels: secondaryChannels.value,
      primaryChannelId: primaryChannelId.value, refs: refs.value, useCustomSize: useCustomSize.value, customW: customW.value, customH: customH.value,
    }));
  } catch { /* ignore */ }
}, { deep: true });

function pickSize(val: string) {
  useCustomSize.value = false;
  size.value = val;
  sizePopover.value = false;
}

function ratioBoxStyle(s?: SizeOption) {
  if (!s || !s.w || !s.h) return { width: '12px', height: '12px' };
  const max = 13;
  const w = s.w >= s.h ? max : Math.max(6, Math.round((max * s.w) / s.h));
  const h = s.h >= s.w ? max : Math.max(6, Math.round((max * s.h) / s.w));
  return { width: `${w}px`, height: `${h}px` };
}

function qualityLabel(v: string) {
  const m: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', hd: 'HD', standard: '标准' };
  return m[v] || v;
}

function bgLabel(v: string) {
  const m: Record<string, string> = { auto: '自动', opaque: '不透明', transparent: '透明' };
  return m[v] || v;
}

const ideaLoading = ref(false);
let ideaRecentIds: string[] = [];
async function fillIdea() {
  if (ideaLoading.value || optimizing.value) return;
  const source = prompt.value, revision = promptRevision, negativeSource = negativePrompt.value, negativeRevision = negativePromptRevision, token = ++promptEditToken;
  pendingPromptEdit.value = null;
  promptEditError.value = ''; lastPromptAction.value = 'idea';
  ideaLoading.value = true;
  try {
    const query = new URLSearchParams();
    if (ideaRecentIds.length) query.set('exclude', ideaRecentIds.join(','));
    const result = await get<{ item: PromptTemplate | null }>(`/api/prompts/random?${query}`);
    if (token !== promptEditToken) return;
    if (!result.item) { msg.warning('提示词库为空，可到提示词中心添加或拉取模板'); return; }
    const template = result.item;
    ideaRecentIds = [...ideaRecentIds.filter(id => id !== template.id), template.id].slice(-20);
    const completed = completeCreationPromptEdit(prompt.value, source, template.content, promptRevision !== revision || negativePromptRevision !== negativeRevision || negativePrompt.value !== negativeSource);
    if (completed.applied) {
      prompt.value = completed.prompt; lastOptimized.value = null;
      if (template.negative && referenceCaps.value.canUseNegative) negativePrompt.value = template.negative;
      patch(`/api/prompts/${template.id}`, { bumpUse: true }).catch(() => {});
    } else pendingPromptEdit.value = { kind: 'idea', result: template.content, negative: template.negative, templateId: template.id };
  } catch (error: any) { if (token === promptEditToken) promptEditError.value = error.message || '获取灵感失败'; }
  finally { ideaLoading.value = false; }
}

async function runOptimize() {
  const source = prompt.value;
  if (!source.trim() || optimizing.value || ideaLoading.value) return;
  const revision = promptRevision, token = ++promptEditToken;
  optimizing.value = true;
  pendingPromptEdit.value = null;
  promptEditError.value = ''; lastPromptAction.value = 'optimize';
  try {
    const job = await runLlmJob('optimize', { text: source.trim(), language: 'zh', style: '保留原意，补充合理的构图与光影', requirements: '' }, {
      onUpdate: () => { if (token === promptEditToken) promptEditError.value = ''; },
      onQueryError: message => { if (token === promptEditToken) promptEditError.value = `连接暂时中断：${message}。正在继续查询原任务。`; },
      isActive: () => token === promptEditToken,
    });
    if (token !== promptEditToken) return;
    const completed = completeCreationPromptEdit(prompt.value, source, job.result, promptRevision !== revision);
    if (completed.applied) { lastOptimized.value = completed.undo; prompt.value = completed.prompt; msg.success('提示词已优化'); }
    else pendingPromptEdit.value = { kind: 'optimize', result: job.result };
  } catch (error: any) { if (token === promptEditToken) promptEditError.value = error.message || '优化失败'; }
  finally { optimizing.value = false; }
}
function undoOptimize() {
  prompt.value = undoCreationPromptEdit(prompt.value, lastOptimized.value);
  lastOptimized.value = null;
}
function applyPendingPromptEdit() {
  const candidate = pendingPromptEdit.value; if (!candidate) return;
  lastOptimized.value = candidate.kind === 'optimize' ? { before: prompt.value, after: candidate.result } : null;
  prompt.value = candidate.result;
  if (candidate.kind === 'idea') {
    if (candidate.negative && referenceCaps.value.canUseNegative) negativePrompt.value = candidate.negative;
    if (candidate.templateId) patch(`/api/prompts/${candidate.templateId}`, { bumpUse: true }).catch(() => {});
  }
  pendingPromptEdit.value = null;
}
async function copyPendingPromptEdit() { if (!pendingPromptEdit.value) return; try { await copyToClipboard(pendingPromptEdit.value.result); msg.success('已复制'); } catch { msg.error('复制失败'); } }

async function uploadRefFiles(files: FileList | File[]) {
  if (!referenceCaps.value.canUseRefs) return msg.warning('当前渠道不支持参考图');
  const limit = referenceCaps.value.maxRefs;
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) continue;
    if (refs.value.length >= limit) {
      msg.warning(`该模型最多支持 ${limit} 张参考图`);
      break;
    }
    try {
      const data = await fileToDataUrl(file);
      const r = await post('/api/refs', { data, name: file.name });
      await onPickRefs([r.item]);
    } catch (err: any) {
      msg.error(err.message || '参考图上传失败');
    }
  }
}

function onFileSelect(e: Event) {
  const files = (e.target as HTMLInputElement).files;
  if (files?.length) uploadRefFiles(files);
  if (refInput.value) refInput.value.value = '';
}

function onComposerDragOver(e: DragEvent) {
  if (draggingRefIdx.value !== null) return;
  if (e.dataTransfer?.types?.includes('Files')) dragging.value = true;
}

function onComposerDragLeave(e: DragEvent) {
  if (e.currentTarget === e.target) dragging.value = false;
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  if (draggingRefIdx.value !== null) return;
  if (e.dataTransfer?.files?.length) uploadRefFiles(e.dataTransfer.files);
}

function onRefDragStart(idx: number, e: DragEvent) {
  draggingRefIdx.value = idx;
  dragOverRefIdx.value = idx;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(idx));
  }
}

function onRefDragEnter(idx: number) {
  if (draggingRefIdx.value === null) return;
  dragOverRefIdx.value = idx;
}

function onRefDrop(targetIdx: number) {
  const from = draggingRefIdx.value;
  if (from === null || from === targetIdx) {
    onRefDragEnd();
    return;
  }
  const next = [...refs.value];
  const [moved] = next.splice(from, 1);
  next.splice(targetIdx, 0, moved);
  refs.value = next;
  onRefDragEnd();
}

function onRefDragEnd() {
  draggingRefIdx.value = null;
  dragOverRefIdx.value = null;
}

function openRefPreview(idx: number) {
  refPreviewIdx.value = idx;
  refPreviewShow.value = true;
}

/** 参考图是否为图片库作品：作品只移除当前参考图显示，不删除原图或参考图库条目。 */
function isGalleryRef(item: RefItem) {
  return item.kind === 'image' || item.sourceType === 'gallery' || item.sourceType === 'image';
}

/** 删除前的二次确认，避免误删参考图。 */
function confirmRemoveRef(target: RefItem): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => { if (!settled) { settled = true; resolve(value); } };
    dialog.warning({
      title: '删除参考图',
      content: `确定删除参考图「${target.name || '未命名参考图'}」吗？删除后将移入参考图回收站，可在图片库 → 参考图 → 回收站中恢复。`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => finish(true),
      onNegativeClick: () => finish(false),
      onClose: () => finish(false),
      onMaskClick: () => finish(false),
    });
  });
}

/**
 * 删除参考图：
 * - 图片库作品：仅从当前参考图条移除显示，不删除原作品或参考图库条目；
 * - 上传 / 外部链接等参考图：二次确认后移入参考图回收站。
 */
async function removeRef(idx: number, item?: RefItem) {
  const target = item || refs.value[idx];
  if (!target) return;
  if (isGalleryRef(target)) {
    refs.value = refs.value.filter(entry => entry !== target);
    return;
  }
  if (target.kind !== 'ref' || !target.assetId) {
    refs.value = refs.value.filter(entry => entry !== target);
    return;
  }
  let assetId = target.assetId;
  try {
    if (!target.sourceType) {
      const detail = await get<{ item: { sourceType?: string } }>(`/api/references/${encodeURIComponent(assetId)}`);
      if (['gallery', 'image'].includes(detail.item?.sourceType || '')) {
        refs.value = refs.value.filter(entry => entry !== target);
        msg.success('已移除参考图');
        return;
      }
    }
    if (!(await confirmRemoveRef(target))) return;
    await patch(`/api/references/${encodeURIComponent(assetId)}`, { trash: true });
    refs.value = refs.value.filter(entry => entry !== target);
    msg.success('参考图已移入回收站');
  } catch (error: any) {
    msg.error(error.message || '删除参考图失败');
  }
}

async function removePreviewRef() {
  const target = refs.value[refPreviewIdx.value];
  refPreviewShow.value = false;
  if (target) await removeRef(refPreviewIdx.value, target);
}

function onResultsScroll() {
  showBackTop.value = (resultsScrollRef.value?.scrollTop || 0) > 360;
}

function scrollResultsTop() {
  resultsScrollRef.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

function onPaste(e: ClipboardEvent) {
  if (!referenceCaps.value.canUseRefs) return;
  const items = Array.from(e.clipboardData?.items || []);
  const imgs = items.filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean) as File[];
  if (imgs.length) uploadRefFiles(imgs);
}

async function onPickRefs(items: RefItem[]) {
  if (!referenceCaps.value.canUseRefs) return msg.warning('当前渠道不支持参考图');
  const limit = referenceCaps.value.maxRefs;
  try {
    const normalized = new Map<RefItem, RefItem>();
    for (const ref of refs.value.slice()) normalized.set(ref, ref.assetId ? ref : (await post('/api/references', { ref })).ref);
    const current = refs.value.map(ref => normalized.get(ref) || ref);
    const result = mergeReferenceSelection(current, items, limit);
    if (result.overflow) return msg.warning(`该模型最多支持 ${limit} 张参考图，请减少选择`);
    refs.value = result.items;
  } catch (error: any) { msg.error(error.message || '添加参考图失败'); }
}

const commonReferences = ref<import('@/types').ReferenceAsset[]>([]);
async function loadCommonReferences() { try { const result = await get('/api/references?favorite=1&limit=100'); commonReferences.value = result.items.filter((asset: import('@/types').ReferenceAsset) => !asset.missing); } catch { /* selection dialog exposes load failures */ } }
async function togglePreviewCommon() {
  const current = previewRefItem.value; if (!current) return;
  try { const result = await post('/api/references', { ref: current }); Object.assign(current, result.ref); const favorite = !commonReferences.value.some(asset => asset.id === result.ref.assetId); await patch(`/api/references/${result.ref.assetId}`, { favorite }); await loadCommonReferences(); msg.success(favorite ? '已设为常用参考图' : '已取消常用'); }
  catch (error: any) { msg.error(error.message || '更新常用参考图失败'); }
}

async function addImageAsRef(img: ImageItem) {
  if (!referenceCaps.value.canUseRefs) return msg.warning('当前所选渠道不支持参考图');
  try { const result = await post('/api/references', { ref: { kind: 'image', file: img.file, url: img.url, name: img.file } }); await onPickRefs([result.ref]); }
  catch (error: any) { msg.error(error.message || '归档参考图失败'); }
}

function sendOneToCanvas(img: ImageItem) {
  studio.sendToCanvas([img]);
  router.push('/canvas');
}

async function submit() {
  if (submitting.value) return;
  if (!prompt.value.trim()) return msg.warning('请先输入提示词');
  if (channelErrors.value.length) { showChannels.value = true; return msg.warning(channelErrors.value[0]); }
  const pending = prepareCreationSubmission({ prompt: prompt.value.trim(), negativePrompt: negativePrompt.value.trim(), refs: refs.value,
    projectId: projectId.value, channels: generationChannels.value, source: 'create' }, pendingSubmissions.value, false, newSubmissionKey);
  await sendSubmission(pending);
}

function savePendingSubmissions() {
  try { localStorage.setItem('lumina.create.pending', JSON.stringify(pendingSubmissions.value)); } catch { /* Keep the in-memory submission key when storage is unavailable. */ }
}
function rememberBatch(batch: GenerationBatch) {
  if (batch.input.source !== 'create' || removedBatchIds.has(batch.id)) return;
  batchRecords.value = mergeCreationBatchRecords(batchRecords.value, [batch], removedBatchIds);
  pendingSubmissions.value = resolveCreationSubmission(pendingSubmissions.value, batch);
  savePendingSubmissions();
}
function removeBatchRecord(batchId: string) {
  removedBatchIds.add(batchId);
  const batch = batchRecords.value.find(item => item.id === batchId);
  for (const item of batch?.items || []) { removedTaskIds.add(item.taskId); for (const history of item.history) removedTaskIds.add(history.taskId); }
  batchRecords.value = batchRecords.value.filter(item => item.id !== batchId);
  if (batch) pendingSubmissions.value = pendingSubmissions.value.filter(item => item.submissionKey !== batch.submissionKey);
  savePendingSubmissions();
}
async function loadBatches() {
  if (loadingBatches || !createActive) return;
  loadingBatches = true;
  try {
    const response = await get<{ items: GenerationBatch[] }>('/api/task-batches?source=create&limit=100');
    batchRecords.value = mergeCreationBatchRecords(batchRecords.value, response.items, removedBatchIds);
    for (const batch of response.items) pendingSubmissions.value = resolveCreationSubmission(pendingSubmissions.value, batch);
    savePendingSubmissions(); batchesError.value = '';
  } catch (error: any) { batchesError.value = error.message || '批次任务加载失败'; }
  finally { loadingBatches = false; }
}
async function sendSubmission(pending: PendingCreationSubmission) {
  if (submitting.value) return;
  if (!pendingSubmissions.value.some(item => item.submissionKey === pending.submissionKey)) pendingSubmissions.value.push(pending);
  savePendingSubmissions();
  submitting.value = true;
  feedTab.value = 'tasks';
  try {
    const response = await post<{ item: GenerationBatch; reused: boolean }>('/api/task-batches', pending.body);
    rememberBatch(response.item);
    msg.success(response.reused ? '已恢复原批次，未重复创建任务' : `已提交 ${response.item.items.length} 个渠道，可继续创作`);
  } catch (err: any) {
    msg.error(err.message || '提交未确认，可恢复这次提交');
    void loadBatches();
  } finally {
    submitting.value = false;
  }
}
async function recoverPending(pending: PendingCreationSubmission) { await sendSubmission(pending); }
async function repeatBatch(batch: GenerationBatch) {
  if (submitting.value) return;
  const pending = prepareCreationSubmission({ prompt: batch.input.prompt, negativePrompt: batch.input.negativePrompt || '', refs: batch.input.refs || [],
    projectId: batch.input.projectId || null, channels: batch.input.channels, source: 'create' }, pendingSubmissions.value, true, newSubmissionKey);
  await sendSubmission(pending);
}
function restorePrimaryChannel(channel: GenerationChannel) {
  selectedEntry.value = `${channel.modelId}::${channel.providerId}::${channel.endpointId || ''}`;
  primaryChannelId.value = channel.id;
  primaryPromptOnly.value = channel.promptOnly;
  const params = channel.params;
  count.value = params.n ?? 1;
  restoreComfyParams(params);
  size.value = params.size || '';
  const custom = /^(\d+)[xX×*](\d+)$/.exec(size.value);
  useCustomSize.value = Boolean(custom && caps.value.customSize && !caps.value.sizes.some(item => item.value === size.value));
  if (custom) { customW.value = Number(custom[1]); customH.value = Number(custom[2]); }
  quality.value = params.quality || 'auto'; format.value = params.format || 'auto'; background.value = params.background || 'auto';
}
function restoreBatch(batch: GenerationBatch) {
  prompt.value = batch.input.prompt; negativePrompt.value = batch.input.negativePrompt || '';
  projectId.value = batch.input.projectId || null;
  generationChannels.value = JSON.parse(JSON.stringify(batch.input.channels));
  refs.value = JSON.parse(JSON.stringify(batch.input.refs || []));
  msg.success('已恢复该批次参数');
}
function openAssistant(operation: LlmOperation) {
  if (operation === 'reverse') { assistantOperation.value = 'reverse'; assistantImage.value = undefined; showAssistant.value = true; return; }
  if (operation !== 'generate') return;
  assistantOperation.value = 'generate';
  assistantImage.value = undefined;
  assistantInlineOpen.value = !assistantInlineOpen.value;
}
function reversePreviewRef() {
  const image = previewRefItem.value; if (!image) return;
  assistantOperation.value = 'reverse'; assistantImage.value = { ...image };
  refPreviewShow.value = false; showAssistant.value = true;
}
async function applyAssistant(value: string, original: string, image?: LlmImageInput) {
  assistantCandidate.value = value; assistantCandidateImage.value = image;
  if (prompt.value !== original) { showAssistantConflict.value = true; return; }
  await confirmAssistant();
}
async function confirmAssistant() {
  prompt.value = assistantCandidate.value; lastOptimized.value = null; showAssistantConflict.value = false;
  const image = assistantCandidateImage.value; assistantCandidateImage.value = undefined;
  if (!image) return;
  try {
    if (!referenceCaps.value.canUseRefs) { msg.warning('提示词已应用，当前渠道不支持参考图'); return; }
    if (image.dataUrl) {
      const response = await post<{ item: RefItem }>('/api/refs', { data: image.dataUrl, name: image.name || '反推参考图' });
      await onPickRefs([response.item]); return;
    }
    const selected = image.imageId ? (await get<{ item: ImageItem }>(`/api/images/${image.imageId}`)).item : null;
    const asset = image.assetId ? (await get<{ item: import('@/types').ReferenceAsset }>(`/api/references/${image.assetId}`)).item : null;
    const refItem = asset ? { kind: 'ref' as const, assetId: asset.id, file: asset.file, url: asset.url, name: asset.name }
      : selected ? { kind: 'image' as const, file: selected.file, url: selected.url, name: selected.file } : image;
    const response = await post<{ ref: RefItem }>('/api/references', { ref: refItem });
    await onPickRefs([response.ref]);
  } catch (error: any) { msg.error(error.message || '参考图添加失败，提示词已应用'); }
}

function generationParams(): GenParams {
  const params: GenParams = { n: count.value };
  if (isComfyProvider.value) {
    params.aspectRatio = aspectRatio.value;
    params.megapixels = megapixels.value ?? Number.NaN;
  } else if (resolvedSize.value) params.size = resolvedSize.value;
  if (caps.value.qualities?.length && quality.value) params.quality = quality.value;
  if (caps.value.formats?.length && format.value) params.format = format.value;
  if (caps.value.backgrounds?.length && background.value) params.background = background.value;
  if (caps.value.seed && seed.value !== null) params.seed = seed.value;
  if (isComfyProvider.value) {
    if (unetName.value) params.unet = unetName.value;
    if (clipName.value) params.clip = clipName.value;
    const sampling = { steps: steps.value, cfg: cfg.value, sampler: sampler.value, scheduler: scheduler.value, denoise: denoise.value };
    for (const field of COMFY_SAMPLING_FIELDS) {
      const value = sampling[field];
      if (value !== null && value !== '') (params as Record<string, unknown>)[field] = value;
    }
  }
  if (caps.value.loras) params.loras = loras.value.map((l) => ({ name: l.name, strength: l.strength ?? Number.NaN }));
  return params;
}

function restoreComfyParams(params: Record<string, unknown>) {
  const resolution = restoreComfyResolution(params, comfyDefaults.value);
  aspectRatio.value = resolution.aspectRatio;
  megapixels.value = resolution.megapixels;
  seed.value = typeof params.seed === 'number' && Number.isSafeInteger(params.seed) && params.seed >= 0 ? params.seed : null;
  unetName.value = typeof params.unet === 'string' && params.unet ? params.unet : null;
  clipName.value = typeof params.clip === 'string' && params.clip ? params.clip : null;
  const sampling = restoreComfySampling(params);
  steps.value = sampling.steps; cfg.value = sampling.cfg; sampler.value = sampling.sampler; scheduler.value = sampling.scheduler; denoise.value = sampling.denoise;
  loras.value = Array.isArray(params.loras) ? params.loras.filter((l: any) => typeof l?.name === 'string' && typeof l.strength === 'number').map((l: any) => ({ name: l.name, strength: l.strength })) : [];
}

/* 模板与预设 */
const filteredTemplates = computed(() => {
  const kw = tplSearch.value.trim().toLowerCase();
  return templates.value.filter((t) => !kw || t.title.toLowerCase().includes(kw) || t.content.toLowerCase().includes(kw));
});

async function openTemplatePicker() {
  const r = await get('/api/prompts');
  templates.value = r.items || [];
  showTemplates.value = true;
}

function extractVars(text: string): string[] {
  const set = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) set.add(m[1].trim());
  return [...set];
}

const renderedTemplate = computed(() => {
  if (!activeTpl.value) return '';
  return activeTpl.value.content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, k) => varValues.value[k.trim()] || `{{${k.trim()}}}`);
});

function pickTemplate(tpl: PromptTemplate) {
  showTemplates.value = false;
  const vars = extractVars(tpl.content);
  if (vars.length) {
    activeTpl.value = tpl;
    tplVars.value = vars;
    varValues.value = Object.fromEntries(vars.map((v) => [v, '']));
    showVarModal.value = true;
  } else {
    prompt.value = tpl.content;
    if (tpl.negative && referenceCaps.value.canUseNegative) negativePrompt.value = tpl.negative;
    patch(`/api/prompts/${tpl.id}`, { bumpUse: true }).catch(() => {});
  }
}

function applyTemplate() {
  if (!activeTpl.value) return;
  prompt.value = renderedTemplate.value;
  if (activeTpl.value.negative && referenceCaps.value.canUseNegative) negativePrompt.value = activeTpl.value.negative;
  patch(`/api/prompts/${activeTpl.value.id}`, { bumpUse: true }).catch(() => {});
  showVarModal.value = false;
}

async function loadPresets() {
  try {
    const r = await get('/api/presets');
    presets.value = r.items || [];
  } catch { /* ignore */ }
}

const presetDropdownOptions = computed(() => [
  { label: '+ 保存当前参数为预设', key: '__save' },
  { type: 'divider', key: 'd1' },
  ...presets.value.map((p) => ({ label: p.name, key: p.id })),
]);

function onPresetSelect(key: string) {
  if (key === '__save') {
    newPresetName.value = '';
    showSavePreset.value = true;
    return;
  }
  const p = presets.value.find((x) => x.id === key);
  if (!p) return;
  if (p.model_id) selectModelAndProvider(p.model_id, null);
  const pr = p.params || {};
  restoreComfyParams(pr);
  if (pr.size) size.value = String(pr.size);
  if (pr.n) count.value = Math.min(caps.value.maxCount || 1, Number(pr.n) || 1);
  if (pr.quality) quality.value = String(pr.quality);
  if (pr.format) format.value = String(pr.format);
  if (pr.background) background.value = String(pr.background);
  msg.success(`已应用预设「${p.name}」`);
}

async function savePreset() {
  if (!newPresetName.value.trim()) return msg.warning('请输入预设名称');
  await post('/api/presets', {
    name: newPresetName.value.trim(),
    modelId: currentModel.value?.id || null,
    params: generationParams(),
  });
  showSavePreset.value = false;
  await loadPresets();
  msg.success('参数预设已保存');
}

function selectModelAndProvider(mid?: string | null, pid?: string | null, mname?: string) {
  const m = (mid && studio.modelMap.get(mid)) || (mname && studio.models.find((x) => x.name === mname)) || null;
  if (!m) return;
  const entry = resolveCreationEntry(allEntryValues.value, m.id, pid);
  if (entry) selectedEntry.value = entry;
}

function providerName(id: string) { return studio.providerMap.get(id)?.name || id; }
function statusText(s: string) {
  const m: Record<string, string> = { queued: '排队中', running: '生成中', paused: '已暂停', succeeded: '已完成', failed: '失败', canceled: '已取消' };
  return m[s] || s;
}
function statusType(s: string): any {
  const m: Record<string, string> = { queued: 'default', running: 'info', paused: 'warning', succeeded: 'success', failed: 'error', canceled: 'default' };
  return m[s] || 'default';
}
function liveElapsed(t: TaskItem) {
  if (t.status === 'running' && t.startedAt) return Math.max(0, nowTick.value - new Date(t.startedAt).getTime());
  return t.elapsed || 0;
}
function progressPct(t: TaskItem) {
  if (t.status === 'queued') return 8;
  const est = t.estimateMs || 45000;
  return Math.min(95, Math.max(12, Math.round((liveElapsed(t) / est) * 90)));
}

async function cancel(id: string) { await post(`/api/tasks/${id}/cancel`); }
async function retry(id: string) { await post(`/api/tasks/${id}/retry`); }

async function quickPullTask(t: TaskItem) {
  if (pullingTaskIds.has(t.id)) return;
  pullingTaskIds.add(t.id);
  try {
    const r = await post(`/api/tasks/${t.id}/pull`);
    if (r.facets) studio.facets = r.facets;
    const count = r.images?.length || 0;
    if (r.failed?.length) {
      msg.warning(`已拉取 ${count} 张，另有 ${r.failed.length} 张失败`);
    } else {
      msg.success(`已拉取 ${count} 张结果图到本地图库`);
    }
    await studio.refreshTasks();
    loadRecent();
  } catch (err: any) {
    msg.error(err?.message || '拉取失败');
  } finally {
    pullingTaskIds.delete(t.id);
  }
}

function openPullModal(t: TaskItem | null) {
  pullModalTask.value = t;
  pullModalVisible.value = true;
}

function onPulled() {
  studio.refreshTasks();
  loadRecent();
}

function copyTaskPrompt(text: string) {
  copyToClipboard(text).then(() => msg.success('提示词已复制'));
}

function reuseTask(t: TaskItem) {
  applyHandoff({
    prompt: t.prompt,
    negativePrompt: t.negativePrompt,
    modelId: t.modelId,
    modelName: t.modelName,
    providerId: t.forcedProvider || t.providerId,
    params: t.params,
    refs: t.refs,
    projectId: t.projectId,
  });
  msg.success('已复用该任务参数');
}

function openDetail(id: number, list: ImageItem[]) {
  detailId.value = id;
  detailItems.value = list;
  detailVisible.value = true;
}

function onDetailUpdated(updated: ImageItem) {
  const idx = recentImages.value.findIndex((i) => i.id === updated.id);
  if (idx >= 0) {
    const next = [...recentImages.value];
    next[idx] = { ...next[idx], ...updated };
    recentImages.value = next;
  }
}

function onDetailDeleted({ id }: { id: number; action: 'trash' | 'restore' | 'purge' }) {
  recentImages.value = recentImages.value.filter((i) => i.id !== id);
  recentTotal.value = Math.max(0, recentTotal.value - 1);
  detailItems.value = detailItems.value.filter((i) => i.id !== id);
  for (const t of studio.tasks) {
    if (t.images?.length) t.images = t.images.filter((i) => i.id !== id);
  }
  batchRecords.value = batchRecords.value.map(batch => ({ ...batch, items: batch.items.map(item => ({ ...item,
    task: item.task ? { ...item.task, images: item.task.images?.filter(image => image.id !== id) } : null,
    history: item.history.map(history => ({ ...history, task: history.task ? { ...history.task, images: history.task.images?.filter(image => image.id !== id) } : null })),
  })) }));
}

async function trashOneImage(img: ImageItem) {
  try {
    const r = await post('/api/images/batch', { ids: [img.id], action: 'trash' });
    if (r.facets) studio.facets = r.facets;
    onDetailDeleted({ id: img.id, action: 'trash' });
    msg.success('已移入回收站');
  } catch (err: any) {
    msg.error(err.message || '删除失败');
  }
}

async function removeTask(id: string) {
  await del(`/api/tasks/${id}`);
  await studio.refreshTasks();
  msg.success('任务记录已删除');
}

function openSaveTpl() {
  const text = prompt.value.trim();
  if (!text) return;
  const firstLine = cleanPrompt(text).split('\n').find((l) => l.trim()) || '未命名模板';
  tplTitle.value = firstLine.slice(0, 24);
  tplCategory.value = '';
  showSaveTpl.value = true;
}

async function saveAsTemplate() {
  const content = prompt.value.trim();
  if (!content) return;
  savingTpl.value = true;
  try {
    await post('/api/prompts', {
      title: tplTitle.value.trim() || '未命名模板',
      category: tplCategory.value.trim() || '默认',
      content,
    });
    msg.success('已保存为提示词模板');
    showSaveTpl.value = false;
  } catch (err: any) {
    msg.error(err?.message || '保存失败');
  } finally {
    savingTpl.value = false;
  }
}

watch([recentPage, recentMode], () => {
  if (recentMode.value !== 'pages') return;
  resultsScrollRef.value?.scrollTo({ top: 0 });
});

function applyHandoff(d: ReturnType<typeof studio.consumeDraft>) {
  if (!d) return;
  if (d.modelId || d.providerId || d.modelName || d.params) {
    secondaryChannels.value = []; primaryPromptOnly.value = false;
    selectModelAndProvider(d.modelId, d.providerId, d.modelName);
  }
  if (d.prompt !== undefined) prompt.value = d.prompt;
  if (d.negativePrompt !== undefined) negativePrompt.value = d.negativePrompt;
  if (d.projectId !== undefined) projectId.value = d.projectId;
  if (d.params) {
    restoreComfyParams(d.params);
    if (d.params.size) {
      const sv = String(d.params.size);
      const inList = (caps.value.sizes || []).some((s) => s.value === sv);
      if (inList) {
        useCustomSize.value = false;
        size.value = sv;
      } else if (caps.value.customSize && /^(\d+)x(\d+)$/i.test(sv)) {
        const [, w, h] = /^(\d+)x(\d+)$/i.exec(sv)!;
        useCustomSize.value = true;
        customW.value = Number(w);
        customH.value = Number(h);
      }
    }
    if (d.params.n) count.value = Math.min(caps.value.maxCount || 4, Number(d.params.n) || 1);
    if (d.params.quality) quality.value = String(d.params.quality);
    if (d.params.format) format.value = String(d.params.format);
    if (d.params.background) background.value = String(d.params.background);
  }
  if (Array.isArray(d.refs)) {
    refs.value = d.refs.slice();
  }
}

let offImg: (() => void) | null = null;
let offCreateDraft: (() => void) | null = null;

onMounted(() => {
  offCreateDraft = studio.onCreateDraft(() => {
    if (createActive && router.currentRoute.value.path === '/create') applyHandoff(studio.consumeDraft());
  });
  try {
    const saved = JSON.parse(localStorage.getItem('lumina.create.v2') || '{}');
    if (saved.selectedEntry) {
      const matching = allEntryValues.value.find(value => value === saved.selectedEntry || value.startsWith(`${saved.selectedEntry}::`));
      if (matching) selectedEntry.value = matching;
    }
    if (typeof saved.prompt === 'string') prompt.value = saved.prompt;
    if (saved.size) size.value = saved.size;
    if (saved.count) count.value = Number(saved.count) || 1;
    if (saved.quality) quality.value = saved.quality;
    if (saved.format) format.value = saved.format;
    if (saved.background) background.value = saved.background;
    if (saved.projectId) projectId.value = saved.projectId;
    if (typeof saved.negativePrompt === 'string') negativePrompt.value = saved.negativePrompt;
    if (Array.isArray(saved.secondaryChannels)) secondaryChannels.value = saved.secondaryChannels;
    primaryPromptOnly.value = false;
    if (typeof saved.primaryChannelId === 'string') primaryChannelId.value = saved.primaryChannelId;
    if (Array.isArray(saved.refs)) refs.value = saved.refs;
    useCustomSize.value = Boolean(saved.useCustomSize);
    if (saved.customW) customW.value = saved.customW;
    if (saved.customH) customH.value = saved.customH;
    restoreComfyParams(saved);
    const pending = JSON.parse(localStorage.getItem('lumina.create.pending') || '[]');
    if (Array.isArray(pending)) pendingSubmissions.value = pending.filter(item => item?.submissionKey && item?.fingerprint && Array.isArray(item?.body?.channels));
  } catch { /* ignore */ }
  if (!selectedEntry.value && allEntryValues.value.length) selectedEntry.value = allEntryValues.value[0];
  applyHandoff(studio.consumeDraft());
  if (studio.tasks.length) feedTab.value = 'tasks';
  loadPresets();
  loadCommonReferences();
  loadRecent();
  void loadBatches();
  batchTimer = setInterval(() => { if (createActive) void loadBatches(); }, 3000);
  if (resultsScrollRef.value) {
    resultsWidth.value = resultsScrollRef.value.clientWidth || 1080;
    resultsRO = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 0) resultsWidth.value = e.contentRect.width;
      }
    });
    resultsRO.observe(resultsScrollRef.value);
  }
  offImg = studio.onImagesCreated(() => {
    if (createActive) loadRecent();
    else recentDirtyWhileAway = true;
  });
  clockTimer = setInterval(() => {
    if (createActive && studio.stats.running > 0) nowTick.value = Date.now();
  }, 1000);
});

onActivated(() => {
  createActive = true;
  void loadBatches();
  loadCommonReferences();
  applyHandoff(studio.consumeDraft());
  if (recentDirtyWhileAway) {
    recentDirtyWhileAway = false;
    loadRecent();
  }
});

onDeactivated(() => {
  createActive = false;
});

onUnmounted(() => {
  promptEditToken += 1;
  clearInterval(clockTimer);
  if (batchTimer) clearInterval(batchTimer);
  offImg?.();
  offCreateDraft?.();
  resultsRO?.disconnect();
  window.removeEventListener('resize', onWinResize);
});
</script>

<style scoped>
.creation-channel-summary,.creation-pending { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--pc-text-3); }
.creation-channel-summary { border-top: 1px solid var(--pc-border); padding-top: 10px; }
.creation-pending { padding: 12px; margin-bottom: 14px; border: 1px solid var(--pc-border); border-radius: 10px; }
.creation-channel-error { color: var(--pc-danger, #d64e5a); font-size: 12px; margin: 4px 0; overflow-wrap: anywhere; }
.assistant-conflict { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.assistant-conflict pre { white-space: pre-wrap; font-family: inherit; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
@media(max-width:700px) { .assistant-conflict { grid-template-columns: 1fr; } }
.idea-filters{display:grid;grid-template-columns:1fr 1fr auto;align-items:center;gap:10px;margin-bottom:16px}.idea-title{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px;font-size:13px}.idea-body{white-space:pre-wrap;overflow-wrap:anywhere;max-height:42vh;overflow:auto;padding:14px;border:1px solid var(--pc-border);background:var(--pc-surface);border-radius:8px;font-size:13px;line-height:1.8}.idea-help{font-size:12px;margin:12px 0 0}.idea-empty{padding:32px 12px;line-height:1.8;display:flex;gap:10px;align-items:center;flex-direction:column}.idea-footer{display:flex;gap:8px;justify-content:flex-end}.idea-images{display:flex;gap:8px;margin-top:12px;overflow:auto}.idea-images img{width:120px;height:90px;object-fit:contain;border-radius:6px;background:var(--pc-surface)}@media(max-width:560px){.idea-filters{grid-template-columns:1fr}.idea-images img{width:90px;height:70px}}
.prompt-result-status { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--pc-text-3); }
.prompt-result-status > button:not(.n-button) { display: flex; padding: 3px; color: inherit; background: none; border: 0; cursor: pointer; }
.create-shell {
  height: 100%;
  width: 100%;
  max-width: 1360px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

/* 顶部一体化创作盒 */
.composer-box {
  flex-shrink: 0;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.composer-box:focus-within {
  border-color: rgba(var(--pc-primary-rgb), 0.55);
  box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.12), var(--pc-shadow);
}

.composer-box.dragging {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.08);
}

.composer-top {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 0;
}

.ref-inline-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.ref-pill {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 8px;
  overflow: hidden;
  border: 1.5px solid var(--pc-border-strong);
  flex-shrink: 0;
  cursor: pointer;
  transition: transform 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.ref-pill:hover {
  border-color: var(--pc-primary);
  transform: translateY(-1px);
}

.ref-pill.drag-src {
  opacity: 0.45;
  transform: scale(0.95);
}

.ref-pill.drag-over {
  border-color: var(--pc-accent);
  box-shadow: 0 0 0 2px rgba(6, 182, 212, 0.35);
}

.ref-order-tag {
  position: absolute;
  left: 2px;
  bottom: 2px;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 4px;
  background: rgba(10, 12, 18, 0.78);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.ref-preview-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--pc-stage);
  border-radius: 10px;
  padding: 12px;
  max-height: 68vh;
  overflow: hidden;
}

.ref-preview-stage img {
  max-width: 100%;
  max-height: calc(68vh - 24px);
  object-fit: contain;
  border-radius: 6px;
  display: block;
}

.ref-pill img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ref-pill-del {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  border: none;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.ref-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px dashed var(--pc-border-strong);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.ref-trigger.subtle {
  border-style: solid;
  border-color: var(--pc-border);
}

.ref-trigger:hover {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}

.ref-clear {
  border: none;
  background: transparent;
  color: #fb7185;
  font-size: 12px;
  cursor: pointer;
}

.ref-right-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding-left: 10px;
  border-left: 1px solid var(--pc-border);
}

.ref-right-tools.no-refs {
  padding-left: 0;
  border-left: none;
}

.prompt-area {
  position: relative;
  display: flex;
}

.prompt-input {
  width: 100%;
  min-height: 76px;
  max-height: 62vh;
  resize: none;
  overflow-y: auto;
  border: none;
  outline: none;
  background: transparent;
  color: var(--pc-text);
  font-size: 14px;
  line-height: 1.6;
  font-family: inherit;
  padding-right: 24px;
  padding-bottom: 34px;
}

.prompt-assistant-actions {
  position: absolute;
  right: 10px;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.prompt-undo-btn {
  border: none;
  background: transparent;
  color: var(--pc-text-3);
  font-size: 11px;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
}

.prompt-undo-btn:hover {
  color: var(--pc-text);
  background: var(--pc-surface-2);
}

.prompt-inspire-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: auto;
  height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 12px;
  white-space: nowrap;
  border: 1px solid rgba(var(--pc-primary-rgb), 0.35);
  background: rgba(var(--pc-primary-rgb), 0.14);
  color: var(--pc-primary);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}

.prompt-inspire-btn:hover:not(:disabled) {
  background: rgba(var(--pc-primary-rgb), 0.24);
  border-color: var(--pc-primary);
  transform: translateY(-1px);
}

.prompt-inspire-btn:disabled {
  opacity: 0.68;
  cursor: default;
}

.prompt-inspire-btn.is-busy svg {
  animation: inspire-spin 1.1s linear infinite;
}

@keyframes inspire-spin {
  to { transform: rotate(360deg); }
}

.prompt-input::placeholder {
  color: var(--pc-text-3);
}

.tool-active {
  color: var(--pc-primary) !important;
}

.composer-assistant {
  padding-top: 10px;
  border-top: 1px solid var(--pc-border);
  max-height: 48vh;
  overflow-y: auto;
  padding-right: 4px;
}

.clear-prompt-btn {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--pc-text-3);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.clear-prompt-btn:hover {
  color: var(--pc-text);
  background: var(--pc-surface-2);
}

.neg-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
}

.neg-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-text-3);
  flex-shrink: 0;
}

.neg-input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--pc-text);
  font-size: 13px;
  font-family: inherit;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--pc-border);
}

.toolbar-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.model-select {
  width: 200px;
}

.pill-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--pc-border-strong);
  background: var(--pc-surface-2);
  color: var(--pc-text);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.pill-control:hover {
  border-color: var(--pc-primary);
}

.pill-main {
  font-weight: 600;
}

.pill-sub {
  font-size: 11px;
  color: var(--pc-text-3);
}

.mini-ratio {
  display: inline-block;
  border: 1.5px solid var(--pc-primary);
  border-radius: 2px;
  flex-shrink: 0;
}

.mini-ratio.dashed {
  border-style: dashed;
}

.toolbar-submit {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 12px;
  border-left: 1px solid var(--pc-border);
}

.comfy-resolution-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--pc-text-2);
  font-size: 12px;
  white-space: nowrap;
}

.comfy-controls {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--pc-border);
  font-size: 12px;
}

.comfy-assets { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-width: 0; }
.comfy-asset-field { display: flex; align-items: center; gap: 6px; color: var(--pc-text-2); min-width: 0; }
.comfy-asset-field > span { white-space: nowrap; }
.comfy-asset-field .n-select { width: 220px; max-width: 46vw; }
.comfy-sampling { flex: 1 1 320px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.comfy-sampling-heading { display: flex; align-items: center; gap: 8px; color: var(--pc-text-2); }
.comfy-sampling-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.comfy-sampling-field { display: inline-flex; align-items: center; gap: 6px; color: var(--pc-text-2); white-space: nowrap; }
.comfy-sampling-field .n-input-number { width: 92px; }
.comfy-sampling-select .n-select { width: 136px; }
.comfy-seed {
  display: flex;
  align-items: center;
  gap: 8px;
}

.comfy-seed .n-input-number { width: 170px; }
.comfy-loras { flex: 1; min-width: 260px; display: flex; flex-direction: column; gap: 6px; }

/* ComfyUI 参数较多：模型/种子独占一行，采样参数整行展开，LoRA 放在末尾，避免挤在窄列里折行 */
.comfy-controls-comfy {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas:
    "assets seed"
    "sampling sampling"
    "loras loras";
  align-items: center;
  gap: 10px 16px;
}
.comfy-controls-comfy .comfy-assets { grid-area: assets; flex-wrap: nowrap; gap: 14px; }
.comfy-controls-comfy .comfy-asset-field { flex: 1 1 0; }
.comfy-controls-comfy .comfy-asset-field .n-select { flex: 1 1 0; width: auto; min-width: 0; max-width: none; }
.comfy-controls-comfy .comfy-sampling { grid-area: sampling; flex: none; width: 100%; flex-direction: row; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.comfy-controls-comfy .comfy-sampling-heading { flex-shrink: 0; }
.comfy-controls-comfy .comfy-sampling-row { flex: 1 1 420px; gap: 8px 14px; }
.comfy-controls-comfy .comfy-seed { grid-area: seed; justify-self: end; }
.comfy-controls-comfy .comfy-loras { grid-area: loras; min-width: 0; }
@media (max-width: 760px) {
  .comfy-controls-comfy {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: "assets" "seed" "sampling" "loras";
  }
  .comfy-controls-comfy .comfy-assets { flex-wrap: wrap; }
  .comfy-controls-comfy .comfy-seed { justify-self: start; }
}
.comfy-lora-heading, .comfy-lora-row { display: flex; align-items: center; gap: 8px; }
.comfy-lora-row .n-select { flex: 1; min-width: 0; }
.comfy-lora-row .n-input-number { width: 96px; flex-shrink: 0; }
.comfy-lora-error { color: #fb7185; }

.gen-primary-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 20px;
  border: none;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--pc-primary), var(--pc-accent));
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 8px 22px -6px rgba(var(--pc-primary-rgb), 0.6);
  transition: transform 0.14s ease, filter 0.14s ease;
}

.gen-primary-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  filter: brightness(1.08);
}

.gen-primary-btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

/* 尺寸弹出面板 */
.size-pop {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 360px;
  overflow-y: auto;
}

.size-grp {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.size-grp-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--pc-text-3);
}

.size-pop-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}

.size-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 6px;
  border-radius: 8px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  cursor: pointer;
}

.size-tile:hover {
  border-color: var(--pc-border-strong);
  color: var(--pc-text);
}

.size-tile.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
}

.tile-label { font-size: 12px; font-weight: 600; }
.tile-val { font-size: 11px; opacity: 0.72; }

.custom-size-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--pc-border);
}

/* 下方结果展示区 */
.results-area {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.back-top-btn {
  position: absolute;
  right: 18px;
  bottom: 18px;
  z-index: 8;
  width: 38px;
  height: 38px;
  border-radius: 999px;
  color: var(--pc-text);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.back-top-btn:hover {
  transform: translateY(-2px);
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}

.results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--pc-border);
}

.res-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
}

.res-tabs {
  display: flex;
  gap: 6px;
}

.tab-chip {
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}

.tab-chip.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.15);
  color: var(--pc-primary);
  font-weight: 600;
}

.results-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
}

.task-feed {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.feed-card {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.feed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.feed-badges, .feed-ops {
  display: flex;
  align-items: center;
  gap: 8px;
}

.feed-prompt {
  font-size: 13px;
  line-height: 1.5;
}

.feed-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.feed-warning {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.feed-error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(244, 63, 94, 0.12);
  color: #fb7185;
  font-size: 13px;
}

.feed-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
}

.result-card {
  position: relative;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--pc-border);
  cursor: pointer;
  background: var(--pc-stage);
}

.result-card img {
  width: 100%;
  display: block;
  object-fit: cover;
  max-height: 360px;
}

/* 最近作品瀑布流（最短列网格，按最新优先从左到右排列） */
.recent-masonry {
  display: grid;
  gap: 12px;
  align-items: start;
}

.recent-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.res-all-link {
  font-size: 12px;
  color: var(--pc-primary);
  text-decoration: none;
  padding: 0 2px;
}

.res-all-link:hover {
  text-decoration: underline;
}

.recent-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 14px 0 6px;
  flex-wrap: wrap;
}

.recent-more-link {
  font-size: 12px;
  color: var(--pc-primary);
  text-decoration: none;
}

.recent-more-link:hover {
  text-decoration: underline;
}

.stpl {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.stpl-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.stpl-label {
  width: 36px;
  flex-shrink: 0;
  padding-top: 6px;
  font-size: 12px;
  color: var(--pc-text-2);
}

.stpl-row > :not(.stpl-label) {
  flex: 1;
  min-width: 0;
}

.stpl-preview {
  max-height: 160px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--pc-text-2);
}

.stpl-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.recent-card {
  position: relative;
  width: 100%;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: 220px 280px;
}

.recent-card img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.25s ease;
}

.recent-card:hover img {
  transform: scale(1.03);
}

.card-ov {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.result-card:hover .card-ov, .recent-card:hover .card-ov {
  opacity: 1;
}

.ov-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: none;
  background: rgba(15, 18, 28, 0.78);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  text-decoration: none;
}

.ov-btn:hover {
  background: var(--pc-primary);
}

.ov-btn.danger:hover {
  background: #ef4444;
}

.saved-pill {
  position: absolute;
  bottom: 8px;
  left: 8px;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.88);
  color: #fff;
  font-weight: 600;
}

.recent-meta {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 20px 10px 8px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.8));
  color: #fff;
  font-size: 12px;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.recent-card:hover .recent-meta {
  opacity: 1;
}

.empty-stage {
  height: 240px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.tpl-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 440px;
  overflow-y: auto;
}

.tpl-card {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tpl-card:hover { border-color: var(--pc-primary); }
.tpl-head { display: flex; justify-content: space-between; align-items: center; }

.preview-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow-y: auto;
}
</style>
