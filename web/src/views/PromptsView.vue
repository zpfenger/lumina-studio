<template>
  <div class="page-wrap glass-panel">
    <div class="page-title-row">
      <div class="page-title">
        <BookMarked :size="20" style="color:var(--pc-primary)" />
        <span>提示词中心</span>
      </div>
      <div class="header-ops">
        <n-button v-if="tab === 'templates'" size="small" secondary @click="openAssistant('generate')">AI 生成提示词</n-button>
        <n-button v-if="tab === 'templates'" size="small" secondary @click="openAssistant('reverse')">从图片反推</n-button>
        <n-button v-if="tab === 'sources'" size="small" secondary @click="openSourceEditor()">
          <template #icon><Plus :size="14" /></template>新增来源
        </n-button>
        <n-button size="small" secondary :loading="syncAllLoading" :disabled="!sources.length || sources.some(s => s.status === 'syncing')" @click="syncAllSources">
          <template #icon><RefreshCw :size="14" /></template>拉取全部来源
        </n-button>
        <n-button type="primary" size="small" @click="openEditor()">
          <template #icon><Plus :size="14" /></template>新增提示词
        </n-button>
      </div>
    </div>

    <n-tabs v-model:value="tab" type="segment" size="small" class="page-tabs">
      <n-tab name="templates" :tab="`提示词库 (${promptTotal})`" />
      <n-tab name="sources" :tab="`提示词来源 (${sources.length})`" />
      <n-tab name="presets" :tab="`常用参数组合 (${presets.length})`" />
      <n-tab name="history" tab="一键复用历史任务" />
    </n-tabs>

    <!-- Tab 1: 提示词模板库 -->
    <template v-if="tab === 'templates'">
      <div class="bar">
        <n-input v-model:value="search" size="small" clearable placeholder="搜索模板名称或内容…" style="width:260px" @update:value="debouncedLoadPrompts">
          <template #prefix><Search :size="14" /></template>
        </n-input>
        <n-select v-model:value="sourceFilter" size="small" :options="sourceOptions" placeholder="全部来源" style="width: 220px" @update:value="reloadPrompts" />
        <button class="cat-pill" :class="{ active: favoritesOnly }" @click="favoritesOnly = !favoritesOnly; reloadPrompts()"><Star :size="12" />我的收藏</button>
        <span class="prompt-library-count">{{ promptTotal }} 条提示词</span>
      </div>
      <div v-if="categories.length" class="category-bar">
        <div class="cat-pills">
          <button class="cat-pill" :class="{ active: !category }" @click="category = ''; reloadPrompts()">全部</button>
          <button
            v-for="c in categories"
            :key="c.v"
            class="cat-pill"
            :class="{ active: category === c.v }"
            @click="category = c.v; reloadPrompts()"
          >
            {{ c.v }} ({{ c.n }})
          </button>
        </div>
      </div>

      <div ref="templatesScroll" class="page-scroll" @scroll="onTabScroll('templates', $event)">
        <div class="library-selection">
          <n-checkbox :checked="Boolean(prompts.length && prompts.every(p => selectedPromptIds.has(p.id)))" :indeterminate="selectedPromptIds.size > 0 && selectedPromptIds.size < prompts.length" :disabled="!prompts.length" @update:checked="selectVisiblePrompts">选择当前已显示</n-checkbox>
          <span class="muted-3">已选 {{ selectedPrompts.length }} 条</span>
          <n-button secondary :loading="bulkTranslating" :disabled="!selectedPrompts.length || bulkTranslating || translationsRestoring" @click="translateSelected">翻译所选</n-button>
          <n-button v-if="selectedPromptIds.size" text @click="selectedPromptIds = new Set()">清除选择</n-button>
          <span class="selection-help">翻译直接执行，中文独立保存</span>
        </div>
        <div v-if="translationRestoreError" class="card-translation-error"><span>翻译任务恢复失败：{{ translationRestoreError }}。创建新翻译前会再次检查已有任务。</span><n-button text size="small" @click="ensureTranslationTasksRestored().catch(() => {})">重试恢复</n-button></div>
        <section v-if="translationRows.length" class="translation-workspace" aria-label="翻译任务">
          <div class="translation-workspace-head">
            <div><strong>翻译任务</strong><span role="status">已保存 {{ translationSummary.succeeded }} · 进行中 {{ translationSummary.pending }} · 失败 {{ translationSummary.failed }}{{ translationSummary.canceled ? ` · 取消 ${translationSummary.canceled}` : '' }}</span></div>
            <div class="translation-workspace-actions"><n-button v-if="translationSummary.failed" size="small" secondary @click="retryFailedTranslations">重试失败</n-button><n-button v-if="translationSummary.pending" size="small" @click="cancelTranslations">取消未完成</n-button><n-button text size="small" @click="translationTasksExpanded = !translationTasksExpanded">{{ translationTasksExpanded ? '收起任务' : '展开任务' }}</n-button></div>
          </div>
          <div v-if="translationTasksExpanded" class="translation-task-list">
            <div v-for="row in translationRows" :key="row.id" class="translation-task-row">
              <div><strong>{{ row.title }}</strong><span :class="{ 'inline-error': row.error }">{{ row.error || translationStatus(row) }}</span></div>
              <n-button v-if="row.status === 'succeeded'" size="small" text type="primary" @click="showInlineTranslation(row.id)">查看对照</n-button>
              <n-button v-if="['failed','canceled','not-submitted'].includes(row.status)" size="small" secondary :disabled="row.busy" @click="retryTranslation(row.id)">重试</n-button>
              <n-button v-if="row.error && /尚未配置|密钥|停用|模型.*不存在/.test(row.error)" size="small" text @click="openLlmSettings">设置 LLM</n-button>
            </div>
          </div>
        </section>
        <div v-if="promptsLoading && !prompts.length" class="loading-wrap"><n-spin size="medium" /><span>正在加载提示词…</span></div>
        <div v-else-if="promptsError && !prompts.length" class="empty-wrap">
          <EmptyState :icon="BookMarked" title="提示词加载失败" :hint="promptsError"><n-button size="small" secondary @click="reloadPrompts()">重试</n-button></EmptyState>
        </div>
        <div v-else-if="!prompts.length" class="empty-wrap">
          <EmptyState
            :icon="BookMarked"
            :title="hasFilters ? '没有匹配的提示词' : '还没有提示词'"
            :hint="hasFilters ? '换个关键词或清空筛选后再看。' : '新增自己的提示词，或到内置来源拉取图片与提示词。'"
          >
            <n-button v-if="hasFilters" size="small" secondary @click="clearFilters">
              清空筛选
            </n-button>
            <template v-else><n-button size="small" type="primary" @click="openEditor()">新增提示词</n-button><n-button size="small" secondary @click="tab = 'sources'">浏览内置来源</n-button></template>
          </EmptyState>
        </div>
        <div v-else class="tpl-grid">
          <div v-for="p in prompts" :key="p.id" class="tpl-card glass-subtle">
            <button v-if="p.images?.length" class="prompt-cover" :aria-label="`查看 ${p.title}`" @click="openDetail(p)">
              <img :src="p.images[0]" :alt="p.title" loading="lazy" decoding="async" @error="onImageError" />
              <span v-if="p.images.length > 1" class="image-count">{{ p.images.length }} 张图片</span>
            </button>
            <div class="tpl-top">
              <n-checkbox :checked="selectedPromptIds.has(p.id)" :aria-label="`选择${p.title}`" @update:checked="(value: boolean) => togglePromptSelection(p.id, value)" />
              <div class="tpl-title-wrap">
                <button class="tpl-title title-button" :title="p.title" @click="openDetail(p)">{{ p.title }}</button>
                <n-tag v-if="p.category && p.category !== p.title" size="tiny" :bordered="false">{{ p.category }}</n-tag>
                <n-tag v-if="extractVars(p.content).length" size="tiny" type="info" :bordered="false">
                  {{ extractVars(p.content).length }} 变量
                </n-tag>
              </div>
              <button class="ico-btn" :class="{ fav: p.favorite }" title="收藏" @click="toggleFav(p)">
                <Star :size="14" :fill="p.favorite ? 'currentColor' : 'none'" />
              </button>
            </div>

            <div class="card-language-tools">
              <div class="card-language-switch"><button :class="{ active: !cardLanguages[p.id] || cardLanguages[p.id] === 'original' }" @click="cardLanguages[p.id] = 'original'">原文</button><button v-if="promptTranslations[p.id]?.content" :class="{ active: cardLanguages[p.id] === 'both' }" @click="cardLanguages[p.id] = cardLanguages[p.id] === 'both' ? 'original' : 'both'">中文对照</button></div>
              <n-button size="small" text type="primary" :loading="isTranslating(p.id)" :disabled="isTranslating(p.id) || translationsRestoring" @click="translatePrompt(p)">{{ isTranslating(p.id) ? '翻译中' : translationTasks[p.id]?.status === 'failed' ? '重试翻译' : promptTranslations[p.id]?.content ? '重新翻译' : '翻译中文' }}</n-button>
            </div>
            <div v-if="cardLanguages[p.id] === 'both' && promptTranslations[p.id]?.content" class="card-compare"><div><span>原文</span><p>{{ p.content }}</p></div><div><span>中文译文{{ promptTranslations[p.id]?.stale ? ' · 原文已更新' : '' }}</span><p>{{ promptTranslations[p.id].content }}</p><n-button text size="tiny" @click="copy(promptTranslations[p.id].content)">复制中文</n-button></div></div>
            <div v-else class="tpl-body line-clamp-3">{{ p.content }}</div>
            <div v-if="translationTasks[p.id]?.error" class="card-translation-error"><span>{{ translationTasks[p.id].error }}</span><n-button v-if="/尚未配置|密钥|停用|模型.*不存在/.test(translationTasks[p.id].error)" text size="tiny" @click="openLlmSettings">LLM 设置</n-button></div>
            <span v-else-if="translationTasks[p.id]" class="card-translation-status" role="status">{{ translationStatus(translationTasks[p.id]) }}</span>
            <div v-if="p.negative" class="tpl-neg line-clamp-2">负面：{{ p.negative }}</div>
            <div class="prompt-origin">
              <a v-if="safeExternalUrl(p.sourceUrl)" :href="safeExternalUrl(p.sourceUrl)" target="_blank" rel="noopener noreferrer">{{ p.sourceName || '原始来源' }}<ExternalLink :size="11" /></a>
              <span v-else>{{ p.sourceName || '个人提示词' }}</span>
              <span v-if="p.localEdited" class="local-edited">已本地编辑</span>
            </div>
            <time class="prompt-created" :datetime="p.created_at">创建于 {{ fmtTime(p.created_at) }}</time>

            <div class="tpl-foot">
              <span class="muted-3" style="font-size: 11px">使用 {{ p.use_count || 0 }} 次</span>
              <div class="tpl-ops">
                <n-button size="tiny" type="primary" @click="useTemplate(p)">使用</n-button>
                <n-button size="tiny" secondary @click="openEditor(p)">编辑</n-button>
                <n-dropdown trigger="click" :options="cardMenuOptions" @select="(key: string) => onCardAction(key, p)">
                  <n-button size="tiny" quaternary title="更多操作"><MoreHorizontal :size="16" /></n-button>
                </n-dropdown>
              </div>
            </div>
          </div>
        </div>
        <div v-if="prompts.length" class="load-more">
          <PagerBar
            :mode="pagerMode"
            :page="pagerPage"
            :last-page="pagerLastPage"
            :total-pages="pagerTotalPages"
            :total="promptTotal"
            :loaded-count="prompts.length"
            :page-size="pagerPageSize"
            :page-sizes="pagerPageSizes"
            :has-more="hasMore"
            :loading="promptsLoading"
            :loading-more="promptsLoadingMore"
            @update:mode="setPagerMode"
            @update:page="goPage"
            @update:page-size="setPageSize"
            @more="loadMore"
          />
          <span v-if="promptsError" class="inline-error">{{ promptsError }}</span>
        </div>
      </div>
    </template>

    <template v-else-if="tab === 'sources'">
      <div class="source-bar">
        <span class="muted-3">共 {{ sources.length }} 个来源 · 已收录 {{ sources.reduce((sum, s) => sum + s.totalCount, 0) }} 条</span>
        <n-button size="small" type="primary" @click="openSourceEditor()">
          <template #icon><Plus :size="14" /></template>新增来源
        </n-button>
      </div>
      <div ref="sourcesScroll" class="page-scroll" @scroll="onTabScroll('sources', $event)">
        <div v-if="sourcesLoading && !sources.length" class="loading-wrap"><n-spin size="medium" /><span>正在加载来源…</span></div>
        <div v-else-if="sourcesError && !sources.length" class="empty-wrap"><EmptyState :icon="RefreshCw" title="来源加载失败" :hint="sourcesError"><n-button secondary size="small" @click="loadSources()">重试</n-button></EmptyState></div>
        <div v-else-if="!sources.length" class="empty-wrap">
          <EmptyState :icon="RefreshCw" title="还没有提示词来源" hint="新增 GitHub 提示词仓库、YaFeng 站点或 JSON 数据地址，即可把提示词和图片拉取到本地。">
            <n-button size="small" type="primary" @click="openSourceEditor()">新增来源</n-button>
          </EmptyState>
        </div>
        <div v-else class="source-grid">
          <article v-for="s in sources" :key="s.id" class="source-card glass-subtle">
            <div class="source-heading">
              <a :href="safeExternalUrl(s.url)" target="_blank" rel="noopener noreferrer">{{ s.name }}<ExternalLink :size="13" /></a>
              <div class="source-tags">
                <n-tag size="tiny" :bordered="false">{{ s.typeLabel }}</n-tag>
                <n-tag size="tiny" :bordered="false" :type="sourceTagType(s.status)">{{ sourceStatus(s.status) }}</n-tag>
              </div>
            </div>
            <div class="source-count"><strong>{{ s.totalCount }}</strong><span>条已收录</span><span v-if="s.maxItems > 0" class="source-limit">每次最多拉取 {{ s.maxItems }} 条</span></div>
            <dl class="source-stats">
              <div><dt>上次拉取成功</dt><dd>{{ s.lastSuccessAt ? `${s.lastSuccessCount} 条` : '尚未成功拉取' }}</dd></div>
              <div><dt>成功时间</dt><dd>{{ s.lastSuccessAt ? fmtTime(s.lastSuccessAt) : '—' }}</dd></div>
              <div v-if="s.lastAttemptAt"><dt>最近尝试</dt><dd>{{ fmtTime(s.lastAttemptAt) }}</dd></div>
            </dl>
            <div v-if="s.lastAttemptAt && s.status !== 'syncing'" class="source-changes"><span>新增 {{ s.addedCount }}</span><span>更新 {{ s.updatedCount }}</span><span :class="{ 'inline-error': s.failedCount > 0 }">失败 {{ s.failedCount }}</span></div>
            <p v-if="s.status === 'syncing'" class="source-progress"><n-spin size="small" />{{ sourceProgress(s) }}</p>
            <p v-if="s.error" class="source-error">{{ s.error }}</p>
            <p v-if="s.note" class="source-note">{{ s.note }}</p>
            <div class="source-ops">
              <n-button size="small" type="primary" :loading="s.status === 'syncing' || pendingSync.has(s.id)" :disabled="s.status === 'syncing'" @click="syncSource(s)">{{ s.lastSuccessAt ? '拉取更新' : '首次拉取' }}</n-button>
              <n-button size="small" secondary :disabled="!s.totalCount" @click="browseSource(s.id)">查看提示词</n-button>
              <div class="source-ops-right">
                <n-button size="small" secondary :disabled="s.status === 'syncing'" @click="openSourceEditor(s)"><template #icon><Pencil :size="13" /></template>编辑</n-button>
                <n-button size="small" quaternary type="error" :disabled="s.status === 'syncing'" title="删除来源" @click="openDeleteSource(s)"><template #icon><Trash2 :size="13" /></template>删除</n-button>
              </div>
            </div>
          </article>
        </div>
        <p v-if="sourcesError && sources.length" class="inline-error">{{ sourcesError }} <n-button size="tiny" text @click="loadSources()">重试</n-button></p>
      </div>
    </template>

    <!-- Tab 2: 常用参数组合 -->
    <template v-else-if="tab === 'presets'">
      <div ref="presetsScroll" class="page-scroll" @scroll="onTabScroll('presets', $event)">
        <div v-if="!presets.length" class="empty-wrap">
          <EmptyState
            :icon="SlidersHorizontal"
            title="还没有常用参数组合"
            hint="在创作页右上角「预设 → 保存当前参数为预设」，下次就能一键还原尺寸、质量与张数。"
          >
            <n-button size="small" type="primary" @click="router.push('/create')">去创作页设置</n-button>
          </EmptyState>
        </div>
        <div v-else class="tpl-grid">
          <div v-for="pr in presets" :key="pr.id" class="tpl-card glass-subtle">
            <div class="tpl-top">
              <b>{{ pr.name }}</b>
              <n-tag v-if="pr.model_id" size="tiny" type="primary" :bordered="false">
                {{ studio.modelMap.get(pr.model_id)?.name || pr.model_id }}
              </n-tag>
            </div>
            <div class="preset-kv mono">
              <span v-for="(v, k) in pr.params" :key="k" class="kv-chip">{{ k }}: {{ v }}</span>
            </div>
            <div class="tpl-foot">
              <span class="muted-3" style="font-size: 11px">{{ fmtTime(pr.created_at) }}</span>
              <div class="tpl-ops">
                <n-button size="tiny" type="primary" @click="applyPreset(pr)">带入创作</n-button>
                <n-popconfirm @positive-click="removePreset(pr.id)">
                  <template #trigger>
                    <n-button size="tiny" quaternary type="error">删除</n-button>
                  </template>
                  确定删除预设「{{ pr.name }}」？
                </n-popconfirm>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Tab 3: 一键复用历史任务 -->
    <template v-else>
      <div ref="historyScroll" class="page-scroll" @scroll="onTabScroll('history', $event)">
        <div v-if="!historyItems.length" class="empty-wrap">
          <EmptyState
            :icon="History"
            title="还没有可复用的历史任务"
            hint="成功出图后，这里会按时间列出最近的任务参数，可一键带回创作页。"
          >
            <n-button size="small" type="primary" @click="router.push('/create')">去创作页生成</n-button>
          </EmptyState>
        </div>
        <div v-else class="history-list">
          <div v-for="h in historyItems" :key="h.key" class="hist-card glass-subtle">
            <img v-if="h.thumb" :src="h.thumb" class="hist-thumb" loading="lazy" />
            <div class="hist-main">
              <div class="hist-meta">
                <n-tag size="tiny" type="primary" :bordered="false">{{ h.model || '未知模型' }}</n-tag>
                <n-tag v-if="h.provider" size="tiny" :bordered="false">{{ studio.providerMap.get(h.provider)?.name || h.provider }}</n-tag>
                <span v-if="h.size" class="mono muted-3" style="font-size: 11px">{{ h.size }}</span>
                <span class="muted-3" style="font-size: 11px; margin-left:auto">{{ fmtTime(h.createdAt) }}</span>
              </div>
              <div class="hist-prompt line-clamp-2">{{ h.prompt }}</div>
              <div class="hist-ops">
                <n-button size="tiny" type="primary" @click="reuseHistory(h)">一键复用去创作</n-button>
                <n-button size="tiny" secondary @click="saveHistoryAsTemplate(h)">存为模板</n-button>
                <n-button size="tiny" secondary @click="copy(h.prompt)">复制提示词</n-button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- 编辑/新建模板弹窗 -->
    <n-modal v-model:show="editorShow" preset="card" :title="editForm.id ? '编辑提示词' : '新增提示词'" style="width: min(680px, 94vw)">
      <div style="display:flex; flex-direction:column; gap:12px">
        <div style="display:grid; grid-template-columns: 1fr 180px; gap:10px">
          <n-input v-model:value="editForm.title" placeholder="模板标题" />
          <n-select
            v-model:value="editForm.category"
            filterable
            tag
            clearable
            :options="categoryOptions"
            placeholder="选择或输入分类"
          />
        </div>
        <div>
          <div class="editor-field-head">
            <span class="field-label">提示词内容</span>
            <div class="editor-ai-tools">
              <n-button size="tiny" secondary @click="toggleEditorAssistant">AI 生成</n-button>
              <n-button size="tiny" secondary :loading="editorOptimizing" :disabled="!editForm.content.trim() || editorOptimizing" @click="optimizeEditor">AI 优化</n-button>
            </div>
          </div>
          <n-input v-model:value="editForm.content" type="textarea" :autosize="{ minRows: 5, maxRows: 12 }" :placeholder="'输入提示词，可使用 {{变量名}} 语法'" />
          <div v-if="extractVars(editForm.content).length" class="editor-vars">
            <span class="muted-3">变量</span>
            <n-tag v-for="v in extractVars(editForm.content)" :key="v" size="small" type="info" :bordered="false">{{ v }}</n-tag>
          </div>
          <div v-show="editorAssistantOpen" class="editor-assistant">
            <PromptAssistantPanel
              embedded
              :show="editorAssistantOpen"
              operation="generate"
              :text="editForm.content"
              :category="editForm.category"
              :show-save="false"
              apply-label="应用到内容"
              @update:show="editorAssistantOpen = $event"
              @apply="applyEditorAssistant"
            />
          </div>
        </div>
        <div>
          <div class="field-label" style="margin-bottom:4px">负面提示词（可选）</div>
          <n-input v-model:value="editForm.negative" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" placeholder="不希望出现的元素…" />
        </div>
        <div class="editor-image-section">
          <div class="editor-images-heading">
            <span>示例图片（可选）</span>
            <div class="editor-image-actions">
              <n-button size="small" secondary :loading="imagesUploading" :disabled="imagesBusy" @click="imageInput?.click()"><template #icon><ImagePlus :size="14" /></template>上传图片</n-button>
              <n-button size="small" secondary :loading="imagesPicking" :disabled="imagesBusy" @click="showImagePicker = true"><template #icon><Images :size="14" /></template>从图片库选择</n-button>
            </div>
          </div>
          <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onImageSelect" />
          <div v-if="editForm.images.length" class="editor-images"><div v-for="(image, i) in editForm.images" :key="`${image}-${i}`"><img :src="image" alt="示例图片" @error="onImageError" /><button type="button" :aria-label="`移除第 ${i + 1} 张图片`" @click="editForm.images.splice(i, 1)"><X :size="13" /></button></div></div>
          <div class="image-url-row"><n-input v-model:value="imageUrl" size="small" clearable placeholder="或粘贴图片链接（https://…）" @keydown.enter="addImageUrl" /><n-button size="small" secondary @click="addImageUrl">添加</n-button></div>
        </div>
        <n-input v-if="editForm.id" v-model:value="editForm.versionNote" size="small" placeholder="本次版本修改备注（可选）" />
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="editorShow = false">取消</n-button>
          <n-button type="primary" :loading="savingPrompt" :disabled="imagesBusy" @click="savePrompt">保存</n-button>
        </div>
      </template>
    </n-modal>

    <n-modal v-model:show="detailShow" preset="card" :title="detailPrompt?.title || '提示词详情'" style="width: min(1060px, 94vw)">
      <div v-if="detailPrompt" class="prompt-detail">
        <div v-if="detailPrompt.images?.length" class="detail-images"><img v-for="(image, i) in detailPrompt.images" :key="`${image}-${i}`" :src="image" :alt="`${detailPrompt.title} · ${i + 1}`" loading="lazy" @error="onImageError" /></div>
        <div class="detail-meta"><n-tag v-if="detailPrompt.category" size="small" :bordered="false">{{ detailPrompt.category }}</n-tag><span>{{ detailPrompt.sourceName || '个人提示词' }}</span><span v-if="detailPrompt.author">{{ detailPrompt.author }}</span><span v-if="detailPrompt.localEdited">已本地编辑</span><a v-if="safeExternalUrl(detailPrompt.sourceUrl)" :href="safeExternalUrl(detailPrompt.sourceUrl)" target="_blank" rel="noopener noreferrer">查看原始来源<ExternalLink :size="12" /></a></div>
        <div class="detail-meta"><time :datetime="detailPrompt.created_at">创建于 {{ fmtTime(detailPrompt.created_at) }}</time></div>
        <div class="translation-tools">
          <div class="lang-switch" role="tablist" aria-label="语言">
            <button type="button" class="lang-btn" :class="{ active: detailLanguage === 'original' }" @click="detailLanguage = 'original'">原文</button>
            <button type="button" class="lang-btn" :class="{ active: detailLanguage === 'zh' }" :disabled="!chineseTranslation" @click="detailLanguage = 'zh'">译文</button>
            <button type="button" class="lang-btn" :class="{ active: detailLanguage === 'both' }" :disabled="!chineseTranslation" @click="detailLanguage = 'both'">对照</button>
          </div>
          <span v-if="translationsLoading" class="muted-3" style="font-size:12px">加载译文…</span>
          <span v-if="translationsError" class="inline-error">{{ translationsError }}</span>
          <n-button size="small" secondary :loading="detailTranslating" :disabled="translationsLoading || detailTranslating || translationsRestoring" @click="translateDetail">{{ detailTranslating ? '翻译中…' : translationTasks[detailPrompt.id]?.status === 'failed' ? '重试翻译' : chineseTranslation ? '重新翻译' : '翻译为中文' }}</n-button>
          <n-button v-if="detailTranslating" size="small" @click="cancelTranslation(detailPrompt.id)">取消翻译</n-button>
        </div>
        <div v-if="translationTasks[detailPrompt.id]" class="detail-translation-state" role="status"><span :class="{ 'inline-error': translationTasks[detailPrompt.id].error }">{{ translationTasks[detailPrompt.id].error || translationStatus(translationTasks[detailPrompt.id]) }}</span><n-button v-if="/尚未配置|密钥|停用|模型.*不存在/.test(translationTasks[detailPrompt.id].error)" size="small" text @click="openLlmSettings">前往 LLM 设置</n-button></div>
        <p v-if="detailLanguage !== 'original' && chineseTranslation?.stale" class="translate-stale">原文已更新，当前译文可能过期。</p>
        <div v-if="detailLanguage === 'both' && chineseTranslation" class="detail-compare">
          <div><span class="compare-label">原文</span><div class="detail-content">{{ detailPrompt.content }}</div></div>
          <div><span class="compare-label">中文译文</span><div class="detail-content">{{ chineseTranslation.content }}</div></div>
        </div>
        <div v-else class="detail-content">{{ displayedDetailText }}</div>
        <div v-if="detailLanguage !== 'original' && chineseTranslation" class="detail-meta"><span>译文模型：{{ chineseTranslation.modelId }}</span><time :datetime="chineseTranslation.updatedAt">翻译于 {{ fmtTime(chineseTranslation.updatedAt) }}</time></div>
        <div v-if="detailPrompt.negative" class="detail-negative"><b>负面提示词</b><div>{{ detailPrompt.negative }}</div></div>
      </div>
      <template #footer><div v-if="detailPrompt" class="detail-ops"><span class="muted-3">使用 {{ detailPrompt.use_count || 0 }} 次 · 更新于 {{ fmtTime(detailPrompt.updated_at) }}</span><n-button size="small" secondary @click="toggleFav(detailPrompt)">{{ detailPrompt.favorite ? '取消收藏' : '收藏' }}</n-button><n-button size="small" secondary @click="copy(displayedDetailText)">复制{{ detailLanguage === 'original' ? '原文' : '译文' }}</n-button><n-button size="small" secondary @click="openEditor(detailPrompt)">编辑原文</n-button><n-button size="small" type="primary" @click="useTemplate({ ...detailPrompt, content: displayedDetailText })">带入创作</n-button></div></template>
    </n-modal>

    <!-- 变量替换并带入创作 -->
    <n-modal v-model:show="varShow" preset="card" :title="`变量替换 · ${activeTpl?.title || ''}`" style="width: 540px">
      <div style="display:flex; flex-direction:column; gap:10px">
        <div v-for="v in activeVars" :key="v">
          <div style="font-size: 12px; margin-bottom:4px; font-weight:600">{{ v }}</div>
          <n-input v-model:value="varMap[v]" :placeholder="`填写 ${v}`" />
        </div>
        <div>
          <div style="font-size: 12px; margin-bottom:4px" class="muted">生成结果预览</div>
          <div class="preview-box">{{ previewReplaced }}</div>
        </div>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="varShow = false">取消</n-button>
          <n-button secondary @click="copy(previewReplaced)">仅复制</n-button>
          <n-button type="primary" @click="confirmUseReplaced">带入创作页</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 新增/编辑来源弹窗 -->
    <n-modal v-model:show="sourceEditorShow" preset="card" :title="sourceForm.id ? '编辑来源' : '新增来源'" style="width: min(620px, 94vw)">
      <div class="source-form">
        <div class="form-field">
          <label for="source-name">来源名称</label>
          <n-input id="source-name" v-model:value="sourceForm.name" maxlength="60" show-count placeholder="例如：我的 GitHub 提示词仓库" />
        </div>
        <div class="form-field">
          <label for="source-url">来源链接</label>
          <n-input id="source-url" v-model:value="sourceForm.url" placeholder="GitHub 仓库 / yafeng.me / JSON 地址" />
        </div>
        <div class="form-row">
          <div class="form-field">
            <label>来源类型</label>
            <n-select v-model:value="sourceForm.type" :options="sourceTypeOptions" />
          </div>
          <div class="form-field">
            <label>拉取上限</label>
            <n-input-number v-model:value="sourceForm.maxItems" :min="0" :step="50" placeholder="0 表示全部" style="width: 100%" />
          </div>
        </div>
        <div class="form-field">
          <label for="source-note">备注（可选）</label>
          <n-input id="source-note" v-model:value="sourceForm.note" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" placeholder="显示在来源卡片上" />
        </div>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="sourceEditorShow = false">取消</n-button>
          <n-button type="primary" :loading="savingSource" @click="saveSource">保存</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 删除来源确认 -->
    <n-modal v-model:show="deleteSourceShow" preset="card" title="删除提示词来源" style="width: min(480px, 94vw)">
      <div v-if="deleteSourceTarget" class="delete-source">
        <p>确定删除来源「{{ deleteSourceTarget.name }}」？</p>
        <p class="field-hint">默认保留已导入到本地的提示词与图片。</p>
        <n-checkbox v-if="deleteSourceTarget.totalCount > 0" v-model:checked="deleteSourceWithPrompts">
          同时删除已导入的 {{ deleteSourceTarget.totalCount }} 条提示词及其版本历史
        </n-checkbox>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="deleteSourceShow = false">取消</n-button>
          <n-button type="error" :loading="deletingSource" @click="confirmDeleteSource">删除</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 版本历史弹窗 -->
    <n-modal v-model:show="versionShow" preset="card" :title="`版本历史 · ${versionTarget?.title || ''}`" style="width: 640px">
      <div class="ver-list">
        <div v-for="(v, i) in versions" :key="v.id" class="ver-card glass-subtle">
          <div class="ver-head">
            <div style="display:flex; align-items:center; gap:8px">
              <n-tag size="tiny" :type="i === 0 ? 'primary' : 'default'">v{{ versions.length - i }}</n-tag>
              <span style="font-size: 12px; font-weight:600">{{ v.note || '更新' }}</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px">
              <span class="muted-3" style="font-size: 11px">{{ fmtTime(v.created_at) }}</span>
              <n-button size="tiny" secondary @click="copy(v.content)">复制</n-button>
              <n-button v-if="i > 0" size="tiny" secondary type="primary" @click="restoreVersion(v)">恢复此版本</n-button>
            </div>
          </div>
          <div class="ver-content">{{ v.content }}</div>
        </div>
      </div>
    </n-modal>
  </div>
    <PromptAssistantModal v-model:show="assistantShow" :operation="assistantOperation" :text="assistantTarget?.content || ''" :prompt-id="assistantOperation === 'translate' ? assistantTarget?.id : null" :category="assistantTarget?.category || category" @apply="applyAssistant" @saved="reloadPrompts" @completed="assistantCompleted" />
    <GalleryPickerModal v-model:show="showImagePicker" :max="6" @select="onPickImagesFromGallery" />
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import { BookMarked, Plus, Search, Star, Trash2, SlidersHorizontal, History, RefreshCw, ExternalLink, ImagePlus, Images, X, MoreHorizontal, Pencil } from 'lucide-vue-next';
import { get, post, patch, del, fmtTime, copyToClipboard, fileToDataUrl } from '@/api';
import EmptyState from '@/components/EmptyState.vue';
import PromptAssistantModal from '@/components/PromptAssistantModal.vue';
import PromptAssistantPanel from '@/components/PromptAssistantPanel.vue';
import PagerBar from '@/components/PagerBar.vue';
import GalleryPickerModal from '@/components/GalleryPickerModal.vue';
import { usePagedFeed } from '@/paged-feed';
import { useStudioStore } from '@/stores/studio';
import type { ImageItem, ParamPreset, PromptTemplate, PromptVersion, PromptSource } from '@/types';
import type { LlmJob, PromptLocalization } from '@/llm-types';
import { runLlmJob, waitForLlmJob, type LlmJobObserver } from '@/llm-direct';

defineOptions({ name: 'PromptsView' });

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();

const tab = ref('templates');
const search = ref('');
const category = ref('');
const sourceFilter = ref('');
const favoritesOnly = ref(false);
const templatesScroll = ref<HTMLElement | null>(null);
const sourcesScroll = ref<HTMLElement | null>(null);
const presetsScroll = ref<HTMLElement | null>(null);
const historyScroll = ref<HTMLElement | null>(null);
const tabScrollTops: Record<string, number> = { templates: 0, sources: 0, presets: 0, history: 0 };
const tabScrollRefs = () => ({
  templates: templatesScroll.value,
  sources: sourcesScroll.value,
  presets: presetsScroll.value,
  history: historyScroll.value,
}) as Record<string, HTMLElement | null>;
function onTabScroll(name: string, event: Event) {
  tabScrollTops[name] = (event.target as HTMLElement)?.scrollTop || 0;
}
function restoreTabScroll(name: string) {
  nextTick(() => {
    const el = tabScrollRefs()[name];
    if (el) el.scrollTop = tabScrollTops[name] || 0;
  });
}
watch(tab, value => restoreTabScroll(value));
onActivated(() => restoreTabScroll(tab.value));
const sources = ref<PromptSource[]>([]);
const sourcesLoading = ref(false);
const sourcesError = ref('');
const syncAllLoading = ref(false);
const pendingSync = ref(new Set<string>());
const categories = ref<{ v: string; n: number }[]>([]);
const presets = ref<ParamPreset[]>([]);
const galleryHistory = ref<ImageItem[]>([]);

const editorShow = ref(false);
const editForm = reactive({ id: '', title: '', category: '', content: '', negative: '', versionNote: '', images: [] as string[] });
const savingPrompt = ref(false);
const editorAssistantOpen = ref(false);
const editorOptimizing = ref(false);
const imageInput = ref<HTMLInputElement | null>(null);
const imageUrl = ref('');
const imagesUploading = ref(false);
const imagesPicking = ref(false);
const showImagePicker = ref(false);
const imagesBusy = computed(() => imagesUploading.value || imagesPicking.value);
const detailPrompt = ref<PromptTemplate | null>(null);
const detailShow = ref(false);
const detailLanguage = ref<'original' | 'zh' | 'both'>('original');
const detailTranslating = computed(() => Boolean(detailPrompt.value && isTranslating(detailPrompt.value.id)));
const translations = ref<PromptLocalization[]>([]), translationsLoading = ref(false), translationsError = ref('');
const chineseTranslation = computed(() => translations.value.find(item => item.language === 'zh'));
const displayedDetailText = computed(() => detailLanguage.value !== 'original' && chineseTranslation.value ? chineseTranslation.value.content : detailPrompt.value?.content || '');
const assistantShow = ref(false), assistantOperation = ref<'translate' | 'generate' | 'reverse'>('generate'), assistantTarget = ref<PromptTemplate | null>(null);
let translationRequest = 0;
const selectedPromptIds = ref(new Set<string>()), bulkTranslating = ref(false);
interface TranslationTask { id: string; title: string; status: LlmJob['status'] | 'submitting' | 'not-submitted'; job?: LlmJob; error: string; busy: boolean; startedAt: number; cancelRequested?: boolean }
const translationTasks = reactive<Record<string, TranslationTask>>({}), translationTasksExpanded = ref(false);
const promptTranslations = reactive<Record<string, PromptLocalization>>({}), cardLanguages = reactive<Record<string, 'original' | 'both'>>({});
const translationRows = computed(() => Object.values(translationTasks).sort((a, b) => b.startedAt - a.startedAt));
const translationSummary = computed(() => ({ succeeded: translationRows.value.filter(row => row.status === 'succeeded').length, failed: translationRows.value.filter(row => row.status === 'failed').length, pending: translationRows.value.filter(row => row.busy || ['submitting','queued','running'].includes(row.status)).length, canceled: translationRows.value.filter(row => row.status === 'canceled' || row.status === 'not-submitted').length }));
const translationOriginals = new Map<string, string>();
const translationsRestoring = ref(true), translationRestoreError = ref('');
let bulkCanceled = false, translationCancelSequence = 0, translationRestorePromise: Promise<void> | null = null;
function isTranslating(id: string) { const row = translationTasks[id]; return Boolean(row && (row.busy || ['submitting','queued','running'].includes(row.status))); }
function translationStatus(row: TranslationTask) { return ({ submitting: '正在提交…', queued: '已排队', running: '正在翻译…', succeeded: '中文译文已保存', failed: '翻译失败，可重试', canceled: '已取消', 'not-submitted': '已停止提交' }[row.status]); }
function openLlmSettings() { router.push('/settings?section=llm'); }
function showInlineTranslation(id: string) { cardLanguages[id] = 'both'; if (!promptTranslations[id]) fetchPromptTranslation(id).catch(() => {}); }
const selectedPrompts = computed(() => prompts.value.filter(prompt => selectedPromptIds.value.has(prompt.id)).map(prompt => ({ id: prompt.id, title: prompt.title })));
function togglePromptSelection(id: string, checked: boolean) { const next = new Set(selectedPromptIds.value); if (checked) next.add(id); else next.delete(id); selectedPromptIds.value = next; }
function selectVisiblePrompts() { selectedPromptIds.value = prompts.value.every(prompt => selectedPromptIds.value.has(prompt.id)) ? new Set() : new Set(prompts.value.map(prompt => prompt.id)); }

// 提示词库：连续加载（保留原有「加载更多」）与翻页共用同一数据源，切换时保持阅读位置
const feed = usePagedFeed<PromptTemplate>({
  key: 'prompts',
  pageSize: 48,
  pageSizes: [24, 48, 96],
  maxLimit: 200,
  keyOf: (item) => item.id,
  fallbackError: '提示词加载失败',
  fetch: async ({ offset, limit }) => {
    const qs = new URLSearchParams();
    if (search.value.trim()) qs.set('q', search.value.trim());
    if (category.value) qs.set('category', category.value);
    if (sourceFilter.value) qs.set('source', sourceFilter.value);
    if (favoritesOnly.value) qs.set('favorite', '1');
    qs.set('limit', String(limit));
    qs.set('offset', String(offset));
    return get<{ items: PromptTemplate[]; categories: { v: string; n: number }[]; total: number; hasMore: boolean }>(`/api/prompts?${qs.toString()}`);
  },
  onLoaded: (items, info) => {
    if (unmounted) return;
    const nextCategories = info.response.categories as { v: string; n: number }[] | undefined;
    if (nextCategories) categories.value = nextCategories;
    if (!info.append) selectedPromptIds.value = new Set([...selectedPromptIds.value].filter(id => items.some(prompt => prompt.id === id)));
    for (const item of items) if (translationTasks[item.id]) translationTasks[item.id].title = item.title;
    loadVisibleTranslations(items);
    ensureTranslationTasksRestored().catch(() => {});
  },
});
const {
  items: prompts, total: promptTotal, hasMore, loading: promptsLoading, loadingMore: promptsLoadingMore, error: promptsError,
  mode: pagerMode, page: pagerPage, lastPage: pagerLastPage, totalPages: pagerTotalPages,
  pageSize: pagerPageSize, pageSizes: pagerPageSizes,
} = feed;
const { reload: reloadPrompts, refresh: refreshPrompts, loadMore, goPage, setPageSize } = feed;
function setPagerMode(mode: 'more' | 'pages') { return feed.setMode(mode); }
watch([pagerPage, pagerMode], () => {
  if (pagerMode.value !== 'pages') return;
  // 翻页后回到列表顶部，避免停留在上一页的滚动位置
  nextTick(() => {
    if (templatesScroll.value) {
      templatesScroll.value.scrollTop = 0;
      tabScrollTops.templates = 0;
    }
  });
});

const varShow = ref(false);
const activeTpl = ref<PromptTemplate | null>(null);
const activeVars = ref<string[]>([]);
const varMap = ref<Record<string, string>>({});

const versionShow = ref(false);
const versionTarget = ref<PromptTemplate | null>(null);
const versions = ref<PromptVersion[]>([]);

const BROAD_CATEGORIES = ['人像摄影', '插画动漫', '海报设计', '电商产品', '信息图表', '界面设计', '场景建筑', '3D 潮玩', '创意综合'];
const categoryOptions = computed(() => {
  const names = new Set<string>(BROAD_CATEGORIES);
  for (const item of categories.value) if (item.v) names.add(item.v);
  for (const prompt of prompts.value) if (prompt.category) names.add(prompt.category);
  return [...names].map((value) => ({ label: value, value }));
});

const sourceTypeOptions = [
  { label: '自动识别', value: 'auto' },
  { label: 'GitHub 仓库', value: 'github' },
  { label: 'YaFeng 提示词库', value: 'yafeng' },
  { label: '通用 JSON', value: 'json' },
  { label: 'Banana Prompt Quicker', value: 'banana' },
  { label: 'ComfyUI 提示词', value: 'comfyui' },
];
const sourceEditorShow = ref(false);
const savingSource = ref(false);
const sourceForm = reactive({ id: '', name: '', url: '', type: 'auto', note: '', maxItems: 0, builtin: false });
const deleteSourceShow = ref(false);
const deleteSourceTarget = ref<PromptSource | null>(null);
const deleteSourceWithPrompts = ref(false);
const deletingSource = ref(false);

const sourceOptions = computed(() => [
  { label: '全部来源', value: '' },
  { label: '个人提示词', value: 'local' },
  ...sources.value.map((source) => ({ label: source.name, value: source.id })),
]);
const hasFilters = computed(() => Boolean(search.value.trim() || category.value || sourceFilter.value || favoritesOnly.value));

function safeExternalUrl(value?: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

function onImageError(event: Event) {
  const img = event.target as HTMLImageElement;
  img.classList.add('image-unavailable');
  img.alt = '图片暂时无法加载';
}

function sourceStatus(status: PromptSource['status']): string {
  return { idle: '尚未拉取', syncing: '拉取中', success: '拉取成功', partial: '部分成功', failed: '拉取失败' }[status];
}

function sourceTagType(status: PromptSource['status']): 'default' | 'info' | 'success' | 'warning' | 'error' {
  return { idle: 'default', syncing: 'info', success: 'success', partial: 'warning', failed: 'error' }[status] as 'default' | 'info' | 'success' | 'warning' | 'error';
}

function sourceProgress(source: PromptSource): string {
  const done = Math.max(0, Number(source.progressDone) || 0);
  const total = Math.max(0, Number(source.progressTotal) || 0);
  if (source.phase === 'fetching') {
    return total > 0 ? `正在抓取来源条目 ${done} / ${total}…` : '正在连接来源…';
  }
  if (source.phase === 'saving') {
    return total > 0 ? `正在缓存图片与提示词 ${done} / ${total}…` : `正在缓存图片与提示词…已完成 ${source.lastCount || 0} 条`;
  }
  return `正在拉取图片与提示词…已完成 ${source.lastCount || 0} 条`;
}

function openSourceEditor(source?: PromptSource) {
  if (source) {
    Object.assign(sourceForm, {
      id: source.id, name: source.name, url: source.url,
      type: source.typeGroup || 'auto', note: source.note || '',
      maxItems: source.maxItems || 0, builtin: Boolean(source.builtin),
    });
  } else {
    Object.assign(sourceForm, { id: '', name: '', url: '', type: 'auto', note: '', maxItems: 0, builtin: false });
  }
  sourceEditorShow.value = true;
}

async function saveSource() {
  if (savingSource.value) return;
  const name = sourceForm.name.trim();
  const url = sourceForm.url.trim();
  if (!name) return msg.warning('请填写来源名称');
  if (!url) return msg.warning('请填写来源链接');
  savingSource.value = true;
  try {
    const body = {
      name, url, type: sourceForm.type || 'auto',
      note: sourceForm.note.trim(),
      maxItems: Math.max(0, Math.floor(Number(sourceForm.maxItems) || 0)),
    };
    if (sourceForm.id) {
      await patch(`/api/prompt-sources/${encodeURIComponent(sourceForm.id)}`, body);
      msg.success('来源已更新');
    } else {
      await post('/api/prompt-sources', body);
      msg.success('来源已添加，可点击「首次拉取」缓存提示词与图片');
    }
    sourceEditorShow.value = false;
    await loadSources();
    await refreshPrompts();
  } catch (error: any) {
    if (!unmounted) msg.error(error.message || '来源保存失败');
  } finally {
    savingSource.value = false;
  }
}

function openDeleteSource(source: PromptSource) {
  deleteSourceTarget.value = source;
  deleteSourceWithPrompts.value = false;
  deleteSourceShow.value = true;
}

async function confirmDeleteSource() {
  const source = deleteSourceTarget.value;
  if (!source || deletingSource.value) return;
  deletingSource.value = true;
  try {
    const result = await del<{ ok: boolean; deletedPrompts: number }>(
      `/api/prompt-sources/${encodeURIComponent(source.id)}?deletePrompts=${deleteSourceWithPrompts.value ? '1' : '0'}`,
    );
    deleteSourceShow.value = false;
    if (!unmounted) {
      msg.success(result.deletedPrompts ? `已删除来源及 ${result.deletedPrompts} 条提示词` : '已删除来源，已导入的提示词保留在本地');
    }
    await loadSources();
    await refreshPrompts();
  } catch (error: any) {
    if (!unmounted) msg.error(error.message || '来源删除失败');
  } finally {
    deletingSource.value = false;
  }
}

function clearFilters() {
  search.value = ''; category.value = ''; sourceFilter.value = ''; favoritesOnly.value = false;
  reloadPrompts();
}

function browseSource(id: string) {
  sourceFilter.value = id;
  category.value = '';
  search.value = '';
  favoritesOnly.value = false;
  tab.value = 'templates';
  reloadPrompts();
}

let unmounted = false;
let sourcesTimer: ReturnType<typeof setTimeout> | undefined;
let sourcesRequest = 0;
function scheduleSourcePoll() {
  clearTimeout(sourcesTimer);
  if (!unmounted && sources.value.some((source) => source.status === 'syncing')) {
    sourcesTimer = setTimeout(() => { loadSources(true); }, 3000);
  }
}

async function loadSources(poll = false) {
  const sequence = ++sourcesRequest;
  if (!poll) sourcesLoading.value = true;
  sourcesError.value = '';
  try {
    const response = await get<{ items: PromptSource[] }>('/api/prompt-sources');
    if (unmounted || sequence !== sourcesRequest) return;
    const wasSyncing = sources.value.some((source) => source.status === 'syncing');
    sources.value = response.items || [];
    if (wasSyncing && !sources.value.some((source) => source.status === 'syncing')) await reloadPrompts();
  } catch (error: any) {
    if (unmounted || sequence !== sourcesRequest) return;
    sourcesError.value = error.message || '来源加载失败';
  } finally {
    if (!unmounted && sequence === sourcesRequest) {
      sourcesLoading.value = false;
      scheduleSourcePoll();
    }
  }
}

async function syncSource(source: PromptSource) {
  if (source.status === 'syncing' || pendingSync.value.has(source.id)) return;
  pendingSync.value.add(source.id);
  try {
    const response = await post<{ item: PromptSource }>(`/api/prompt-sources/${encodeURIComponent(source.id)}/sync`);
    if (unmounted) return;
    if (response.item) sources.value = sources.value.map((item) => item.id === source.id ? response.item : item);
    msg.info(`已开始拉取 ${source.name}`);
    await loadSources();
  } catch (error: any) {
    if (!unmounted) msg.error(error.message || '拉取失败，请重试');
  } finally { pendingSync.value.delete(source.id); }
}

async function syncAllSources() {
  if (syncAllLoading.value || sources.value.some((source) => source.status === 'syncing')) return;
  syncAllLoading.value = true;
  try {
    const response = await post<{ items: PromptSource[] }>('/api/prompt-sources/sync-all');
    if (unmounted) return;
    if (response.items) sources.value = response.items;
    tab.value = 'sources';
    msg.info('已开始拉取全部内置来源');
    await loadSources();
  } catch (error: any) {
    if (!unmounted) msg.error(error.message || '拉取失败，请重试');
  } finally { syncAllLoading.value = false; }
}

function extractVars(text: string): string[] {
  const set = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) set.add(m[1].trim());
  return [...set];
}

const previewReplaced = computed(() => {
  if (!activeTpl.value) return '';
  return activeTpl.value.content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, k) => varMap.value[k.trim()] || `{{${k.trim()}}}`);
});

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function debouncedLoadPrompts() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { reloadPrompts(); }, 200);
}

async function loadPresets() {
  const r = await get('/api/presets');
  presets.value = r.items || [];
}

async function loadHistory() {
  const r = await get('/api/images?hasPrompt=1&limit=80&facets=0');
  galleryHistory.value = r.items || [];
}

/** 合并任务历史 + 历史图片（包含老项目迁移过来的带提示词图片） */
const historyItems = computed(() => {
  const list: any[] = [];
  const seen = new Set<string>();
  for (const t of studio.tasks) {
    if (!t.prompt) continue;
    const key = `task_${t.id}`;
    seen.add(t.prompt + t.modelName);
    list.push({
      key,
      prompt: t.prompt,
      negativePrompt: t.negativePrompt,
      modelId: t.modelId,
      model: t.modelName,
      provider: t.providerId,
      size: t.params?.size || '',
      params: t.params,
      refs: t.refs,
      thumb: t.images?.[0] ? `${t.images[0].thumb}?w=256` : '',
      createdAt: t.createdAt,
    });
  }
  for (const img of galleryHistory.value) {
    if (seen.has(img.prompt + img.model)) continue;
    seen.add(img.prompt + img.model);
    list.push({
      key: `img_${img.id}`,
      prompt: img.prompt,
      negativePrompt: img.negativePrompt,
      modelId: img.modelId,
      model: img.model,
      provider: img.provider,
      size: img.size,
      params: { size: img.size },
      refs: [],
      thumb: `${img.thumb}?w=256`,
      createdAt: img.createdAt,
    });
  }
  return list;
});

let editorSession = 0;
function openEditor(p?: PromptTemplate) {
  editorSession += 1;
  imageUrl.value = '';
  imagesUploading.value = false;
  imagesPicking.value = false;
  showImagePicker.value = false;
  editorAssistantOpen.value = false;
  if (p) {
    Object.assign(editForm, { id: p.id, title: p.title, category: p.category, content: p.content, negative: p.negative, versionNote: '', images: [...(p.images || [])] });
  } else {
    Object.assign(editForm, { id: '', title: '', category: category.value || '创意综合', content: '', negative: '', versionNote: '', images: [] });
  }
  detailShow.value = false;
  editorShow.value = true;
}

function toggleEditorAssistant() {
  editorAssistantOpen.value = !editorAssistantOpen.value;
}
async function optimizeEditor() {
  const source = editForm.content.trim();
  if (!source || editorOptimizing.value) return;
  editorOptimizing.value = true;
  try {
    const job = await runLlmJob('optimize', { text: source, language: 'zh', style: '保留原意，补充合理的构图与光影', requirements: '' });
    editForm.content = job.result;
    editorAssistantOpen.value = false;
    msg.success('已优化');
  } catch (failure: any) { msg.error(failure.message || '优化失败'); }
  finally { editorOptimizing.value = false; }
}
function applyEditorAssistant(value: string) {
  editForm.content = value;
  editorAssistantOpen.value = false;
  msg.success('已应用到内容');
}

function translationObserver(row: TranslationTask): LlmJobObserver {
  return { isActive: () => !unmounted, onUpdate: job => { row.job = job; row.status = job.status; row.error = job.status === 'failed' || job.status === 'canceled' ? job.error : ''; }, onQueryError: message => { row.error = `状态查询暂时失败：${message}。任务仍在执行，将继续查询。`; } };
}
async function finishTranslation(row: TranslationTask) {
  if (unmounted) return;
  try { await fetchPromptTranslation(row.id); cardLanguages[row.id] = 'both'; if (detailPrompt.value?.id === row.id) { await loadTranslations(row.id); detailLanguage.value = 'both'; } }
  catch (failure: any) { row.error = `翻译已保存，暂时无法加载：${failure.message}`; }
}
async function performTranslation(item: { id: string; title: string }, existingJob?: LlmJob) {
  try { await ensureTranslationTasksRestored(); } catch (failure: any) { msg.error(failure.message || '暂时无法恢复翻译任务，请稍后重试'); return; }
  if (isTranslating(item.id)) return;
  const previousJob = existingJob || translationTasks[item.id]?.job;
  const retryJob = previousJob && ['failed','canceled'].includes(previousJob.status) ? previousJob : undefined;
  const cancellation = translationCancelSequence;
  translationTasks[item.id] = { ...item, status: 'submitting', error: '', busy: true, startedAt: Date.now() };
  const row = translationTasks[item.id];
  const observer = translationObserver(row);
  const onUpdate = observer.onUpdate!;
  observer.onUpdate = job => { onUpdate(job); if ((cancellation !== translationCancelSequence || row.cancelRequested) && ['queued','running'].includes(job.status)) post<{ item: LlmJob }>(`/api/llm/jobs/${job.id}/cancel`).then(data => { if (row.job?.id === data.item.id) { row.job = data.item; row.status = data.item.status; } }).catch(failure => { row.error = failure.message; }); };
  try {
    if (retryJob) { const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${retryJob.id}/retry`); await waitForLlmJob(data.item, observer); }
    else await runLlmJob('translate', { promptId: item.id }, observer);
    await finishTranslation(row);
  } catch (failure: any) { if (!unmounted) { if (row.job?.status === 'canceled') row.status = 'canceled'; else if (row.job?.status !== 'succeeded') row.status = 'failed'; row.error = failure.message || '翻译失败'; } }
  finally { row.busy = false; }
}
async function translateSelected() {
  const list = selectedPrompts.value.filter(item => !isTranslating(item.id)); if (!list.length || bulkTranslating.value) return;
  bulkTranslating.value = true; bulkCanceled = false; translationTasksExpanded.value = true;
  let cursor = 0;
  try { const worker = async () => { while (cursor < list.length) { const item = list[cursor++]; if (bulkCanceled || unmounted) { translationTasks[item.id] = { ...item, status: 'not-submitted', error: '', busy: false, startedAt: Date.now() }; continue; } await performTranslation(item); } }; await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker)); }
  finally { bulkTranslating.value = false; }
}
async function translatePrompt(prompt: PromptTemplate) { if (isTranslating(prompt.id)) return; const old = translationTasks[prompt.id]; await performTranslation(prompt, old?.job && ['failed','canceled'].includes(old.job.status) ? old.job : undefined); }
async function translateDetail() { if (detailPrompt.value) await translatePrompt(detailPrompt.value); }
async function retryTranslation(id: string) { const row = translationTasks[id]; if (!row || isTranslating(id)) return; await performTranslation(row, row.job && ['failed','canceled'].includes(row.job.status) ? row.job : undefined); }
async function retryFailedTranslations() { await Promise.all(translationRows.value.filter(row => row.status === 'failed').map(row => retryTranslation(row.id))); }
async function cancelTranslations() {
  bulkCanceled = true; translationCancelSequence += 1;
  await Promise.allSettled(translationRows.value.filter(row => row.job && ['queued','running'].includes(row.job.status)).map(async row => { try { const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job!.id}/cancel`); row.job = data.item; row.status = data.item.status; } catch (failure: any) { row.error = failure.message; } }));
}
async function cancelTranslation(id: string) { const row = translationTasks[id]; if (!row) return; row.cancelRequested = true; if (!row.job) return; try { const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job.id}/cancel`); row.job = data.item; row.status = data.item.status; } catch (failure: any) { row.cancelRequested = false; row.error = failure.message; } }
async function fetchPromptTranslation(id: string) { const data = await get<{ items: PromptLocalization[] }>(`/api/prompts/${id}/translations`); if (!unmounted) { const chinese = data.items.find(item => item.language === 'zh'); if (chinese) promptTranslations[id] = chinese; else delete promptTranslations[id]; } return data.items; }
async function loadVisibleTranslations(items: PromptTemplate[]) { let cursor = 0; const worker = async () => { while (cursor < items.length && !unmounted) { const item = items[cursor++]; if (translationOriginals.get(item.id) === item.content) continue; try { await fetchPromptTranslation(item.id); translationOriginals.set(item.id, item.content); } catch { /* Card remains usable; explicit detail view can retry loading. */ } } }; await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker)); }
async function ensureTranslationTasksRestored() {
  if (!translationRestorePromise) { translationsRestoring.value = true; translationRestoreError.value = ''; translationRestorePromise = restoreTranslationTasks().catch(failure => { translationRestoreError.value = failure.message || '暂时无法恢复翻译任务'; translationRestorePromise = null; throw failure; }).finally(() => { translationsRestoring.value = false; }); }
  return translationRestorePromise;
}
async function restoreTranslationTasks() {
  const data = await get<{ items: LlmJob[] }>('/api/llm/jobs?limit=200'); if (unmounted) return;
  const visible = new Map(prompts.value.map(item => [item.id, item])), seen = new Set<string>();
  for (const job of data.items) { const id = String(job.input.promptId || ''); if (job.operation !== 'translate' || !id || translationTasks[id] || seen.has(id)) continue; seen.add(id); if (job.status === 'succeeded') continue;
    translationTasks[id] = { id, title: visible.get(id)?.title || String(job.input.text || '').slice(0, 64) || `提示词 ${id}`, status: job.status, job, error: job.error, busy: false, startedAt: Date.parse(job.createdAt) || Date.now() };
    const row = translationTasks[id];
    if (['queued','running'].includes(job.status)) { row.busy = true; waitForLlmJob(job, translationObserver(row)).then(() => finishTranslation(row)).catch(failure => { if (!unmounted) row.error = failure.message; }).finally(() => { row.busy = false; }); }
  }
}

const cardMenuOptions = [
  { label: '详情', key: 'detail' },
  { label: '翻译中文', key: 'translate' },
  { label: '版本历史', key: 'versions' },
  { label: '复制内容', key: 'copy' },
  { type: 'divider', key: 'divider' },
  { label: '删除', key: 'delete' },
];
function onCardAction(key: string, p: PromptTemplate) {
  if (key === 'detail') openDetail(p);
  else if (key === 'translate') translatePrompt(p);
  else if (key === 'versions') openVersions(p);
  else if (key === 'copy') copy(p.content);
  else if (key === 'delete') {
    dialog.warning({
      title: '删除提示词',
      content: `确定删除「${p.title}」？`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => removePrompt(p.id),
    });
  }
}

function openDetail(p: PromptTemplate) {
  detailPrompt.value = p;
  detailLanguage.value = 'original';
  translations.value = [];
  detailShow.value = true;
  loadTranslations(p.id);
}

async function loadTranslations(id: string) {
  const request = ++translationRequest; translationsLoading.value = true; translationsError.value = '';
  try { const items = await fetchPromptTranslation(id); if (request === translationRequest && detailPrompt.value?.id === id) translations.value = items; }
  catch (failure: any) { if (request === translationRequest) translationsError.value = failure.message; }
  finally { if (request === translationRequest) translationsLoading.value = false; }
}
function openAssistant(operation: 'translate' | 'generate' | 'reverse', target?: PromptTemplate) { assistantOperation.value = operation; assistantTarget.value = target || null; detailShow.value = false; assistantShow.value = true; }
async function applyAssistant(content: string, _original: string, image?: import('@/llm-types').LlmImageInput) {
  const target = assistantTarget.value;
  if (target && assistantOperation.value === 'translate') {
    openDetail(target);
    detailLanguage.value = 'zh';
    return;
  }
  if (target) useTemplate({ ...target, content });
  else { let refs: import('@/types').RefItem[] = []; if (image) { try { const response = await post<{ ref: import('@/types').RefItem }>('/api/references', image.dataUrl ? { data: image.dataUrl, name: image.name } : { ref: image }); refs = [response.ref]; } catch (failure: any) { msg.error(`参考图添加失败：${failure.message}，提示词仍可使用`); } } studio.sendToCreate({ prompt: content, ...(refs.length ? { refs } : {}) }); router.push('/create'); }
}
function assistantCompleted(job: LlmJob) { if (job.operation === 'translate' && assistantTarget.value && detailPrompt.value?.id === assistantTarget.value.id) loadTranslations(assistantTarget.value.id); }

function addImageUrl() {
  const url = safeExternalUrl(imageUrl.value.trim());
  if (!url) return msg.warning('请填写有效的 HTTP 或 HTTPS 图片链接');
  if (!editForm.images.includes(url)) editForm.images.push(url);
  imageUrl.value = '';
}

async function onPickImagesFromGallery(picked: ImageItem[]) {
  if (!picked.length) return;
  const session = editorSession;
  imagesPicking.value = true;
  let added = 0;
  let failed = 0;
  try {
    for (const item of picked) {
      try {
        const response = await fetch(item.url);
        if (!response.ok) throw new Error('读取原图失败');
        const blob = await response.blob();
        if (!blob.size) throw new Error('读取原图失败');
        if (blob.size > 20 * 1024 * 1024) throw new Error('图片超过 20MB');
        const data = await fileToDataUrl(new File([blob], item.file || 'image.png', { type: blob.type || 'image/png' }));
        const result = await post<{ url: string }>('/api/prompt-images', { data });
        if (session !== editorSession || !editorShow.value || unmounted) return;
        if (!result.url) throw new Error('图片上传响应缺少地址');
        if (!editForm.images.includes(result.url)) { editForm.images.push(result.url); added += 1; }
      } catch (error: any) {
        failed += 1;
        if (session === editorSession && !unmounted) msg.error(`${item.file}：${error.message || '添加失败'}`);
      }
    }
    if (session !== editorSession || !editorShow.value || unmounted) return;
    if (added) msg.success(`已从图片库添加 ${added} 张示例图片`);
    else if (!failed) msg.info('所选图片已在示例图片中');
  } finally { if (session === editorSession) imagesPicking.value = false; }
}

async function onImageSelect(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!files.length) return;
  const session = editorSession;
  imagesUploading.value = true;
  try {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const data = await fileToDataUrl(file);
        const result = await post<{ url: string }>('/api/prompt-images', { data });
        if (session !== editorSession || !editorShow.value || unmounted) return;
        if (!result.url) throw new Error('图片上传响应缺少地址');
        if (!editForm.images.includes(result.url)) editForm.images.push(result.url);
      } catch (error: any) {
        if (session === editorSession && !unmounted) msg.error(`${file.name}：${error.message || '图片上传失败'}`);
      }
    }
  } finally { if (session === editorSession) imagesUploading.value = false; }
}

async function savePrompt() {
  if (!editForm.content.trim()) return msg.warning('请填写提示词内容');
  if (savingPrompt.value || imagesBusy.value) return;
  savingPrompt.value = true;
  try {
    const body = { title: editForm.title.trim() || '未命名提示词', category: editForm.category?.trim() || '创意综合', content: editForm.content, negative: editForm.negative, images: editForm.images };
    if (editForm.id) {
      await patch(`/api/prompts/${editForm.id}`, { ...body, versionNote: editForm.versionNote || '编辑更新' });
      msg.success('提示词已更新（已记录新版本）');
    } else {
      await post('/api/prompts', body);
      msg.success('提示词已添加');
    }
    editorShow.value = false;
    if (editForm.id) await refreshPrompts();
    else await reloadPrompts();
  } catch (error: any) { msg.error(error.message || '提示词保存失败'); }
  finally { savingPrompt.value = false; }
}

async function toggleFav(p: PromptTemplate) {
  try {
    await patch(`/api/prompts/${p.id}`, { favorite: !p.favorite });
    p.favorite = !p.favorite;
    if (detailPrompt.value?.id === p.id) detailPrompt.value.favorite = p.favorite;
    await refreshPrompts();
  } catch (error: any) { msg.error(error.message || '收藏失败'); }
}

async function removePrompt(id: string) {
  try {
    await del(`/api/prompts/${id}`);
    await refreshPrompts();
    msg.success('已删除');
  } catch (error: any) { msg.error(error.message || '删除失败'); }
}

function useTemplate(p: PromptTemplate) {
  detailShow.value = false;
  const vars = extractVars(p.content);
  if (vars.length) {
    activeTpl.value = p;
    activeVars.value = vars;
    varMap.value = Object.fromEntries(vars.map((v) => [v, '']));
    varShow.value = true;
    return;
  }
  patch(`/api/prompts/${p.id}`, { bumpUse: true }).catch(() => {});
  studio.sendToCreate({ prompt: p.content, negativePrompt: p.negative });
  router.push('/create');
  msg.success('已带入创作页');
}

function confirmUseReplaced() {
  if (!activeTpl.value) return;
  patch(`/api/prompts/${activeTpl.value.id}`, { bumpUse: true }).catch(() => {});
  studio.sendToCreate({ prompt: previewReplaced.value, negativePrompt: activeTpl.value.negative });
  varShow.value = false;
  router.push('/create');
}

async function openVersions(p: PromptTemplate) {
  versionTarget.value = p;
  const r = await get(`/api/prompts/${p.id}/versions`);
  versions.value = r.items || [];
  versionShow.value = true;
}

async function restoreVersion(v: PromptVersion) {
  if (!versionTarget.value) return;
  await patch(`/api/prompts/${versionTarget.value.id}`, {
    content: v.content,
    negative: v.negative,
    versionNote: `恢复自 ${fmtTime(v.created_at)}`,
  });
  versionShow.value = false;
  await refreshPrompts();
  msg.success('已恢复该版本');
}

function applyPreset(pr: ParamPreset) {
  studio.sendToCreate({ modelId: pr.model_id, params: pr.params as any });
  router.push('/create');
  msg.success(`已载入预设「${pr.name}」`);
}

async function removePreset(id: string) {
  await del(`/api/presets/${id}`);
  await loadPresets();
}

function reuseHistory(h: any) {
  studio.sendToCreate({
    prompt: h.prompt,
    negativePrompt: h.negativePrompt,
    modelId: h.modelId,
    modelName: h.model,
    providerId: h.provider,
    params: h.params,
    refs: h.refs,
  });
  router.push('/create');
  msg.success('已一键复用历史任务参数');
}

async function saveHistoryAsTemplate(h: any) {
  await post('/api/prompts', {
    title: h.prompt.slice(0, 24),
    category: '历史收藏',
    content: h.prompt,
    negative: h.negativePrompt || '',
  });
  await reloadPrompts();
  msg.success('已保存到提示词模板库');
}

function copy(text: string) {
  copyToClipboard(text).then(() => msg.success('提示词已复制')).catch(() => msg.error('复制失败，请手动选择内容复制'));
}

onMounted(() => {
  reloadPrompts();
  loadSources();
  loadPresets().catch((error) => msg.error(error.message || '参数预设加载失败'));
  loadHistory().catch((error) => msg.error(error.message || '历史记录加载失败'));
});

onUnmounted(() => {
  unmounted = true;
  translationRequest += 1;
  sourcesRequest += 1;
  clearTimeout(searchTimer);
  clearTimeout(sourcesTimer);
});
</script>

<style scoped>
.page-wrap { padding: 26px; gap: 18px; }
.page-title { font-size: 23px; font-weight: 650; }
.page-scroll { padding-right: 4px; }
.prompt-library-count { margin-left: auto; font-size: 13px; color: var(--pc-text-3); }
.library-selection { display:flex; align-items:center; flex-wrap:wrap; gap:14px; margin:0 0 18px; font-size:13px; }
.selection-help { margin-left:auto; font-size:13px; color:var(--pc-text-3); }
.translation-workspace { border:1px solid var(--pc-border); border-radius:12px; background:var(--pc-surface-2); margin-bottom:20px; }
.translation-workspace-head { display:flex; gap:18px; align-items:center; justify-content:space-between; padding:17px 20px; }
.translation-workspace-head > div:first-child { display:flex; gap:16px; flex-wrap:wrap; align-items:center; min-width:0; }
.translation-workspace-head strong { font-size:15px; }.translation-workspace-head span { font-size:13px; color:var(--pc-text-3); }
.translation-workspace-actions { display:flex; gap:8px; flex-wrap:wrap; }
.translation-task-list { border-top:1px solid var(--pc-border); max-height:270px; overflow:auto; padding:0 20px; }
.translation-task-row { display:flex; align-items:center; gap:12px; padding:13px 0; border-bottom:1px solid var(--pc-border); }.translation-task-row:last-child { border-bottom:0; }
.translation-task-row > div { display:flex; flex-direction:column; gap:5px; min-width:0; flex:1; }.translation-task-row strong { font-size:13px; }.translation-task-row span { font-size:12px; color:var(--pc-text-3); overflow-wrap:anywhere; }
.card-language-tools { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.card-language-switch { display:flex; gap:12px; }.card-language-switch button { padding:5px 0; background:none; border:0; border-bottom:2px solid transparent; color:var(--pc-text-3); cursor:pointer; font-size:12px; }.card-language-switch button.active { color:var(--pc-primary); border-bottom-color:var(--pc-primary); }
.card-compare { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; }.card-compare > div { padding:12px 14px; background:var(--pc-surface-2); border-radius:8px; }.card-compare span { font-size:11px; color:var(--pc-text-3); }.card-compare p { margin:6px 0 0; white-space:pre-wrap; font-size:13px; line-height:1.7; max-height:220px; overflow:auto; overflow-wrap:anywhere; }
.card-translation-status { color:var(--pc-text-3); font-size:12px; }.card-translation-error { display:flex; flex-direction:column; gap:4px; font-size:12px; color:#fb7185; overflow-wrap:anywhere; }
.card-translation-error :deep(.n-button) { align-self:flex-start; }
.detail-translation-state { display:flex; align-items:center; gap:12px; font-size:13px; color:var(--pc-text-3); }
@media(max-width:760px) { .page-wrap { padding:16px; }.translation-workspace-head { align-items:flex-start; flex-direction:column; padding:15px; }.translation-workspace-actions { width:100%; }.translation-task-list { padding:0 15px; }.translation-task-row { flex-wrap:wrap; }.selection-help { margin-left:0; width:100%; }.prompt-library-count { display:none; } }
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.header-ops { display: flex; align-items: center; flex-wrap:wrap; gap: 10px; }
.source-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; }
.editor-field-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; flex-wrap: wrap; }
.editor-ai-tools { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.editor-vars { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 6px; font-size: 11px; }
.editor-assistant { margin-top: 10px; padding: 12px; border: 1px solid var(--pc-border); border-radius: 10px; background: var(--pc-surface-2); }
.field-label { font-size: 12px; color: var(--pc-text-3); }
.prompt-sort-hint { margin-left: auto; color: var(--pc-text-3); font-size: 12px; }
.prompt-created { color: var(--pc-text-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.category-bar { padding-top: 2px; }
.cat-pill { display: inline-flex; align-items: center; gap: 5px; }
.loading-wrap { min-height: 260px; display: flex; align-items: center; justify-content: center; gap: 12px; color: var(--pc-text-3); }
.load-more { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 12px; padding: 20px 0 8px; font-size: 12px; }
.inline-error { color: #fb7185; font-size: 12px; }
.prompt-cover { position: relative; padding: 0; border: 0; overflow: hidden; background: var(--pc-surface-2); border-radius: 8px; height: 190px; width: 100%; cursor: pointer; }
.prompt-cover img { width: 100%; height: 100%; object-fit: cover; }
.image-count { position: absolute; bottom: 8px; right: 8px; color: white; background: rgba(0,0,0,.6); padding: 3px 7px; border-radius: 5px; font-size: 11px; }
.image-unavailable { object-fit: contain !important; color: var(--pc-text-3); font-size: 12px; }
.title-button { border: 0; padding: 0; font-weight: 600; text-align: left; background: transparent; color: var(--pc-text); cursor: pointer; }
.prompt-origin { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--pc-text-3); font-size: 11px; }
.prompt-origin a, .source-heading a, .detail-meta a { display: inline-flex; align-items: center; gap: 5px; color: var(--pc-primary); text-decoration: none; }
.prompt-origin a:hover, .source-heading a:hover, .detail-meta a:hover { text-decoration: underline; }
.local-edited { color: var(--pc-primary); }
.source-intro { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 4px 0 10px; }
.source-intro b { font-size: 14px; }
.source-intro p { font-size: 12px; color: var(--pc-text-3); margin: 6px 0 0; line-height: 1.6; }
.source-intro-side { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; }
.source-total { font-size: 12px; color: var(--pc-text-2); white-space: nowrap; }
.source-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
.source-card { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.source-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.source-heading a { color: var(--pc-text); font-weight: 600; font-size: 14px; line-height: 1.5; }
.source-tags { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; flex-shrink: 0; }
.source-count { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.source-count strong { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
.source-count span { font-size: 12px; color: var(--pc-text-3); }
.source-count .source-limit { font-size: 11px; color: var(--pc-text-3); background: var(--pc-surface-2); border: 1px solid var(--pc-border); padding: 1px 7px; border-radius: 999px; }
.source-stats { margin: 0; display: flex; flex-direction: column; gap: 7px; font-size: 12px; }
.source-stats div { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.source-stats dt { color: var(--pc-text-3); flex-shrink: 0; }
.source-stats dd { margin: 0; text-align: right; color: var(--pc-text-2); font-variant-numeric: tabular-nums; }
.source-changes { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--pc-text-3); }
.source-progress { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--pc-primary); margin: 0; }
.source-error { font-size: 12px; line-height: 1.5; color: #fb7185; margin: 0; overflow-wrap: anywhere; }
.source-note { font-size: 12px; line-height: 1.5; color: var(--pc-text-3); margin: 0; }
.source-ops { display: flex; gap: 8px; margin-top: auto; padding-top: 8px; flex-wrap: wrap; align-items: center; }
.source-ops-right { display: flex; align-items: center; gap: 4px; margin-left: auto; }
.source-form, .delete-source { display: flex; flex-direction: column; gap: 14px; }
.form-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.form-field > label { font-size: 12px; font-weight: 600; color: var(--pc-text-2); }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.field-hint { margin: 0; font-size: 11px; line-height: 1.6; color: var(--pc-text-3); }
.delete-source p { margin: 0; font-size: 14px; }
.editor-image-section { display: flex; flex-direction: column; gap: 10px; font-size: 12px; }
.editor-images-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.editor-image-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.editor-images { display: flex; gap: 8px; flex-wrap: wrap; }
.editor-images > div { width: 88px; height: 88px; position: relative; }
.editor-images img { width: 100%; height: 100%; object-fit: cover; border-radius: 8px; background: var(--pc-surface-2); }
.editor-images button { position: absolute; right: 3px; top: 3px; border: 0; border-radius: 5px; background: rgba(0,0,0,.65); color: white; padding: 3px; display: flex; cursor: pointer; }
.image-url-row { display: flex; gap: 8px; }
.prompt-detail { max-height: 68vh; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; }
.detail-images { display: flex; justify-content: center; gap: 10px; overflow-x: auto; background: var(--pc-surface-2); padding: 10px; border-radius: 8px; flex-shrink: 0; }
.detail-images img { max-height: 330px; max-width: 100%; object-fit: contain; border-radius: 6px; flex-shrink: 0; }
.detail-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--pc-text-3); }
.detail-content { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.7; color: var(--pc-text); }
.detail-negative { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: #fb7185; white-space: pre-wrap; }
.detail-ops { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.detail-ops > span { margin-right: auto; font-size: 11px; }
.translation-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.lang-switch { display: inline-flex; padding: 2px; border-radius: 8px; background: var(--pc-surface-2); border: 1px solid var(--pc-border); }
.lang-btn { border: 0; background: transparent; color: var(--pc-text-3); font-size: 12px; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
.lang-btn.active { background: var(--pc-primary); color: #fff; font-weight: 600; }
.lang-btn:disabled { opacity: .45; cursor: not-allowed; }
.detail-translate-panel { padding: 10px 12px; border: 1px solid var(--pc-border); border-radius: 8px; background: var(--pc-surface-2); }
.translate-stale { margin: 0; font-size: 12px; color: #d97706; }
.detail-compare { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 18px; }
.detail-compare > div { min-width: 0; padding: 12px 14px; border: 1px solid var(--pc-border); border-radius: 10px; background: var(--pc-surface-2); }
.compare-label { display: block; margin-bottom: 8px; font-size: 12px; color: var(--pc-text-3); }
@media (max-width: 760px) { .detail-compare { grid-template-columns: 1fr; } }

.cat-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.cat-pill {
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}

.cat-pill.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
  font-weight: 600;
}

.empty-wrap {
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
  gap: 18px;
}

.tpl-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.tpl-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.tpl-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.tpl-title {
  font-size: 16px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ico-btn {
  border: none;
  background: transparent;
  color: var(--pc-text-3);
  cursor: pointer;
  padding: 2px;
}

.ico-btn.fav {
  color: #f59e0b;
}

.tpl-body {
  font-size: 14px;
  line-height: 1.75;
  color: var(--pc-text-2);
  white-space: pre-wrap;
}

.tpl-neg {
  font-size: 12px;
  color: #fb7185;
  opacity: 0.85;
}

.tpl-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid var(--pc-border);
  gap: 8px;
  flex-wrap: wrap;
}

.tpl-ops {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.preset-kv {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.kv-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(var(--pc-primary-rgb), 0.12);
  color: var(--pc-text);
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hist-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  align-items: center;
}

.hist-thumb {
  width: 72px;
  height: 72px;
  border-radius: 8px;
  object-fit: cover;
  flex-shrink: 0;
}

.hist-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hist-meta, .hist-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.hist-prompt {
  font-size: 13px;
}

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

.ver-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 480px;
  overflow-y: auto;
}

.ver-card {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ver-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ver-content {
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  color: var(--pc-text-2);
}

.empty-box {
  padding: 48px;
  text-align: center;
}

@media (max-width: 760px) {
  .page-title-row { flex-wrap: wrap; gap: 10px; }
  .header-ops { margin-left: auto; }
  .source-bar { flex-wrap: wrap; }
  .source-grid, .tpl-grid { grid-template-columns: minmax(0, 1fr); }
  .form-row { grid-template-columns: 1fr; }
  .detail-images img { max-height: 250px; }
  .source-stats div { flex-wrap: wrap; gap: 3px; }
  .source-ops-right { margin-left: 0; }
}
</style>
