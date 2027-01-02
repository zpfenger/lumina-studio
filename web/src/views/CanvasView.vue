<template>
  <div class="canvas-shell">
    <!-- 左侧本地素材面板（独立滚动作、点击或拖拽放到画布） -->
    <aside v-if="showAssets" class="asset-drawer glass-panel">
      <div class="asset-head">
        <div class="asset-head-title">
          <Images :size="15" style="color:var(--pc-primary)" />
          <span>本地素材</span>
          <span class="muted-3" style="font-size: 11px; font-weight:400">{{ assetTotal || assetImages.length }}</span>
        </div>
        <n-button size="tiny" quaternary title="收起素材栏" @click="showAssets = false">
          <PanelLeftClose :size="15" />
        </n-button>
      </div>

      <div class="asset-search">
        <n-input v-model:value="assetSearch" size="tiny" clearable placeholder="搜索图片或提示词…" @update:value="debouncedLoadAssets" />
        <button class="fav-mini" :class="{ on: assetFavOnly }" title="仅看收藏" @click="toggleAssetFav">
          <Heart :size="13" :fill="assetFavOnly ? 'currentColor' : 'none'" />
        </button>
      </div>

      <div class="asset-tip muted-3">单击添加到画布中心，或直接拖拽放置</div>
      <n-button size="tiny" secondary style="margin: 0 12px 10px" @click="showReferencePicker = true">从参考图库添加</n-button>

      <div ref="assetScrollRef" class="asset-scroll" @scroll="onAssetScroll">
        <div class="asset-grid">
          <div
            v-for="img in assetImages"
            :key="img.id"
            class="asset-tile"
            draggable="true"
            :title="img.prompt || img.file"
            @dragstart="onAssetDragStart(img, $event)"
            @click="addImageNodes([img], undefined, true)"
          >
            <img :src="`${img.thumb}?w=256`" loading="lazy" decoding="async" :alt="img.file" />
            <span class="asset-add-tag">+</span>
          </div>
        </div>
        <div v-if="assetImages.length" class="asset-pager">
          <PagerBar
            compact
            :mode="assetPagerMode"
            :page="assetPagerPage"
            :last-page="assetPagerLastPage"
            :total-pages="assetPagerTotalPages"
            :total="assetTotal"
            :loaded-count="assetImages.length"
            :page-size="assetPagerSize"
            :has-more="assetHasMore"
            :loading="assetLoading"
            :loading-more="assetLoadingMore"
            unit="张"
            @update:mode="setAssetPagerMode"
            @update:page="goAssetPage"
            @more="loadMoreAssets"
          />
        </div>
      </div>
    </aside>

    <!-- 右侧无限画布主工作区 -->
    <div
      class="canvas-root glass-panel"
      tabindex="0"
      @keydown="onKeyDown"
      @keyup="onKeyUp"
      @paste="onPaste"
      @dragover.prevent
      @drop.prevent="onCanvasDrop"
    >
      <!-- 顶部浮空工具栏 -->
      <div class="canvas-topbar glass-panel">
        <div class="tb-group">
          <n-button v-if="!showAssets" size="small" secondary title="展开素材栏" @click="showAssets = true">
            <template #icon><PanelLeftOpen :size="14" /></template>素材
          </n-button>
          <n-select
            v-model:value="activeCanvasId"
            size="small"
            style="width: 148px"
            :options="canvasOptions"
            @update:value="switchCanvas"
          />
          <n-button size="small" quaternary title="新建画布" @click="createNewCanvas"><Plus :size="15" /></n-button>
          <n-button size="small" quaternary title="重命名" @click="renameCanvas"><Pencil :size="14" /></n-button>
          <n-dropdown :options="canvasMoreOptions" trigger="click" @select="onCanvasMore">
            <n-button size="small" quaternary title="更多操作"><MoreHorizontal :size="15" /></n-button>
          </n-dropdown>
          <span class="save-ind muted-3">{{ saving ? '保存中…' : '已保存' }}</span>
        </div>

        <div class="tb-group">
          <n-button size="small" type="primary" secondary @click="addPromptNode()">
            <template #icon><Sparkles :size="14" /></template>生图节点
          </n-button>
          <n-button size="small" secondary @click="pendingWireUpload = null; uploadRef?.click()">
            <template #icon><Upload :size="14" /></template>上传图
          </n-button>
          <input ref="uploadRef" type="file" accept="image/*" multiple hidden @change="onUploadLocal" />
          <input ref="importRef" type="file" accept="application/json" hidden @change="onImportJson" />
          <n-button size="small" secondary @click="addNoteNode()">
            <template #icon><StickyNote :size="14" /></template>文本备注
          </n-button>
          <n-button size="small" secondary @click="addEmptyGroup()">
            <template #icon><FolderKanban :size="14" /></template>分组
          </n-button>
        </div>

        <div class="tb-group">
          <n-button size="small" quaternary :disabled="!canUndo" title="撤销 (Ctrl+Z)" @click="undo"><Undo2 :size="15" /></n-button>
          <n-button size="small" quaternary :disabled="!canRedo" title="重做 (Ctrl+Shift+Z)" @click="redo"><Redo2 :size="15" /></n-button>
          <div class="tb-sep" />
          <n-button size="small" :type="toolMode === 'select' ? 'primary' : 'default'" quaternary title="选择/框选 (V)" @click="toolMode = 'select'"><MousePointer2 :size="15" /></n-button>
          <n-button size="small" :type="toolMode === 'pan' ? 'primary' : 'default'" quaternary title="平移画布 (Space / H)" @click="toolMode = 'pan'"><Hand :size="15" /></n-button>
          <n-button size="small" quaternary :title="`切换背景：${bgModeLabel}`" @click="cycleBgMode"><Grid :size="15" /></n-button>
          <n-button size="small" :type="showMinimap ? 'primary' : 'default'" quaternary title="切换小地图" @click="showMinimap = !showMinimap"><MapIcon :size="15" /></n-button>
          <div class="tb-sep" />
          <n-button size="small" quaternary @click="zoomBy(-0.15)"><ZoomOut :size="15" /></n-button>
          <span class="mono zoom-txt" title="点击重置 100%" @click="resetZoom">{{ Math.round(viewport.zoom * 100) }}%</span>
          <n-button size="small" quaternary @click="zoomBy(0.15)"><ZoomIn :size="15" /></n-button>
          <n-button size="small" quaternary title="适应全部内容 (F)" @click="fitView"><Maximize2 :size="14" /></n-button>
          <n-button size="small" quaternary title="快捷键帮助" @click="showHelp = true"><HelpCircle :size="15" /></n-button>
        </div>
      </div>

      <!-- 无限画布视口 -->
      <div
        ref="stageRef"
        class="canvas-stage"
        :class="{ panning: isPanning || toolMode === 'pan' || spaceHeld }"
        :style="stageBgStyle"
        @pointerdown="onStageDown"
        @pointermove="onStageMove"
        @pointerup="onStageUp"
        @pointercancel="onStageUp"
        @lostpointercapture="onStageUp"
        @wheel="onWheel"
        @contextmenu.prevent="onStageContextMenu"
      >
        <div
          class="canvas-world"
          :style="{ transform: `translate(${Math.round(viewport.x)}px, ${Math.round(viewport.y)}px) scale(${viewport.zoom})` }"
        >
          <!-- 连线层（支持点击选中、右键菜单、悬停高亮、生图流动动效、实时拖拽预览线） -->
          <svg class="edges-svg">
            <defs>
              <marker id="cv-arrow-default" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill="var(--pc-primary)" />
              </marker>
              <marker id="cv-arrow-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill="var(--pc-accent)" />
              </marker>
            </defs>
            <g
              v-for="e in visibleEdges"
              :key="e.id"
              class="edge-group"
              :class="{ selected: selectedEdgeId === e.id, hovered: hoveredEdgeId === e.id }"
              @pointerenter="hoveredEdgeId = e.id"
              @pointerleave="hoveredEdgeId === e.id && (hoveredEdgeId = null)"
              @pointerdown.stop="onEdgePointerDown(e, $event)"
              @contextmenu.stop.prevent="onEdgeContextMenu(e, $event)"
            >
              <title>点击选中连线（可改接端点、拖中点调弧度或按 Delete 删除）</title>
              <path :d="e.d" fill="none" stroke="transparent" stroke-width="16" style="cursor:pointer; pointer-events:stroke" />
              <path
                :d="e.d"
                fill="none"
                :class="{ 'edge-flowing': e.flowing }"
                :stroke="e.flowing || e.highlighted || selectedEdgeId === e.id || hoveredEdgeId === e.id ? 'var(--pc-accent)' : 'var(--pc-primary)'"
                :stroke-width="selectedEdgeId === e.id ? 3.2 : hoveredEdgeId === e.id ? 3 : e.flowing || e.highlighted ? 2.8 : 2"
                :stroke-dasharray="e.flowing ? '8 6' : e.isRef ? '6 4' : 'none'"
                :marker-end="e.flowing || e.highlighted || selectedEdgeId === e.id || hoveredEdgeId === e.id ? 'url(#cv-arrow-accent)' : 'url(#cv-arrow-default)'"
                :opacity="e.flowing || selectedEdgeId === e.id || hoveredEdgeId === e.id ? 0.98 : selectedIds.size ? (e.highlighted ? 1 : 0.28) : 0.78"
              />
            </g>
          </svg>

          <!-- 分组框层 -->
          <div
            v-for="g in groups"
            :key="g.id"
            class="cv-group"
            :class="{ selected: selectedGroupId === g.id }"
            :style="{
              left: `${g.x}px`,
              top: `${g.y}px`,
              width: `${g.w}px`,
              height: `${g.h}px`,
              borderColor: g.color,
              backgroundColor: `${g.color}14`,
            }"
            @pointerdown.stop="onGroupDown(g, $event)"
          >
            <div class="group-header" :style="{ backgroundColor: `${g.color}24` }">
              <input v-model="g.title" class="group-title-input" @pointerdown.stop @change="commitHistory()" />
              <div class="group-tools" @pointerdown.stop>
                <button v-for="c in GROUP_COLORS" :key="c" class="g-dot" :style="{ background: c }" @click="g.color = c; commitHistory()" />
                <button class="g-del" title="删除分组框" @click="removeGroup(g.id)">×</button>
              </div>
            </div>
            <div class="resize-handle" @pointerdown.stop="onGroupResizeDown(g, $event)" />
          </div>

          <!-- 节点层 -->
          <div
            v-for="node in visibleSortedNodes"
            :key="node.id"
            :data-node-id="node.id"
            class="cv-node"
            :class="[
              `type-${node.type}`,
              {
                selected: selectedIds.has(node.id),
                related: !selectedIds.has(node.id) && relatedNodeIds.has(node.id),
                'wire-target': isWireCandidateNode(node),
                'wire-target-hover': wiring?.hoverNodeId === node.id,
                locked: node.locked,
                'is-generating': node.type === 'prompt' && isNodeGenerating(node),
              },
            ]"
            :style="{
              left: `${node.x}px`,
              top: `${node.y}px`,
              width: `${node.w}px`,
              height: `${nodeHeight(node)}px`,
              zIndex: node.z,
            }"
            @pointerdown.stop="onNodeDown(node, $event)"
            @dblclick.stop="onNodeDblClick(node)"
            @contextmenu.stop.prevent="onNodeContextMenu(node, $event)"
          >
            <!-- 锁定徽标（点击快速解锁） -->
            <button
              v-if="node.locked"
              type="button"
              class="node-lock-badge"
              title="已锁定位置，点击解锁"
              @pointerdown.stop
              @click.stop="toggleNodeLock(node)"
            >
              <Lock :size="11" />
            </button>

            <!-- 图片节点 -->
            <template v-if="node.type === 'image'">
              <div class="img-node-wrap">
                <img
                  :src="imageNodeSrc(node)"
                  :alt="node.title || 'image'"
                  loading="lazy"
                  decoding="async"
                  draggable="false"
                  @load="onImageNodeLoad(node, $event)"
                />
                <div class="img-node-bar">
                  <span class="img-node-title">{{ node.title || node.file || '参考图' }}</span>
                  <div class="img-node-ops" @pointerdown.stop>
                    <button title="以此图创建生图节点" @click="addPromptNode([node])"><Sparkles :size="13" /></button>
                    <button v-if="node.imageId" title="查看大图" @click="openNodeDetail(node.imageId)"><Eye :size="13" /></button>
                    <button title="删除" @click="deleteNodes([node.id])"><X :size="13" /></button>
                  </div>
                </div>
                <span v-if="selectedIds.has(node.id)" class="sel-index">
                  {{ selectedImageOrder(node.id) }}
                </span>
              </div>
              <!-- 左侧输入连线端口 -->
              <div
                class="port port-in port-subtle"
                title="接收连线"
                @pointerdown.stop
              />
              <!-- 右侧输出连线端口：拖到目标节点连线，或松开在空白处选择新建节点 -->
              <div
                class="port port-out"
                title="拖拽连线到节点，或在空白处松开新建节点"
                @pointerdown.stop="startWire(node, $event)"
              />
              <span v-if="resizingNodeId === node.id" class="resize-dim-pill mono">{{ node.w }} × {{ nodeHeight(node) }}</span>
              <div v-if="!node.locked" class="resize-handle" title="拖拽缩放（按住 Shift 自由比例）" @pointerdown.stop="onNodeResizeDown(node, $event)" />
            </template>

            <!-- 备注/文本节点 -->
            <template v-else-if="node.type === 'note'">
              <div
                class="port port-in port-subtle"
                title="接收连线"
                @pointerdown.stop
              />
              <div
                class="port port-out port-subtle"
                title="拖拽连线到节点，或在空白处松开新建节点"
                @pointerdown.stop="startWire(node, $event)"
              />
              <div class="note-node" :style="{ background: noteBg(node.color) }">
                <div class="note-head">
                  <span>文本备注</span>
                  <div class="note-dots" @pointerdown.stop>
                    <button v-for="c in NOTE_COLORS" :key="c.id" class="g-dot" :style="{ background: c.dot }" @click="node.color = c.id; commitHistory()" />
                    <button class="g-del" @click="deleteNodes([node.id])">×</button>
                  </div>
                </div>
                <textarea
                  v-model="node.text"
                  class="note-textarea"
                  placeholder="写下构图思路、提示词草稿或修改要点…"
                  @pointerdown.stop="bringToFront(node)"
                  @change="commitHistory()"
                />
              </div>
              <span v-if="resizingNodeId === node.id" class="resize-dim-pill mono">{{ node.w }} × {{ nodeHeight(node) }}</span>
              <div v-if="!node.locked" class="resize-handle" title="拖拽调整大小" @pointerdown.stop="onNodeResizeDown(node, $event)" />
            </template>

            <!-- 提示词生图节点 -->
            <template v-else-if="node.type === 'prompt'">
              <!-- 左侧输入端口（接收参考图/备注连线） -->
              <div class="port port-in" title="接收参考图或备注连线" @pointerdown.stop />
              <!-- 右侧输出端口（可拉出连线新建下游节点，生成结果也自动落在此侧） -->
              <div
                class="port port-out port-gen-out"
                title="拖拽连线到其他节点，或在空白处松开新建节点"
                @pointerdown.stop="startWire(node, $event)"
              />
              <div class="prompt-node">
                <div class="pn-head">
                  <div style="display:flex; align-items:center; gap:6px; min-width:0">
                    <Sparkles :size="14" style="color:var(--pc-primary); flex-shrink:0" />
                    <b>生图节点</b>
                    <span v-if="node.refNodeIds?.length" class="pill-tag">{{ node.refNodeIds.length }} 参考图</span>
                  </div>
                  <div class="pn-head-ops" @pointerdown.stop>
                    <button type="button" class="pn-tpl-btn" title="选择多个生图渠道" @click="openChannelEditor(node)">渠道 {{ channelsForNode(node).length }}</button>
                    <button type="button" class="pn-tpl-btn" title="从提示词模板填入" @click="openTemplatePicker(node)">
                      <BookMarked :size="12" />
                      <span>模板</span>
                    </button>
                    <button class="g-del" @click="deleteNodes([node.id])">×</button>
                  </div>
                </div>
                <div class="pn-body" @pointerdown.stop="bringToFront(node)">
                  <div v-if="channelsForNode(node).length <= 1" class="pn-row">
                    <n-select
                      v-model:value="node.modelId"
                      size="tiny"
                      :options="providerGroupedModelOptions"
                      :consistent-menu-width="false"
                      placeholder="选择模型"
                      style="flex: 1; min-width: 0"
                      @update:value="onPromptNodeModelChange(node)"
                    />
                    <n-select
                      v-if="!isComfyEntry(node.modelId)"
                      v-model:value="node.size"
                      size="tiny"
                      :options="sizesForEntry(node.modelId)"
                      :consistent-menu-width="false"
                      :title="sizeTooltipFor(node.modelId, node.size)"
                      placeholder="尺寸"
                      style="width: 144px; flex-shrink: 0"
                      @update:value="commitHistory()"
                    />
                  </div>
                  <div v-if="channelsForNode(node).length <= 1 && isComfyEntry(node.modelId)" class="pn-resolution-row">
                    <label>
                      <span>宽高比</span>
                      <n-select
                        :value="comfyResolutionFor(node).aspectRatio"
                        size="tiny"
                        :options="COMFY_ASPECT_RATIO_OPTIONS"
                        :consistent-menu-width="false"
                        @update:value="(value: string) => setNodeAspectRatio(node, value)"
                      />
                    </label>
                    <label>
                      <span>百万像素</span>
                      <n-input-number
                        :value="nodeMegapixels(node)"
                        :min="0.1"
                        :max="16"
                        :step="0.01"
                        :precision="2"
                        size="tiny"
                        placeholder="MP"
                        @update:value="(value: number | null) => setNodeMegapixels(node, value)"
                      />
                    </label>
                  </div>
                  <div v-if="channelsForNode(node).length > 1" class="pn-channel-summary">
                    <button type="button" class="pn-tpl-btn" @click="openChannelEditor(node)">{{ channelsForNode(node).length }} 个渠道 · 预计 {{ plannedChannelImages(channelsForNode(node)) }} 张 · 编辑渠道</button>
                  </div>
                  <div class="pn-prompt-area">
                    <textarea
                      v-model="node.prompt"
                      class="pn-textarea"
                      placeholder="输入提示词（Ctrl+Enter 生成），可从图片右侧圆点拖线连入参考图，右下角可拖拽调整节点大小…"
                      @keydown.ctrl.enter.prevent="generateFromNode(node)"
                      @keydown.meta.enter.prevent="generateFromNode(node)"
                      @change="commitHistory()"
                    />
                    <button
                      type="button"
                      class="pn-inspire-btn"
                      :class="{ 'is-busy': inspiringNodes.has(node.id) }"
                      :disabled="inspiringNodes.has(node.id)"
                      :title="inspiringNodes.has(node.id) ? '处理中…' : node.prompt?.trim() ? '优化当前提示词' : '随机填入模板灵感'"
                      :aria-label="node.prompt?.trim() ? '灵感：优化当前提示词' : '灵感：随机填入模板'"
                      @pointerdown.stop
                      @click.stop="inspireNode(node)"
                    >
                      <Sparkles :size="13" />
                    </button>
                  </div>
                  <div v-if="node.refNodeIds?.length" class="pn-refs">
                    <div v-for="rid in node.refNodeIds" :key="rid" class="pn-ref-mini">
                      <img v-if="nodeById(rid)?.url" :src="nodeById(rid)?.thumb || nodeById(rid)?.url" />
                      <button title="断开参考图" @click="unlinkRef(node, rid)">×</button>
                    </div>
                  </div>
                  <div class="pn-foot">
                    <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1">
                      <n-select
                        v-if="channelsForNode(node).length <= 1 && (modelFromEntry(node.modelId)?.caps.maxCount || 1) > 1"
                        :value="nodeBatchCount(node)"
                        size="tiny"
                        style="width: 64px; flex-shrink:0"
                        :options="[1, 2, 3, 4].slice(0, modelFromEntry(node.modelId)?.caps.maxCount || 1).map((n) => ({ label: `${n}张`, value: n }))"
                        @update:value="(v: number) => setNodeBatchCount(node, v)"
                      />
                      <button v-if="batchesForNode(node).length" type="button" class="pn-batch-open" :title="nodeBatchHint(node)" @click="openBatchTasks(node)">{{ nodeBatchHint(node) }}</button>
                      <button v-else-if="node.pendingGenerationSubmissions?.length" type="button" class="pn-batch-open" @click="openBatchTasks(node)">{{ node.pendingGenerationSubmissions.length }} 次提交待确认</button>
                      <span v-else-if="taskForNode(node)" class="pn-status">{{ taskStatusHint(taskForNode(node)!) }}</span>
                    </div>
                    <n-button
                      size="tiny"
                      type="primary"
                      :loading="submittingNodes.has(node.id)"
                      :disabled="submittingNodes.has(node.id)"
                      @click="generateFromNode(node)"
                    >
                      <template #icon><Sparkles :size="12" /></template>{{ submittingNodes.has(node.id) ? '提交中' : '生成' }}
                    </n-button>
                  </div>
                </div>
              </div>
              <span v-if="resizingNodeId === node.id" class="resize-dim-pill mono">{{ node.w }} × {{ nodeHeight(node) }}</span>
              <div v-if="!node.locked" class="resize-handle" title="拖拽调整生图节点大小" @pointerdown.stop="onNodeResizeDown(node, $event)" />
            </template>
          </div>

          <!-- 高层连线交互覆盖层：选中连线的端点改接手柄、中点调弧手柄、拖拽中/菜单锚定预览线 -->
          <svg v-if="selectedEdge || wiringPreviewPath" class="edges-overlay-svg">
            <template v-if="selectedEdge && !isEdgeHiddenByWiring(selectedEdge.id)">
              <path
                :d="selectedEdge.d"
                fill="none"
                stroke="var(--pc-accent)"
                stroke-width="3.2"
                :stroke-dasharray="selectedEdge.isRef ? '6 4' : 'none'"
                opacity="0.95"
                class="edge-selected-glow"
              />
              <!-- 起点改接手柄 -->
              <g
                class="edge-handle edge-end-handle"
                :transform="`translate(${selectedEdge.x1}, ${selectedEdge.y1}) scale(${edgeHandleScale})`"
                @pointerdown.stop="startReconnectEdge(selectedEdge, 'from', $event)"
              >
                <title>拖动改接起点节点</title>
                <circle r="13" fill="transparent" />
                <circle r="6.5" class="edge-handle-ring from" />
                <circle r="2.4" class="edge-handle-core" />
              </g>
              <!-- 终点改接手柄 -->
              <g
                class="edge-handle edge-end-handle"
                :transform="`translate(${selectedEdge.x2}, ${selectedEdge.y2}) scale(${edgeHandleScale})`"
                @pointerdown.stop="startReconnectEdge(selectedEdge, 'to', $event)"
              >
                <title>拖动改接目标节点（拖到空白处可新建或断开）</title>
                <circle r="13" fill="transparent" />
                <circle r="6.5" class="edge-handle-ring to" />
                <circle r="2.4" class="edge-handle-core" />
              </g>
              <!-- 中点弧度调节手柄 -->
              <g
                class="edge-handle edge-bend-handle"
                :class="{ bent: selectedEdge.hasBend }"
                :transform="`translate(${selectedEdge.midX}, ${selectedEdge.midY}) scale(${edgeHandleScale})`"
                @pointerdown.stop="startBendEdge(selectedEdge, $event)"
                @dblclick.stop="resetEdgeBend(selectedEdge.id)"
              >
                <title>拖动调节连线弧度（双击重置为默认）</title>
                <circle r="14" fill="transparent" />
                <rect x="-5.5" y="-5.5" width="11" height="11" rx="3" transform="rotate(45)" class="edge-bend-diamond" />
              </g>
            </template>

            <!-- 正在拖拽建立/改接的连线预览（含松开弹出节点选择器时的锚定虚线） -->
            <template v-if="wiringPreviewPath">
              <path
                :d="wiringPreviewPath"
                fill="none"
                stroke="var(--pc-accent)"
                stroke-width="2.6"
                stroke-dasharray="6 4"
                class="edge-flowing"
              />
              <circle
                v-if="wiringPreviewEnd"
                :cx="wiringPreviewEnd.x"
                :cy="wiringPreviewEnd.y"
                :r="5.5 * edgeHandleScale"
                fill="var(--pc-accent)"
                stroke="var(--pc-bg-elevated)"
                :stroke-width="2 * edgeHandleScale"
              />
            </template>
          </svg>

          <!-- 拖拽对齐吸附辅助线 -->
          <svg v-if="snapGuides.length" class="guides-svg">
            <line
              v-for="(g, gi) in snapGuides"
              :key="gi"
              :x1="g.orientation === 'v' ? g.pos : g.start"
              :y1="g.orientation === 'v' ? g.start : g.pos"
              :x2="g.orientation === 'v' ? g.pos : g.end"
              :y2="g.orientation === 'v' ? g.end : g.pos"
              stroke="var(--pc-accent)"
              stroke-width="1.5"
              stroke-dasharray="5 4"
              vector-effect="non-scaling-stroke"
            />
          </svg>
        </div>

        <!-- 框选矩形 -->
        <div
          v-if="marquee"
          class="marquee-box"
          :style="{
            left: `${Math.min(marquee.x1, marquee.x2)}px`,
            top: `${Math.min(marquee.y1, marquee.y2)}px`,
            width: `${Math.abs(marquee.x2 - marquee.x1)}px`,
            height: `${Math.abs(marquee.y2 - marquee.y1)}px`,
          }"
        />

        <!-- 选中连线的浮空快捷调节条（屏幕坐标，任意缩放都保持清晰可点） -->
        <div
          v-if="selectedEdgeFloatingStyle && selectedEdge && !wiring && !wireDropMenu.show"
          class="edge-floating-bar glass-panel"
          :style="selectedEdgeFloatingStyle"
          @pointerdown.stop
        >
          <button
            type="button"
            class="efb-btn"
            :class="{ active: selectedEdge.style === 'bezier' }"
            title="贝塞尔曲线"
            @click="setEdgeStyle(selectedEdge.id, 'bezier')"
          >曲线</button>
          <button
            type="button"
            class="efb-btn"
            :class="{ active: selectedEdge.style === 'step' }"
            title="直角折线"
            @click="setEdgeStyle(selectedEdge.id, 'step')"
          >折线</button>
          <button
            type="button"
            class="efb-btn"
            :class="{ active: selectedEdge.style === 'straight' }"
            title="直线"
            @click="setEdgeStyle(selectedEdge.id, 'straight')"
          >直线</button>
          <div class="efb-sep" />
          <button
            v-if="selectedEdge.hasBend"
            type="button"
            class="efb-btn icon-only"
            title="重置连线弧度"
            @click="resetEdgeBend(selectedEdge.id)"
          ><RotateCcw :size="12" /></button>
          <button
            type="button"
            class="efb-btn danger icon-only"
            title="删除连线 (Delete)"
            @click="removeEdge(selectedEdge)"
          ><Trash2 :size="12" /></button>
        </div>

        <!-- 拖线松开在空白处时的新建节点选择弹窗 -->
        <transition name="fade">
          <div
            v-if="wireDropMenu.show"
            class="wire-drop-menu glass-panel"
            :style="wireDropMenuStyle"
            @pointerdown.stop
            @wheel.stop
          >
            <div class="wdm-head">
              <div class="wdm-title">
                <Sparkles :size="13" style="color:var(--pc-accent); flex-shrink:0" />
                <span>{{ wireDropMenu.reconnectEdge ? '改接连线到新节点' : `从「${nodeShortLabel(wireDropMenu.fromId)}」新建节点` }}</span>
              </div>
              <button type="button" class="wdm-close" title="取消 (Esc)" @click="closeWireDropMenu">
                <X :size="13" />
              </button>
            </div>
            <div class="wdm-list">
              <button
                v-for="(opt, idx) in wireDropOptions"
                :key="opt.key"
                type="button"
                class="wdm-item"
                :class="[`tone-${opt.tone}`, { active: wireDropMenu.activeIdx === idx }]"
                @pointerenter="wireDropMenu.activeIdx = idx"
                @click="selectWireDropOption(opt.key)"
              >
                <span class="wdm-icon" :class="`tone-${opt.tone}`">
                  <Sparkles v-if="opt.icon === 'sparkles'" :size="14" />
                  <BookMarked v-else-if="opt.icon === 'template'" :size="14" />
                  <Wand2 v-else-if="opt.icon === 'iterate'" :size="14" />
                  <StickyNote v-else-if="opt.icon === 'note'" :size="14" />
                  <Upload v-else-if="opt.icon === 'upload'" :size="14" />
                  <Unlink v-else :size="14" />
                </span>
                <span class="wdm-copy">
                  <span class="wdm-label-row">
                    <b>{{ opt.label }}</b>
                    <span v-if="opt.badge" class="wdm-badge">{{ opt.badge }}</span>
                  </span>
                  <span class="wdm-desc">{{ opt.desc }}</span>
                </span>
              </button>
            </div>
            <div class="wdm-foot muted-3">
              <span>↑↓ 选择 · Enter 确认 · Esc 取消</span>
            </div>
          </div>
        </transition>
      </div>

      <!-- 可交互小地图（Mini-map，支持点击与连续拖拽平移） -->
      <div
        v-if="showMinimap"
        class="minimap glass-panel"
        @pointerdown.stop="onMinimapDown"
        @pointermove.stop="onMinimapMove"
        @pointerup.stop="onMinimapUp"
        @pointercancel.stop="onMinimapUp"
      >
        <svg :viewBox="minimapViewBox" class="minimap-svg">
          <rect
            v-for="g in groups"
            :key="g.id"
            :x="g.x"
            :y="g.y"
            :width="g.w"
            :height="g.h"
            :stroke="g.color"
            :fill="`${g.color}22`"
            stroke-width="14"
            rx="16"
          />
          <rect
            v-for="n in nodes"
            :key="n.id"
            :x="n.x"
            :y="n.y"
            :width="n.w"
            :height="nodeHeight(n)"
            :fill="selectedIds.has(n.id) ? 'var(--pc-primary)' : n.type === 'prompt' ? '#06b6d4' : n.type === 'note' ? '#f59e0b' : '#94a3b8'"
            opacity="0.85"
            rx="14"
          />
          <rect
            :x="viewportWorldRect.x"
            :y="viewportWorldRect.y"
            :width="viewportWorldRect.w"
            :height="viewportWorldRect.h"
            fill="rgba(99,102,241,0.12)"
            stroke="var(--pc-primary)"
            stroke-width="18"
            rx="10"
          />
        </svg>
      </div>

      <!-- 底部选中浮动操作栏（节点 / 连线） -->
      <transition name="fade">
        <div v-if="selectedIds.size > 0" class="selection-dock glass-panel">
          <span class="sel-count">已选 {{ selectedIds.size }} 项</span>
          <template v-if="selectedImageNodes.length > 0">
            <n-button size="small" type="primary" @click="createPromptWithSelectedRefs">
              <template #icon><Sparkles :size="14" /></template>
              以此 {{ selectedImageNodes.length }} 张作参考生图
            </n-button>
            <n-button size="small" secondary @click="sendSelectedRefsToCreate">
              <template #icon><Wand2 :size="14" /></template>带到创作页
            </n-button>
          </template>
          <n-button size="small" secondary @click="groupSelected">
            <template #icon><FolderKanban :size="14" /></template>编组
          </n-button>
          <n-button v-if="selectedIds.size > 1" size="small" secondary @click="arrangeSelectedRow">
            <template #icon><LayoutGrid :size="14" /></template>整齐排列
          </n-button>
          <n-button size="small" secondary @click="duplicateSelected">
            <template #icon><Copy :size="14" /></template>复制
          </n-button>
          <n-button size="small" secondary type="error" @click="deleteNodes([...selectedIds])">
            <template #icon><Trash2 :size="14" /></template>删除
          </n-button>
        </div>
        <div v-else-if="selectedEdge && !wiring && !wireDropMenu.show" class="selection-dock glass-panel">
          <span class="sel-count">{{ selectedEdge.isRef ? '参考图连线' : '关联连线' }}</span>
          <span class="edge-dock-route">{{ nodeShortLabel(selectedEdge.from) }} → {{ nodeShortLabel(selectedEdge.to) }}</span>
          <span class="muted-3 edge-dock-tip">拖两端圆点可改接 · 拖中点可调弧度</span>
          <div class="tb-sep" />
          <n-button
            size="small"
            :type="selectedEdge.style === 'bezier' ? 'primary' : 'default'"
            secondary
            @click="setEdgeStyle(selectedEdge.id, 'bezier')"
          >曲线</n-button>
          <n-button
            size="small"
            :type="selectedEdge.style === 'step' ? 'primary' : 'default'"
            secondary
            @click="setEdgeStyle(selectedEdge.id, 'step')"
          >折线</n-button>
          <n-button
            size="small"
            :type="selectedEdge.style === 'straight' ? 'primary' : 'default'"
            secondary
            @click="setEdgeStyle(selectedEdge.id, 'straight')"
          >直线</n-button>
          <n-button v-if="selectedEdge.hasBend" size="small" secondary @click="resetEdgeBend(selectedEdge.id)">
            <template #icon><RotateCcw :size="13" /></template>重置弧度
          </n-button>
          <n-button size="small" secondary type="error" @click="removeEdge(selectedEdge)">
            <template #icon><Trash2 :size="14" /></template>删除连线
          </n-button>
        </div>
      </transition>

      <!-- 右键上下文菜单（空白处 / 节点通用） -->
      <n-dropdown
        placement="bottom-start"
        trigger="manual"
        :x="ctxMenu.x"
        :y="ctxMenu.y"
        :options="ctxMenuOptions"
        :show="ctxMenu.show"
        @clickoutside="ctxMenu.show = false"
        @select="onCtxMenuSelect"
      />

      <!-- 重命名画布弹窗 -->
      <n-modal v-model:show="showRenameModal" preset="card" title="重命名画布" style="width: 400px">
        <n-input v-model:value="renameDraft" placeholder="输入画布名称" @keydown.enter="confirmRenameCanvas" />
        <template #footer>
          <div style="display:flex; justify-content:flex-end; gap:8px">
            <n-button size="small" @click="showRenameModal = false">取消</n-button>
            <n-button size="small" type="primary" :disabled="!renameDraft.trim()" @click="confirmRenameCanvas">保存</n-button>
          </div>
        </template>
      </n-modal>

      <!-- 弹窗：选择提示词模板填入生图节点 -->
      <n-modal v-model:show="showTemplates" preset="card" title="选择提示词模板" style="width: min(740px, 92vw)">
        <div class="tpl-modal-body">
          <div class="tpl-toolbar">
            <n-input v-model:value="tplSearch" placeholder="搜索模板标题、分类或内容…" size="small" clearable style="flex: 1" />
            <n-checkbox v-if="tplTargetNode?.prompt?.trim()" v-model:checked="tplAppendMode" size="small">
              追加到末尾
            </n-checkbox>
          </div>
          <div v-if="tplCategories.length > 1" class="tpl-cats">
            <button
              type="button"
              class="tpl-cat-pill"
              :class="{ active: !tplCategory }"
              @click="tplCategory = ''"
            >
              全部 ({{ templates.length }})
            </button>
            <button
              v-for="cat in tplCategories"
              :key="cat.name"
              type="button"
              class="tpl-cat-pill"
              :class="{ active: tplCategory === cat.name }"
              @click="tplCategory = cat.name"
            >
              {{ cat.name }} ({{ cat.count }})
            </button>
          </div>
          <div v-if="!filteredTemplates.length" class="tpl-empty muted-3">
            {{ templates.length ? '没有匹配的提示词模板' : '暂无提示词模板，可在「提示词」页面新建' }}
          </div>
          <div v-else class="tpl-list">
            <div v-for="tpl in filteredTemplates" :key="tpl.id" class="tpl-card" @click="pickTemplate(tpl)">
              <div class="tpl-head">
                <div style="display:flex; align-items:center; gap:6px; min-width:0">
                  <b class="tpl-title">{{ tpl.title }}</b>
                  <n-tag v-if="tpl.favorite" size="tiny" type="warning" :bordered="false">收藏</n-tag>
                  <n-tag v-if="extractVars(tpl.content).length" size="tiny" type="info" :bordered="false">
                    {{ extractVars(tpl.content).length }} 变量
                  </n-tag>
                </div>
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
            <n-input v-model:value="varValues[v]" :placeholder="`输入 ${v}`" @keydown.enter="applyTemplate" />
          </div>
          <div>
            <div class="muted" style="font-size: 12px; margin-bottom:4px">预览效果</div>
            <div class="tpl-preview-box">{{ renderedTemplate }}</div>
          </div>
        </div>
        <template #footer>
          <div style="display:flex; justify-content:flex-end; gap:8px">
            <n-button size="small" @click="showVarModal = false">取消</n-button>
            <n-button size="small" type="primary" @click="applyTemplate">填入节点</n-button>
          </div>
        </template>
      </n-modal>

      <!-- 快捷键帮助弹窗 -->
      <n-modal v-model:show="showHelp" preset="card" title="无限画布操作与快捷键" style="width: 460px">
        <div class="help-grid">
          <b>滚轮</b><span>以鼠标为中心缩放画布（文本框内滚动文字）</span>
          <b>空格 + 拖拽 / 中键</b><span>平移画布</span>
          <b>右键画布 / 节点</b><span>快捷菜单（新建、置顶/底、还原比例、锁定位置）</span>
          <b>拖动节点</b><span>自动显示对齐吸附线（按住 Alt 暂时关闭吸附）</span>
          <b>空白处拖拽</b><span>框选多个节点</span>
          <b>节点右下角</b><span>拖拽调整大小（图片默认锁定比例，按住 Shift 自由调整）</span>
          <b>拖拽节点右侧圆点</b><span>连线到其他节点，或松开在空白处弹出新建节点菜单</span>
          <b>点击 / 右键连线</b><span>选中连线，可拖动两端改接节点、拖动中点调节弧度、切换线型或删除</span>
          <b>双击图片节点</b><span>全屏查看大图并左右切换</span>
          <b>Ctrl + Z / Ctrl + Shift + Z</b><span>撤销 / 重做</span>
          <b>Ctrl + A</b><span>全选节点</span>
          <b>Ctrl + C / Ctrl + V</b><span>复制粘贴节点 / 粘贴剪贴板图片</span>
          <b>F</b><span>缩放并居中适应全部内容</span>
          <b>Delete / Backspace</b><span>删除选中节点、连线或分组</span>
        </div>
      </n-modal>
    </div>

    <ImageDetailModal
      v-model:show="detailVisible"
      :image-id="detailId"
      :image-ids="canvasImageIds"
      :items="canvasImageItems"
      @update:image-id="(id) => detailId = id"
      @deleted="reloadAssets"
    />
    <n-modal v-model:show="showChannelEditor" preset="card" title="生图渠道" style="width:min(780px,94vw)">
      <GenerationChannels v-if="channelEditorTarget" v-model="channelEditorValue" :models="studio.models" :providers="studio.providers" :refs="refsForNode(channelEditorTarget)" :negative-prompt="channelEditorTarget.negativePrompt || ''" :disabled="submittingNodes.has(channelEditorTarget.id)" />
      <div class="canvas-modal-actions"><n-button @click="showChannelEditor = false">完成</n-button></div>
    </n-modal>
    <n-modal v-model:show="showBatchTasks" preset="card" title="节点生成任务" style="width:min(780px,94vw)">
      <p v-if="nodeById(batchTasksNodeId)?.pendingGenerationSubmissions?.length" class="muted-3">还有 {{ nodeById(batchTasksNodeId)?.pendingGenerationSubmissions?.length }} 次提交待确认，结果位置已预留。再次生成相同内容会恢复原提交，不重复创建任务。</p>
      <div v-for="pending in nodeById(batchTasksNodeId)?.pendingGenerationSubmissions || []" :key="pending.submissionKey" class="canvas-retry-row">
        <span class="muted-3">{{ pending.createdAt }} · 待确认</span>
        <n-button size="tiny" :disabled="submittingNodes.has(batchTasksNodeId) || !pending.body" @click="restorePendingSubmission(pending.submissionKey)">恢复这次提交</n-button>
      </div>
      <div v-if="!taskModalBatches.length" class="muted-3">此节点暂无生成批次。</div>
      <section v-for="batch in taskModalBatches" :key="batch.id" class="canvas-batch-card">
        <div class="canvas-batch-head"><b>{{ canvasBatchSummary(batch).message }}</b><n-button v-if="canvasBatchSummary(batch).active && !batch.id.startsWith('legacy_')" size="tiny" :disabled="batchActions.has(batch.id)" @click="cancelBatch(batch)">取消本批</n-button></div>
        <div v-for="item in batch.items" :key="item.channelId" class="canvas-batch-channel">
          <div><strong>{{ item.input.providerName || item.input.providerId }} / {{ item.input.modelName }}</strong><span class="muted-3"> · {{ taskStatusHint(item.task) }} · 第 {{ item.attempt }} 次</span></div>
          <p v-if="item.task?.warning" class="canvas-batch-warning" role="status">{{ item.task.warning }}</p>
          <p v-if="item.task?.error" class="canvas-batch-error">{{ item.task.error }}</p>
          <div class="canvas-retry-row">
            <n-button v-if="item.task && ['queued','running','paused'].includes(item.task.status)" size="tiny" :disabled="batchActions.has(item.taskId)" @click="cancelChannel(batch, item)">取消渠道</n-button>
            <template v-if="item.task && ['failed','canceled'].includes(item.task.status) && !batch.id.startsWith('legacy_')">
              <n-select size="small" :value="retryEntries[`${batch.id}:${item.channelId}`] || `${item.input.modelId}::${item.input.providerId}::${item.input.endpointId}`" :options="retryChannelOptions(item)" placeholder="重试供应商" @update:value="(value: string) => retryEntries[`${batch.id}:${item.channelId}`] = value" />
              <n-button size="tiny" :disabled="batchActions.has(item.taskId)" @click="retryChannel(batch, item)">重试此渠道</n-button>
            </template>
            <span v-if="item.history.length" class="muted-3">保留 {{ item.history.length }} 次历史尝试</span>
          </div>
        </div>
      </section>
    </n-modal>
    <ReferencePickerModal v-model:show="showReferencePicker" :max="20" @select="addReferenceNodes" />
    <PromptAssistantModal v-model:show="reverseShow" operation="reverse" :image="reverseImage" @apply="applyReverseToCanvas" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import {
  Plus, Pencil, Trash2, Images, Upload, Sparkles, StickyNote, FolderKanban,
  MousePointer2, Hand, ZoomIn, ZoomOut, Maximize2, Eye, X, Wand2, LayoutGrid, Copy,
  PanelLeftClose, PanelLeftOpen, Heart, Undo2, Redo2, Grid, Map as MapIcon,
  HelpCircle, MoreHorizontal, Lock, BookMarked, RotateCcw, Unlink,
} from 'lucide-vue-next';
import { get, post, put, patch, del, fileToDataUrl } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type {
  CanvasData, CanvasEdge, CanvasEdgeMeta, CanvasEdgeStyle, CanvasGroup, CanvasNode,
  CanvasRecord, ImageItem, PromptTemplate, RefItem, TaskItem,
} from '@/types';
import ImageDetailModal from '@/components/ImageDetailModal.vue';
import ReferencePickerModal from '@/components/ReferencePickerModal.vue';
import PromptAssistantModal from '@/components/PromptAssistantModal.vue';
import type { LlmImageInput } from '@/llm-types';
import { runLlmJob } from '@/llm-direct';
import GenerationChannels from '@/components/GenerationChannels.vue';
import PagerBar from '@/components/PagerBar.vue';
import { usePagedFeed } from '@/paged-feed';
import { channelFromEntry, channelEntryOptions, plannedChannelImages, newSubmissionKey, syncBatchTasks, validateGenerationChannel, type GenerationChannel, type GenerationBatch, type GenerationBatchItem } from '@/generation-channels';
import { canvasBatchSummary, recoverCanvasBatch, reserveCanvasBatchLayout, legacyCanvasBatch } from '@/canvas-batches';
import { COMFY_ASPECT_RATIO_OPTIONS, getComfyResolutionDefaults, restoreComfyResolution } from '@/comfy-resolution';
import { COMFY_SAMPLING_FIELDS } from '@/comfy-sampling';

defineOptions({ name: 'CanvasView' });

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();
const showReferencePicker = ref(false);
const reverseShow = ref(false), reverseImage = ref<LlmImageInput | null>(null);
let reverseCanvasId = '';
function openReverse(node: CanvasNode) { reverseCanvasId = activeCanvasId.value; reverseImage.value = { imageId: node.imageId, assetId: node.referenceAssetId, kind: node.refKind || (node.imageId ? 'image' : 'ref'), file: node.file, url: node.url, name: node.title }; reverseShow.value = true; }
async function applyReverseToCanvas(prompt: string, _original: string, image?: LlmImageInput) {
  const canvasId = reverseCanvasId;
  const targetId = nodes.value.find(node => node.type === 'prompt' && selectedIds.value.has(node.id))?.id;
  let reference: RefItem | undefined;
  if (image) {
    try {
      let source = image;
      if (image.imageId && !image.file && !image.assetId) { const item = (await get<{ item: ImageItem }>(`/api/images/${image.imageId}`)).item; source = { ...image, kind: 'image', file: item.file, url: item.url, name: item.file }; }
      reference = (await post<{ ref: RefItem }>('/api/references', source.dataUrl ? { data: source.dataUrl, name: source.name } : { ref: source })).ref;
    } catch (failure: any) { msg.error(`参考图添加失败：${failure.message}，提示词仍可使用`); }
  }
  if (canvasId !== activeCanvasId.value) { studio.sendToCreate({ prompt, ...(reference ? { refs: [reference] } : {}) }); router.push('/create'); msg.info('画布已切换，反推提示词已带入创作'); return; }
  const selected = targetId ? nodeById(targetId) : undefined;
  const target = selected?.type === 'prompt' ? selected : addPromptNode([], undefined, false);
  target.prompt = prompt;
  if (reference) {
    let referenceNode = nodes.value.find(node => node.type === 'image' && (Boolean(reference!.assetId && node.referenceAssetId === reference!.assetId) || Boolean(image?.imageId && node.imageId === image.imageId) || Boolean(reference!.file && node.file === reference!.file && (node.refKind || (node.imageId ? 'image' : 'ref')) === reference!.kind)));
    if (!referenceNode) {
      referenceNode = { id: nid('ref_'), type: 'image', x: target.x - 310, y: target.y, w: 230, h: 220, z: maxZ() + 1, file: reference.file, url: reference.url, thumb: reference.url, refKind: 'ref', referenceAssetId: reference.assetId, title: reference.name || reference.file };
      nodes.value.push(referenceNode);
    }
    target.refNodeIds = [...new Set([...(target.refNodeIds || []), referenceNode.id])];
  }
  commitHistory(); msg.success(selected?.type === 'prompt' ? '反推提示词已应用到选中的生图节点' : '已创建包含反推提示词的生图节点');
}

const GROUP_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6'];
const NOTE_COLORS = [
  { id: 'amber', dot: '#f59e0b', bg: 'linear-gradient(rgba(245, 158, 11, 0.20), rgba(245, 158, 11, 0.20)), var(--pc-bg-elevated)' },
  { id: 'indigo', dot: '#6366f1', bg: 'linear-gradient(rgba(99, 102, 241, 0.20), rgba(99, 102, 241, 0.20)), var(--pc-bg-elevated)' },
  { id: 'emerald', dot: '#10b981', bg: 'linear-gradient(rgba(16, 185, 129, 0.20), rgba(16, 185, 129, 0.20)), var(--pc-bg-elevated)' },
  { id: 'rose', dot: '#f43f5e', bg: 'linear-gradient(rgba(244, 63, 94, 0.20), rgba(244, 63, 94, 0.20)), var(--pc-bg-elevated)' },
];

// 左侧本地素材栏（后端分页加载，避免全量拉取和 DOM 膨胀；连续加载与翻页共用同一状态）
const showAssets = ref(true);
const assetSearch = ref('');
const assetFavOnly = ref(false);
const assetScrollRef = ref<HTMLElement | null>(null);
let assetSearchTimer: any = null;
const assetFeed = usePagedFeed<ImageItem>({
  key: 'canvas-assets',
  pageSize: 48,
  pageSizes: [24, 48, 96],
  maxLimit: 500,
  keyOf: (item) => item.id,
  fallbackError: '加载素材失败',
  fetch: async ({ offset, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset), facets: '0' });
    if (assetSearch.value.trim()) qs.set('q', assetSearch.value.trim());
    if (assetFavOnly.value) qs.set('favorite', '1');
    return get(`/api/images?${qs.toString()}`);
  },
});
const {
  items: assetImages, total: assetTotal, hasMore: assetHasMore, loading: assetLoading, loadingMore: assetLoadingMore,
  mode: assetPagerMode, page: assetPagerPage, lastPage: assetPagerLastPage, totalPages: assetPagerTotalPages,
  pageSize: assetPagerSize,
} = assetFeed;
const { reload: reloadAssets, loadMore: loadMoreAssets, goPage: goAssetPage } = assetFeed;
function setAssetPagerMode(mode: 'more' | 'pages') { return assetFeed.setMode(mode); }
let canvasActive = true;
let assetsDirtyWhileAway = false;
let canvasDirtyWhileAway = false;
let canvasReloading: Promise<void> | null = null;
let canvasLoadSeq = 0;

// 画布核心状态
const stageRef = ref<HTMLElement | null>(null);
const uploadRef = ref<HTMLInputElement | null>(null);
const importRef = ref<HTMLInputElement | null>(null);
const canvases = ref<CanvasRecord[]>([]);
const activeCanvasId = ref('');
let loadedCanvasId = '';
const saving = ref(false);

const viewport = ref({ x: 80, y: 80, zoom: 1 });
const nodes = ref<CanvasNode[]>([]);
const batchRecords = ref<Record<string, GenerationBatch>>({});
const submittingNodes = ref<Set<string>>(new Set());
const inspiringNodes = ref<Set<string>>(new Set());
const batchActions = ref<Set<string>>(new Set());
const retryEntries = ref<Record<string, string>>({});
const pendingBatchRequests = new Map<string, { fingerprint: string; body: Record<string, unknown> }>();
const loadingBatches = new Map<string, Promise<void>>();
const showChannelEditor = ref(false);
const channelEditorNodeId = ref('');
const showBatchTasks = ref(false);
const batchTasksNodeId = ref('');
const channelEditorTarget = computed(() => nodeById(channelEditorNodeId.value));
const channelEditorValue = computed<GenerationChannel[]>({
  get: () => channelEditorTarget.value ? channelsForNode(channelEditorTarget.value) : [],
  set: channels => {
    const node = channelEditorTarget.value; if (!node) return;
    node.channels = channels;
    const primary = channels[0];
    if (primary) { node.modelId = `${primary.modelId}::${primary.providerId}::${primary.endpointId || ''}`; node.params = { ...primary.params }; node.size = primary.params.size || ''; node.batchCount = primary.params.n ?? 1; }
    commitHistory();
  },
});
const taskModalBatches = computed(() => {
  const node = nodeById(batchTasksNodeId.value); return node ? batchesForNode(node).slice().reverse() : [];
});
const groups = ref<CanvasGroup[]>([]);
const edges = ref<CanvasEdge[]>([]);
const edgeMeta = ref<Record<string, CanvasEdgeMeta>>({});
const selectedIds = ref<Set<string>>(new Set());
const selectedGroupId = ref<string | null>(null);
const selectedEdgeId = ref<string | null>(null);
const hoveredEdgeId = ref<string | null>(null);
const toolMode = ref<'select' | 'pan'>('select');
const bgMode = ref<'dots' | 'grid' | 'blank'>('dots');
const showMinimap = ref(true);
const showHelp = ref(false);
const showRenameModal = ref(false);
const renameDraft = ref('');
const showTemplates = ref(false);
const templates = ref<PromptTemplate[]>([]);
const tplSearch = ref('');
const tplCategory = ref('');
const tplAppendMode = ref(false);
const tplTargetNodeId = ref<string | null>(null);
const showVarModal = ref(false);
const activeTpl = ref<PromptTemplate | null>(null);
const tplVars = ref<string[]>([]);
const varValues = ref<Record<string, string>>({});

const tplTargetNode = computed(() => (tplTargetNodeId.value ? nodeById(tplTargetNodeId.value) : undefined));

const tplCategories = computed(() => {
  const counts = new Map<string, number>();
  for (const t of templates.value) {
    const c = t.category || '默认';
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count }));
});

const filteredTemplates = computed(() => {
  const kw = tplSearch.value.trim().toLowerCase();
  return templates.value
    .filter((t) => {
      if (tplCategory.value && (t.category || '默认') !== tplCategory.value) return false;
      if (kw && !t.title.toLowerCase().includes(kw) && !t.content.toLowerCase().includes(kw) && !(t.category || '').toLowerCase().includes(kw)) return false;
      return true;
    })
    .sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)));
});

function extractVars(text: string): string[] {
  const set = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) set.add(m[1].trim());
  return [...set];
}

const renderedTemplate = computed(() => {
  if (!activeTpl.value) return '';
  return activeTpl.value.content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, k) => varValues.value[k.trim()] || `{{${k.trim()}}}`);
});

async function openTemplatePicker(node: CanvasNode) {
  tplTargetNodeId.value = node.id;
  tplSearch.value = '';
  tplCategory.value = '';
  tplAppendMode.value = false;
  try {
    const r = await get('/api/prompts');
    templates.value = r.items || [];
  } catch (err: any) {
    msg.error(err.message || '加载提示词模板失败');
    return;
  }
  showTemplates.value = true;
}

function writePromptToNode(text: string, tpl?: PromptTemplate) {
  const target = tplTargetNode.value;
  if (!target) return;
  const cur = (target.prompt || '').trim();
  target.prompt = tplAppendMode.value && cur ? `${cur}\n${text}` : text;
  if (tpl?.negative) target.negativePrompt = tpl.negative;
  commitHistory();
  if (tpl?.id) patch(`/api/prompts/${tpl.id}`, { bumpUse: true }).catch(() => {});
  msg.success(tpl ? `已填入模板「${tpl.title}」` : '已填入提示词');
}

function pickTemplate(tpl: PromptTemplate) {
  showTemplates.value = false;
  const vars = extractVars(tpl.content);
  if (vars.length) {
    activeTpl.value = tpl;
    tplVars.value = vars;
    varValues.value = Object.fromEntries(vars.map((v) => [v, '']));
    showVarModal.value = true;
  } else {
    writePromptToNode(tpl.content, tpl);
  }
}

function applyTemplate() {
  if (!activeTpl.value) return;
  writePromptToNode(renderedTemplate.value, activeTpl.value);
  showVarModal.value = false;
}
const spaceHeld = ref(false);
const isPanning = ref(false);
const resizingNodeId = ref<string | null>(null);
const snapGuides = ref<{ orientation: 'v' | 'h'; pos: number; start: number; end: number }[]>([]);
const ctxMenu = ref<{ show: boolean; x: number; y: number; worldPos: { x: number; y: number }; nodeId: string | null; edgeId: string | null }>({
  show: false,
  x: 0,
  y: 0,
  worldPos: { x: 0, y: 0 },
  nodeId: null,
  edgeId: null,
});
const detailVisible = ref(false);
const detailId = ref<number | null>(null);
const clipboardNodes = ref<CanvasNode[]>([]);

// 撤销 / 重做历史栈
const history = ref<string[]>([]);
const historyIdx = ref(-1);
const canUndo = computed(() => historyIdx.value > 0);
const canRedo = computed(() => historyIdx.value >= 0 && historyIdx.value < history.value.length - 1);

function snapshot(): string {
  return JSON.stringify({ nodes: nodes.value, groups: groups.value, edges: edges.value, edgeMeta: edgeMeta.value });
}

function resetHistory() {
  history.value = [snapshot()];
  historyIdx.value = 0;
}

async function inspireNode(node: CanvasNode) {
  if (inspiringNodes.value.has(node.id)) return;
  const source = (node.prompt || '').trim();
  inspiringNodes.value.add(node.id);
  try {
    if (source) {
      const job = await runLlmJob('optimize', { text: source, language: 'zh', style: '保留原意，补充合理的构图与光影', requirements: '' });
      node.prompt = job.result;
      msg.success('提示词已优化');
    } else {
      const result = await get<{ item: PromptTemplate | null }>('/api/prompts/random');
      if (!result.item) { msg.warning('提示词库为空，请先在提示词中心添加模板'); return; }
      node.prompt = result.item.content;
      msg.success('已填入灵感');
    }
    commitHistory();
  } catch (error: any) { msg.error(error.message || '处理失败'); }
  finally { inspiringNodes.value.delete(node.id); }
}

function commitHistory() {
  const snap = snapshot();
  if (history.value[historyIdx.value] === snap) {
    scheduleSave();
    return;
  }
  history.value = history.value.slice(0, historyIdx.value + 1);
  history.value.push(snap);
  if (history.value.length > 50) history.value.shift();
  historyIdx.value = history.value.length - 1;
  scheduleSave();
}

function restoreSnapshot(snap: string) {
  try {
    const parsed = JSON.parse(snap);
    nodes.value = parsed.nodes || [];
    groups.value = parsed.groups || [];
    edges.value = parsed.edges || [];
    edgeMeta.value = parsed.edgeMeta && typeof parsed.edgeMeta === 'object' ? parsed.edgeMeta : {};
    selectedIds.value = new Set();
    selectedEdgeId.value = null;
    closeWireDropMenu();
    scheduleSave();
  } catch { /* ignore */ }
}

function undo() {
  if (!canUndo.value) return;
  historyIdx.value -= 1;
  restoreSnapshot(history.value[historyIdx.value]);
}

function redo() {
  if (!canRedo.value) return;
  historyIdx.value += 1;
  restoreSnapshot(history.value[historyIdx.value]);
}

// 顶栏更多操作
const canvasMoreOptions = computed(() => [
  { label: '导入最近 6 张作品到画布', key: 'seed' },
  { label: '导出当前画布 (.json)', key: 'export' },
  { label: '导入画布 (.json)', key: 'import' },
  { type: 'divider', key: 'd1' },
  { label: '清空当前画布', key: 'clear' },
  ...(canvases.value.length > 1 ? [{ label: '删除当前画布', key: 'delete' }] : []),
]);

function onCanvasMore(key: string) {
  if (key === 'seed') seedStarterBoard(true);
  else if (key === 'export') exportJson();
  else if (key === 'import') importRef.value?.click();
  else if (key === 'clear') {
    dialog.warning({
      title: '清空当前画布？',
      content: '将清空画布上的节点与分组（不会删除本地 out/ 原图）。',
      positiveText: '清空',
      negativeText: '取消',
      onPositiveClick: () => {
        nodes.value = [];
        groups.value = [];
        edges.value = [];
        edgeMeta.value = {};
        selectedIds.value = new Set();
        selectedEdgeId.value = null;
        closeWireDropMenu();
        commitHistory();
      },
    });
  } else if (key === 'delete') deleteCurrentCanvas();
}

function exportJson() {
  const cur = canvases.value.find((c) => c.id === activeCanvasId.value);
  const blob = new Blob([JSON.stringify({ name: cur?.name || 'canvas', viewport: viewport.value, nodes: nodes.value, groups: groups.value, edges: edges.value, edgeMeta: edgeMeta.value }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${cur?.name || 'lumina-canvas'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function onImportJson(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (Array.isArray(parsed.nodes)) nodes.value = parsed.nodes;
    if (Array.isArray(parsed.groups)) groups.value = parsed.groups;
    if (Array.isArray(parsed.edges)) edges.value = parsed.edges;
    edgeMeta.value = parsed.edgeMeta && typeof parsed.edgeMeta === 'object' ? parsed.edgeMeta : {};
    if (parsed.viewport) viewport.value = parsed.viewport;
    selectedEdgeId.value = null;
    closeWireDropMenu();
    commitHistory();
    msg.success('画布导入成功');
  } catch {
    msg.error('JSON 文件格式不正确');
  } finally {
    if (importRef.value) importRef.value.value = '';
  }
}

const canvasOptions = computed(() => canvases.value.map((c) => ({ label: c.name, value: c.id })));
const nodeMap = computed(() => new Map(nodes.value.map((n) => [n.id, n])));
const sortedNodes = computed(() => [...nodes.value].sort((a, b) => a.z - b.z));
// 节点较多时按可视区域外扩缓冲区做视口裁剪，避免屏外大量图片节点持续占用布局与合成
const visibleSortedNodes = computed(() => {
  const list = sortedNodes.value;
  if (list.length <= 40) return list;
  const vr = viewportWorldRect.value;
  const padX = Math.max(400, vr.w * 0.45);
  const padY = Math.max(400, vr.h * 0.45);
  const minX = vr.x - padX;
  const maxX = vr.x + vr.w + padX;
  const minY = vr.y - padY;
  const maxY = vr.y + vr.h + padY;
  return list.filter((n) => {
    if (selectedIds.value.has(n.id) || resizingNodeId.value === n.id) return true;
    const nh = nodeHeight(n);
    return n.x + n.w >= minX && n.x <= maxX && n.y + nh >= minY && n.y <= maxY;
  });
});
const selectedImageNodes = computed(() => nodes.value.filter((n) => selectedIds.value.has(n.id) && n.type === 'image'));
const canvasImageIds = computed(() => nodes.value.filter((n) => n.type === 'image' && n.imageId).map((n) => n.imageId!));
const canvasImageItems = computed<ImageItem[]>(() => {
  const byId = new Map(assetImages.value.map((i) => [i.id, i]));
  const res: ImageItem[] = [];
  for (const n of nodes.value) {
    if (n.type !== 'image' || !n.imageId) continue;
    const found = byId.get(n.imageId);
    if (found) {
      res.push(found);
    } else if (n.url) {
      res.push({
        id: n.imageId,
        file: n.file || '',
        url: n.url,
        thumb: (n.thumb || n.url).split('?')[0],
        projectId: null,
        taskId: null,
        prompt: n.prompt || '',
        negativePrompt: '',
        revisedPrompt: '',
        model: n.model || '',
        modelId: null,
        provider: '',
        mode: 'generate',
        size: '',
        width: n.naturalWidth || 0,
        height: n.naturalHeight || 0,
        ratio: '',
        bytes: 0,
        favorite: false,
        tags: [],
        elapsed: 0,
        note: '',
        createdAt: '',
        deletedAt: null,
      });
    }
  }
  return res;
});

function nodeHeight(node: CanvasNode) {
  if (node.h && node.h > 0) return node.h;
  return node.type === 'prompt' ? 250 : 200;
}

function thumbAtWidth(rawThumb: string, w: number): string {
  const base = rawThumb.split('?')[0];
  return `${base}?w=${w}`;
}

function imageNodeSrc(node: CanvasNode) {
  // 按屏幕实际渲染像素分档加载缩略图，避免一放大就同时解码多张数 MB 2K/4K PNG 原图
  const screenW = node.w * viewport.value.zoom;
  if (node.thumb && node.thumb.startsWith('/files/thumb/')) {
    if (screenW <= 260) return thumbAtWidth(node.thumb, 256);
    if (screenW <= 540) return thumbAtWidth(node.thumb, 512);
    if (screenW <= 1050) return thumbAtWidth(node.thumb, 1024);
    return node.url || thumbAtWidth(node.thumb, 1024);
  }
  if (node.url && screenW > 900) return node.url;
  return node.thumb || node.url || '';
}

function bringToFront(node: CanvasNode) {
  node.z = maxZ() + 1;
}

function minZ() {
  return nodes.value.reduce((m, n) => Math.min(m, n.z || 1), 1);
}

function sendToBack(node: CanvasNode) {
  node.z = Math.max(1, minZ() - 1);
  // 若 z 已到 1，则把其余节点整体 +1 确保该节点在最底层
  if (nodes.value.some((n) => n.id !== node.id && n.z <= node.z)) {
    for (const n of nodes.value) {
      if (n.id !== node.id) n.z = (n.z || 1) + 1;
    }
    node.z = 1;
  }
  commitHistory();
}

function isNodeGenerating(node: CanvasNode) {
  if (batchesForNode(node).some(batch => canvasBatchSummary(batch).active > 0)) return true;
  const t = taskForNode(node);
  return t?.status === 'running' || t?.status === 'queued';
}

function toggleNodeLock(node: CanvasNode) {
  node.locked = !node.locked;
  commitHistory();
  msg.info(node.locked ? '已锁定节点位置' : '已解锁节点');
}

function onImageNodeLoad(node: CanvasNode, e: Event) {
  const img = e.target as HTMLImageElement | null;
  if (img && img.naturalWidth && img.naturalHeight) {
    if (!node.naturalWidth) node.naturalWidth = img.naturalWidth;
    if (!node.naturalHeight) node.naturalHeight = img.naturalHeight;
  }
}

function restoreImageNodeRatio(node: CanvasNode) {
  if (node.type !== 'image') return;
  let nw = node.naturalWidth || 0;
  let nh = node.naturalHeight || 0;
  if ((!nw || !nh) && node.imageId) {
    const found = assetImages.value.find((i) => i.id === node.imageId);
    if (found?.width && found?.height) {
      nw = found.width;
      nh = found.height;
    }
  }
  if (!nw || !nh) return msg.warning('暂未获取到图片原始尺寸');
  node.h = Math.max(90, Math.round(node.w * (nh / nw)));
  commitHistory();
  msg.success('已按原始比例还原尺寸');
}

const ctxMenuOptions = computed(() => {
  const eidTarget = ctxMenu.value.edgeId;
  if (eidTarget) {
    const edge = computedEdges.value.find((x) => x.id === eidTarget);
    if (!edge) return [];
    const opts: any[] = [
      { label: `${edge.style === 'bezier' ? '✓ ' : ''}线型：贝塞尔曲线`, key: 'edge-style-bezier' },
      { label: `${edge.style === 'step' ? '✓ ' : ''}线型：直角折线`, key: 'edge-style-step' },
      { label: `${edge.style === 'straight' ? '✓ ' : ''}线型：直线`, key: 'edge-style-straight' },
    ];
    if (edge.hasBend) opts.push({ label: '重置连线弧度', key: 'edge-reset-bend' });
    opts.push(
      { type: 'divider', key: 'd-edge-nav' },
      { label: `选中上游：${nodeShortLabel(edge.from)}`, key: 'edge-select-from' },
      { label: `选中下游：${nodeShortLabel(edge.to)}`, key: 'edge-select-to' },
      { type: 'divider', key: 'd-edge-del' },
      { label: '删除连线', key: 'edge-delete' },
    );
    return opts;
  }
  const nidTarget = ctxMenu.value.nodeId;
  if (!nidTarget) {
    return [
      { label: '在此处新建生图节点', key: 'add-prompt' },
      { label: '在此处新建文本备注', key: 'add-note' },
      { label: '在此处新建分组', key: 'add-group' },
      ...(clipboardNodes.value.length ? [{ label: `粘贴节点 (${clipboardNodes.value.length})`, key: 'paste-here' }] : []),
      { type: 'divider', key: 'd-stage' },
      { label: '适应全部内容 (F)', key: 'fit-view' },
      { label: '重置缩放到 100%', key: 'reset-zoom' },
    ];
  }
  const node = nodeById(nidTarget);
  if (!node) return [];
  const opts: any[] = [];
  if (node.type === 'image') {
    if (node.imageId) opts.push({ label: '查看大图', key: 'view-detail' });
    opts.push({ label: '以此图创建生图节点', key: 'prompt-from-node' });
    opts.push({ label: '反推提示词', key: 'reverse-prompt' });
    opts.push({ label: '还原原始比例', key: 'restore-ratio' });
    opts.push({ type: 'divider', key: 'd-img' });
  } else if (node.type === 'prompt') {
    opts.push({ label: '选择提示词模板', key: 'pick-template' });
    opts.push({ type: 'divider', key: 'd-pmt' });
  }
  opts.push(
    { label: '复制节点', key: 'duplicate-node' },
    { label: '置于顶层', key: 'bring-front' },
    { label: '置于底层', key: 'send-back' },
    { label: node.locked ? '解除位置锁定' : '锁定位置（防误拖）', key: 'toggle-lock' },
    { type: 'divider', key: 'd-del' },
    { label: '删除节点', key: 'delete-node' },
  );
  return opts;
});

function onStageContextMenu(e: MouseEvent) {
  closeWireDropMenu();
  ctxMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    worldPos: screenToWorld(e.clientX, e.clientY),
    nodeId: null,
    edgeId: null,
  };
}

function onNodeContextMenu(node: CanvasNode, e: MouseEvent) {
  closeWireDropMenu();
  selectedEdgeId.value = null;
  if (!selectedIds.value.has(node.id)) {
    selectedIds.value = new Set([node.id]);
  }
  ctxMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    worldPos: screenToWorld(e.clientX, e.clientY),
    nodeId: node.id,
    edgeId: null,
  };
}

function onEdgeContextMenu(edge: ComputedEdgeItem, e: MouseEvent) {
  closeWireDropMenu();
  selectedIds.value = new Set();
  selectedGroupId.value = null;
  selectedEdgeId.value = edge.id;
  ctxMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    worldPos: screenToWorld(e.clientX, e.clientY),
    nodeId: null,
    edgeId: edge.id,
  };
}

function onCtxMenuSelect(key: string) {
  const { worldPos, nodeId, edgeId } = ctxMenu.value;
  ctxMenu.value.show = false;
  if (edgeId) {
    const edge = computedEdges.value.find((x) => x.id === edgeId);
    if (!edge) return;
    if (key === 'edge-style-bezier') setEdgeStyle(edge.id, 'bezier');
    else if (key === 'edge-style-step') setEdgeStyle(edge.id, 'step');
    else if (key === 'edge-style-straight') setEdgeStyle(edge.id, 'straight');
    else if (key === 'edge-reset-bend') resetEdgeBend(edge.id);
    else if (key === 'edge-select-from') { selectedEdgeId.value = null; selectedIds.value = new Set([edge.from]); }
    else if (key === 'edge-select-to') { selectedEdgeId.value = null; selectedIds.value = new Set([edge.to]); }
    else if (key === 'edge-delete') removeEdge(edge);
    return;
  }
  const node = nodeId ? nodeById(nodeId) : undefined;
  if (key === 'add-prompt') addPromptNode([], { x: worldPos.x - 175, y: worldPos.y - 130 });
  else if (key === 'add-note') addNoteNode(worldPos);
  else if (key === 'add-group') {
    groups.value.push({
      id: nid('grp_'),
      title: `分组 ${groups.value.length + 1}`,
      x: Math.round(worldPos.x - 220),
      y: Math.round(worldPos.y - 160),
      w: 460,
      h: 320,
      color: GROUP_COLORS[groups.value.length % GROUP_COLORS.length],
    });
    commitHistory();
  } else if (key === 'paste-here' && clipboardNodes.value.length) {
    const base = clipboardNodes.value[0];
    const next = new Set<string>();
    for (const n of clipboardNodes.value) {
      const copy: CanvasNode = {
        ...JSON.parse(JSON.stringify(n)),
        id: nid('n_'),
        x: Math.round(worldPos.x + (n.x - base.x)),
        y: Math.round(worldPos.y + (n.y - base.y)),
        z: maxZ() + 1,
        locked: false,
      };
      nodes.value.push(copy);
      next.add(copy.id);
    }
    selectedIds.value = next;
    commitHistory();
  } else if (key === 'fit-view') fitView();
  else if (key === 'reset-zoom') resetZoom();
  else if (node) {
    if (key === 'view-detail' && node.imageId) openNodeDetail(node.imageId);
    else if (key === 'pick-template') openTemplatePicker(node);
    else if (key === 'prompt-from-node') addPromptNode([node]);
    else if (key === 'reverse-prompt') openReverse(node);
    else if (key === 'restore-ratio') restoreImageNodeRatio(node);
    else if (key === 'duplicate-node') duplicateSelected();
    else if (key === 'bring-front') { bringToFront(node); commitHistory(); }
    else if (key === 'send-back') sendToBack(node);
    else if (key === 'toggle-lock') toggleNodeLock(node);
    else if (key === 'delete-node') deleteNodes(selectedIds.value.has(node.id) ? [...selectedIds.value] : [node.id]);
  }
}

const bgModeLabel = computed(() => (bgMode.value === 'dots' ? '点阵' : bgMode.value === 'grid' ? '网格' : '空白'));
function cycleBgMode() {
  bgMode.value = bgMode.value === 'dots' ? 'grid' : bgMode.value === 'grid' ? 'blank' : 'dots';
}

const stageBgStyle = computed(() => {
  const step = Math.max(12, 24 * viewport.value.zoom);
  if (bgMode.value === 'blank') return {};
  if (bgMode.value === 'grid') {
    return {
      backgroundImage: 'linear-gradient(to right, rgba(148,163,184,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.14) 1px, transparent 1px)',
      backgroundSize: `${step}px ${step}px`,
      backgroundPosition: `${viewport.value.x}px ${viewport.value.y}px`,
    };
  }
  return {
    backgroundImage: 'radial-gradient(rgba(148, 163, 184, 0.28) 1.2px, transparent 1.2px)',
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${viewport.value.x}px ${viewport.value.y}px`,
  };
});

/** 按供应商分组的模型选项 */
const providerGroupedModelOptions = computed(() => {
  return channelEntryOptions(studio.models, studio.providers);
});

function defaultModelEntry() {
  return providerGroupedModelOptions.value.flatMap(group => group.children).find(entry => !entry.disabled)?.value || providerGroupedModelOptions.value[0]?.children?.[0]?.value || '';
}

function modelFromEntry(entry?: string) {
  const [mid] = (entry || '').split('::');
  return studio.modelMap.get(mid) || (entry ? studio.modelMap.get(entry) : undefined);
}

function isComfyEntry(entry?: string) {
  const [, providerId] = (entry || '').split('::');
  return Boolean(providerId && studio.providerMap.get(providerId)?.options.type === 'comfyui');
}

function comfyDefaultsFor(entry?: string) {
  const model = modelFromEntry(entry);
  const [, providerId, endpointId] = (entry || '').split('::');
  const upstreamModel = model?.endpoints.find((endpoint) => endpoint.enabled && endpoint.providerId === providerId && (!endpointId || endpoint.id === endpointId))?.upstreamModel;
  return getComfyResolutionDefaults(model?.caps, upstreamModel || model?.id);
}

function comfyResolutionFor(node: CanvasNode) {
  return restoreComfyResolution({ ...node.params, size: node.params?.size || node.size }, comfyDefaultsFor(node.modelId));
}

function nodeMegapixels(node: CanvasNode): number | null {
  return node.params && Object.prototype.hasOwnProperty.call(node.params, 'megapixels')
    ? node.params.megapixels ?? null : comfyResolutionFor(node).megapixels;
}

function setNodeAspectRatio(node: CanvasNode, aspectRatio: string) {
  node.params = { ...node.params, ...comfyResolutionFor(node), aspectRatio };
  delete node.params.size;
  node.size = '';
  commitHistory();
}

function setNodeMegapixels(node: CanvasNode, megapixels: number | null) {
  node.params = { ...node.params, ...comfyResolutionFor(node), megapixels: megapixels ?? undefined };
  delete node.params.size;
  node.size = '';
  commitHistory();
}

const sizeOptionsByModel = computed(() => {
  const cache = new Map<string, any[]>();
  for (const m of studio.models) {
    const sizes = m.caps.sizes || [];
    const hasGroups = sizes.some((s) => s.group);
    if (!hasGroups) {
      cache.set(m.id, sizes.map((s) => ({
        label: s.value === 'workflow' ? s.label : s.label && s.label !== s.value ? `${s.label} (${s.value})` : s.value,
        value: s.value,
      })));
      continue;
    }
    const map = new Map<string, { label: string; value: string }[]>();
    for (const s of sizes) {
      const g = s.group || '其他';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push({
        label: s.value === 'workflow' ? s.label : s.label && s.label !== s.value ? `${s.label} (${s.value})` : s.value,
        value: s.value,
      });
    }
    cache.set(m.id, [...map.entries()].map(([g, children]) => ({
      type: 'group',
      label: g,
      key: g,
      children,
    })));
  }
  return cache;
});

function sizesForEntry(entry?: string) {
  const m = modelFromEntry(entry);
  return m ? (sizeOptionsByModel.value.get(m.id) || []) : [];
}

function sizeTooltipFor(entry?: string, val?: string) {
  if (!val) return '';
  const m = modelFromEntry(entry);
  const hit = (m?.caps.sizes || []).find((s) => s.value === val);
  if (!hit) return val;
  return hit.value === 'workflow' ? hit.label : hit.label && hit.label !== hit.value ? `${hit.label} (${hit.value})` : hit.value;
}

function onPromptNodeModelChange(node: CanvasNode) {
  const m = modelFromEntry(node.modelId);
  if (node.params) delete node.params.loras;
  if (isComfyEntry(node.modelId)) {
    node.params = { ...node.params, ...comfyDefaultsFor(node.modelId) };
    for (const field of COMFY_SAMPLING_FIELDS) delete node.params[field];
    delete node.params.size;
    node.size = '';
  } else {
    if (node.params) {
      delete node.params.aspectRatio;
      delete node.params.megapixels;
      for (const field of COMFY_SAMPLING_FIELDS) delete node.params[field];
      delete node.params.unet;
      delete node.params.clip;
    }
    const sizes = m?.caps.sizes || [];
    if (sizes.length && !sizes.some((s) => s.value === node.size)) node.size = sizes[0].value;
  }
  commitHistory();
}

function nodeBatchCount(node: CanvasNode) {
  return Number(node.batchCount ?? node.params?.n) || 1;
}

function setNodeBatchCount(node: CanvasNode, n: number) {
  node.batchCount = n;
  commitHistory();
}

function nodeById(id: string) { return nodeMap.value.get(id); }
function maxZ() { return nodes.value.reduce((m, n) => Math.max(m, n.z || 1), 1); }
function nid(prefix = 'n_') { return prefix + Math.random().toString(36).slice(2, 10); }

function nodeShortLabel(id: string) {
  const n = nodeById(id);
  if (!n) return '节点';
  if (n.type === 'prompt') return n.prompt?.trim() ? `生图·${n.prompt.trim().slice(0, 10)}` : '生图节点';
  if (n.type === 'note') return n.text?.trim() ? `备注·${n.text.trim().slice(0, 10)}` : '文本备注';
  return (n.title || n.file || '参考图').slice(0, 12);
}

function focusCanvasRoot() {
  (stageRef.value?.parentElement as HTMLElement | null)?.focus?.();
}

function focusNodeTextarea(nodeId: string) {
  nextTick(() => {
    const el = stageRef.value?.querySelector(`[data-node-id="${nodeId}"] textarea`) as HTMLTextAreaElement | null;
    el?.focus();
  });
}

/* 连线、弧度几何、选中与上下游高亮 */
interface ComputedEdgeItem {
  id: string;
  from: string;
  to: string;
  isRef: boolean;
  style: CanvasEdgeStyle;
  bend: { x: number; y: number };
  hasBend: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  d: string;
  highlighted: boolean;
  flowing: boolean;
}

interface ReconnectEdgeBackup {
  id: string;
  from: string;
  to: string;
  isRef: boolean;
  meta?: CanvasEdgeMeta;
}

interface WiringState {
  mode: 'new' | 'reconnect-to' | 'reconnect-from';
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  startClientX: number;
  startClientY: number;
  hoverNodeId: string | null;
  originalEdge?: ReconnectEdgeBackup;
}

interface WireDropOption {
  key: string;
  label: string;
  desc: string;
  badge?: string;
  tone: 'primary' | 'accent' | 'amber' | 'emerald' | 'danger';
  icon: 'sparkles' | 'template' | 'iterate' | 'note' | 'upload' | 'unlink';
}

function roundedPolylinePath(pts: { x: number; y: number }[], radius = 12): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;
    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function buildEdgeGeometry(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  style: CanvasEdgeStyle = 'bezier',
  bend?: { x: number; y: number },
) {
  const bx = bend?.x || 0;
  const by = bend?.y || 0;
  const hasBend = Math.abs(bx) > 0.5 || Math.abs(by) > 0.5;
  const mid0X = (x1 + x2) / 2;
  const mid0Y = (y1 + y2) / 2;

  if (style === 'straight') {
    const midX = mid0X + bx;
    const midY = mid0Y + by;
    const d = hasBend
      ? roundedPolylinePath([{ x: x1, y: y1 }, { x: midX, y: midY }, { x: x2, y: y2 }], 14)
      : `M ${x1} ${y1} L ${x2} ${y2}`;
    return { d, midX, midY, hasBend };
  }

  if (style === 'step') {
    if (x2 >= x1 + 36 && Math.abs(by) <= 16) {
      const mx = mid0X + bx;
      const pts = [
        { x: x1, y: y1 },
        { x: mx, y: y1 },
        { x: mx, y: y2 },
        { x: x2, y: y2 },
      ];
      return { d: roundedPolylinePath(pts, 12), midX: mx, midY: mid0Y, hasBend };
    }
    const stub = 28;
    const my = mid0Y + by;
    const pts = [
      { x: x1, y: y1 },
      { x: x1 + stub, y: y1 },
      { x: x1 + stub, y: my },
      { x: x2 - stub, y: my },
      { x: x2 - stub, y: y2 },
      { x: x2, y: y2 },
    ];
    return { d: roundedPolylinePath(pts, 12), midX: mid0X, midY: my, hasBend };
  }

  // 默认贝塞尔曲线：使用 4/3 偏移使 t=0.5 精确穿过可拖动的中点手柄
  const dx = Math.max(60, Math.abs(x2 - x1) * 0.45);
  const k = 4 / 3;
  const c1x = x1 + dx + bx * k;
  const c1y = y1 + by * k;
  const c2x = x2 - dx + bx * k;
  const c2y = y2 + by * k;
  return {
    d: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    midX: mid0X + bx,
    midY: mid0Y + by,
    hasBend,
  };
}

const rawAllEdges = computed(() => {
  const list: { id: string; from: string; to: string; isRef: boolean }[] = edges.value.map((e) => ({ ...e, isRef: false }));
  for (const n of nodes.value) {
    if (n.type === 'prompt' && n.refNodeIds?.length) {
      for (const rid of n.refNodeIds) {
        list.push({ id: `ref_${rid}_${n.id}`, from: rid, to: n.id, isRef: true });
      }
    }
  }
  return list;
});

const relatedNodeIds = computed(() => {
  const rel = new Set<string>();
  if (!selectedIds.value.size) return rel;
  for (const e of rawAllEdges.value) {
    if (selectedIds.value.has(e.from)) rel.add(e.to);
    if (selectedIds.value.has(e.to)) rel.add(e.from);
  }
  return rel;
});

const computedEdges = computed<ComputedEdgeItem[]>(() => {
  const out: ComputedEdgeItem[] = [];
  for (const e of rawAllEdges.value) {
    const a = nodeById(e.from);
    const b = nodeById(e.to);
    if (!a || !b) continue;
    const ah = nodeHeight(a);
    const bh = nodeHeight(b);
    const x1 = a.x + a.w;
    const y1 = a.y + ah / 2;
    const x2 = b.x;
    const y2 = b.y + bh / 2;
    const meta = edgeMeta.value[e.id];
    const style: CanvasEdgeStyle = meta?.style || 'bezier';
    const bend = meta?.bend ? { x: meta.bend.x, y: meta.bend.y } : { x: 0, y: 0 };
    const geom = buildEdgeGeometry(x1, y1, x2, y2, style, bend);
    const highlighted = selectedIds.value.has(e.from) || selectedIds.value.has(e.to);
    const flowing = (b.type === 'prompt' && isNodeGenerating(b)) || (a.type === 'prompt' && isNodeGenerating(a));
    out.push({
      ...e,
      style,
      bend,
      hasBend: geom.hasBend,
      x1,
      y1,
      x2,
      y2,
      midX: geom.midX,
      midY: geom.midY,
      d: geom.d,
      highlighted,
      flowing,
    });
  }
  return out;
});

const wiring = ref<WiringState | null>(null);
const wireDropMenu = ref<{
  show: boolean;
  worldPos: { x: number; y: number };
  fromId: string;
  activeIdx: number;
  reconnectEdge: ReconnectEdgeBackup | null;
}>({
  show: false,
  worldPos: { x: 0, y: 0 },
  fromId: '',
  activeIdx: 0,
  reconnectEdge: null,
});
const pendingWireUpload = ref<{
  fromId: string;
  worldPos: { x: number; y: number };
  reconnectEdge: ReconnectEdgeBackup | null;
} | null>(null);

function isEdgeHiddenByWiring(edgeId: string) {
  if (wiring.value?.originalEdge?.id === edgeId) return true;
  if (wireDropMenu.value.show && wireDropMenu.value.reconnectEdge?.id === edgeId) return true;
  return false;
}

const visibleEdges = computed(() => computedEdges.value.filter((e) => !isEdgeHiddenByWiring(e.id)));

const selectedEdge = computed<ComputedEdgeItem | null>(() => {
  if (!selectedEdgeId.value) return null;
  return computedEdges.value.find((e) => e.id === selectedEdgeId.value) || null;
});

const edgeHandleScale = computed(() => 1 / Math.max(0.45, Math.min(1.6, viewport.value.zoom)));

const selectedEdgeFloatingStyle = computed(() => {
  const e = selectedEdge.value;
  if (!e || isEdgeHiddenByWiring(e.id)) return null;
  const sx = e.midX * viewport.value.zoom + viewport.value.x;
  const sy = e.midY * viewport.value.zoom + viewport.value.y - 34;
  const sw = stageRef.value?.clientWidth || 1000;
  const sh = stageRef.value?.clientHeight || 700;
  const left = Math.max(96, Math.min(sw - 96, sx));
  const top = Math.max(66, Math.min(sh - 80, sy));
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
});

function pruneEdgeMeta() {
  const valid = new Set(rawAllEdges.value.map((e) => e.id));
  const next: Record<string, CanvasEdgeMeta> = {};
  for (const [k, v] of Object.entries(edgeMeta.value)) {
    if (valid.has(k)) next[k] = v;
  }
  edgeMeta.value = next;
}

function setEdgeMeta(edgeId: string, patchMeta: Partial<CanvasEdgeMeta>, commit = true) {
  const cur = edgeMeta.value[edgeId] || {};
  const next: CanvasEdgeMeta = { ...cur, ...patchMeta };
  if (next.bend && Math.abs(next.bend.x) < 0.5 && Math.abs(next.bend.y) < 0.5) {
    delete next.bend;
  }
  if (next.style === 'bezier') {
    delete next.style;
  }
  if (!next.bend && !next.style) {
    const copy = { ...edgeMeta.value };
    delete copy[edgeId];
    edgeMeta.value = copy;
  } else {
    edgeMeta.value = { ...edgeMeta.value, [edgeId]: next };
  }
  if (commit) commitHistory();
}

function setEdgeStyle(edgeId: string, style: CanvasEdgeStyle) {
  setEdgeMeta(edgeId, { style }, true);
}

function resetEdgeBend(edgeId: string) {
  setEdgeMeta(edgeId, { bend: { x: 0, y: 0 } }, true);
  msg.info('已重置连线弧度');
}

function removeEdgeRaw(e: { id: string; from: string; to: string; isRef: boolean }) {
  if (e.isRef) {
    const target = nodeById(e.to);
    if (target?.refNodeIds) target.refNodeIds = target.refNodeIds.filter((id) => id !== e.from);
  } else {
    edges.value = edges.value.filter((x) => x.id !== e.id);
  }
  if (edgeMeta.value[e.id]) {
    const copy = { ...edgeMeta.value };
    delete copy[e.id];
    edgeMeta.value = copy;
  }
  if (selectedEdgeId.value === e.id) selectedEdgeId.value = null;
  if (hoveredEdgeId.value === e.id) hoveredEdgeId.value = null;
}

function removeEdge(e: { id: string; from: string; to: string; isRef: boolean }) {
  removeEdgeRaw(e);
  commitHistory();
  msg.info('已删除连线');
}

function onEdgePointerDown(e: ComputedEdgeItem, ev: PointerEvent) {
  ctxMenu.value.show = false;
  closeWireDropMenu();
  if (ev.button === 1 || toolMode.value === 'pan' || spaceHeld.value) return onStageDown(ev);
  if (ev.button !== 0) return;
  focusCanvasRoot();
  selectedIds.value = new Set();
  selectedGroupId.value = null;
  selectedEdgeId.value = e.id;
}

function connectNodes(fromId: string, toId: string, opts?: { silent?: boolean; style?: CanvasEdgeStyle; commit?: boolean }): string | null {
  if (!fromId || !toId || fromId === toId) return null;
  const fromNode = nodeById(fromId);
  const toNode = nodeById(toId);
  if (!fromNode || !toNode) return null;
  const shouldCommit = opts?.commit !== false;

  if (fromNode.type === 'image' && toNode.type === 'prompt') {
    const list = toNode.refNodeIds || [];
    const refEdgeId = `ref_${fromId}_${toId}`;
    if (list.includes(fromId)) {
      if (!opts?.silent) msg.info('该图片已作为参考图连接');
      return refEdgeId;
    }
    if (list.length >= 6) {
      msg.warning('单个生图节点最多关联 6 张参考图');
      return null;
    }
    toNode.refNodeIds = [...list, fromId];
    if (opts?.style && opts.style !== 'bezier') setEdgeMeta(refEdgeId, { style: opts.style }, false);
    if (shouldCommit) commitHistory();
    if (!opts?.silent) msg.success('已连线为参考图');
    return refEdgeId;
  }

  const existing = edges.value.find((x) => x.from === fromId && x.to === toId);
  if (existing) {
    if (!opts?.silent) msg.info('两个节点之间已存在连线');
    return existing.id;
  }
  const newEdge: CanvasEdge = { id: nid('e_'), from: fromId, to: toId };
  edges.value.push(newEdge);
  if (opts?.style && opts.style !== 'bezier') setEdgeMeta(newEdge.id, { style: opts.style }, false);
  if (shouldCommit) commitHistory();
  if (!opts?.silent) msg.success('已建立节点连线');
  return newEdge.id;
}

function reconnectEdgeTarget(orig: ReconnectEdgeBackup, newToId: string) {
  if (newToId === orig.from) {
    msg.warning('连线不能指向源节点自身');
    return;
  }
  if (newToId === orig.to) {
    selectedEdgeId.value = orig.id;
    return;
  }
  const fromNode = nodeById(orig.from);
  const newTo = nodeById(newToId);
  if (!fromNode || !newTo) return;
  if (fromNode.type === 'image' && newTo.type === 'prompt') {
    const list = newTo.refNodeIds || [];
    if (list.includes(orig.from)) {
      msg.info('目标生图节点已连接该参考图');
      return;
    }
    if (list.length >= 6) {
      msg.warning('目标生图节点最多关联 6 张参考图');
      return;
    }
  } else if (edges.value.some((x) => x.id !== orig.id && x.from === orig.from && x.to === newToId)) {
    msg.info('目标节点已存在相同连线');
    return;
  }

  removeEdgeRaw(orig);
  const newId = connectNodes(orig.from, newToId, { silent: true, style: orig.meta?.style, commit: false });
  if (newId) selectedEdgeId.value = newId;
  commitHistory();
  msg.success('已调整连线目标节点');
}

function reconnectEdgeSource(orig: ReconnectEdgeBackup, newFromId: string) {
  if (newFromId === orig.to) {
    msg.warning('连线不能指向目标节点自身');
    return;
  }
  if (newFromId === orig.from) {
    selectedEdgeId.value = orig.id;
    return;
  }
  const newFrom = nodeById(newFromId);
  const toNode = nodeById(orig.to);
  if (!newFrom || !toNode) return;
  if (newFrom.type === 'image' && toNode.type === 'prompt') {
    const list = toNode.refNodeIds || [];
    if (list.includes(newFromId)) {
      msg.info('该参考图已连接到此生图节点');
      return;
    }
    if (!orig.isRef && list.length >= 6) {
      msg.warning('目标生图节点最多关联 6 张参考图');
      return;
    }
  } else if (edges.value.some((x) => x.id !== orig.id && x.from === newFromId && x.to === orig.to)) {
    msg.info('已存在相同连线');
    return;
  }

  removeEdgeRaw(orig);
  const newId = connectNodes(newFromId, orig.to, { silent: true, style: orig.meta?.style, commit: false });
  if (newId) selectedEdgeId.value = newId;
  commitHistory();
  msg.success('已调整连线起点节点');
}

/* 拖拽端口连线 & 改接端点 & 拖线松开新建节点选择 */
const wiringPreviewPoints = computed<{ x1: number; y1: number; x2: number; y2: number; style: CanvasEdgeStyle } | null>(() => {
  if (wiring.value) {
    return {
      x1: wiring.value.x1,
      y1: wiring.value.y1,
      x2: wiring.value.x2,
      y2: wiring.value.y2,
      style: wiring.value.originalEdge?.meta?.style || 'bezier',
    };
  }
  if (wireDropMenu.value.show) {
    const src = nodeById(wireDropMenu.value.fromId);
    if (!src) return null;
    return {
      x1: src.x + src.w,
      y1: src.y + nodeHeight(src) / 2,
      x2: wireDropMenu.value.worldPos.x,
      y2: wireDropMenu.value.worldPos.y,
      style: wireDropMenu.value.reconnectEdge?.meta?.style || 'bezier',
    };
  }
  return null;
});

const wiringPreviewPath = computed(() => {
  const p = wiringPreviewPoints.value;
  if (!p) return '';
  return buildEdgeGeometry(p.x1, p.y1, p.x2, p.y2, p.style).d;
});

const wiringPreviewEnd = computed(() => {
  const p = wiringPreviewPoints.value;
  if (!p) return null;
  if (wiring.value?.mode === 'reconnect-from') return { x: p.x1, y: p.y1 };
  return { x: p.x2, y: p.y2 };
});

function isWireCandidateNode(node: CanvasNode) {
  if (!wiring.value) return false;
  if (wiring.value.mode === 'reconnect-from') return node.id !== wiring.value.toId;
  return node.id !== wiring.value.fromId;
}

function findHitNodeForWire(pt: { x: number; y: number }, w: WiringState): CanvasNode | null {
  const excludeId = w.mode === 'reconnect-from' ? w.toId : w.fromId;
  let best: CanvasNode | null = null;
  for (const n of nodes.value) {
    if (n.id === excludeId) continue;
    const nh = nodeHeight(n);
    const hit = pt.x >= n.x - 24 && pt.x <= n.x + n.w + 24 && pt.y >= n.y - 16 && pt.y <= n.y + nh + 16;
    if (hit && (!best || (n.z || 0) >= (best.z || 0))) best = n;
  }
  return best;
}

function startWire(node: CanvasNode, e: PointerEvent) {
  if (e.button !== 0) return;
  ctxMenu.value.show = false;
  closeWireDropMenu();
  selectedEdgeId.value = null;
  const x1 = node.x + node.w;
  const y1 = node.y + nodeHeight(node) / 2;
  const pt = screenToWorld(e.clientX, e.clientY);
  wiring.value = {
    mode: 'new',
    fromId: node.id,
    toId: '',
    x1,
    y1,
    x2: pt.x,
    y2: pt.y,
    startClientX: e.clientX,
    startClientY: e.clientY,
    hoverNodeId: null,
  };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function startReconnectEdge(edge: ComputedEdgeItem, end: 'from' | 'to', e: PointerEvent) {
  if (e.button !== 0) return;
  ctxMenu.value.show = false;
  closeWireDropMenu();
  const backup: ReconnectEdgeBackup = {
    id: edge.id,
    from: edge.from,
    to: edge.to,
    isRef: edge.isRef,
    meta: edgeMeta.value[edge.id] ? JSON.parse(JSON.stringify(edgeMeta.value[edge.id])) : undefined,
  };
  const pt = screenToWorld(e.clientX, e.clientY);
  wiring.value = {
    mode: end === 'to' ? 'reconnect-to' : 'reconnect-from',
    fromId: edge.from,
    toId: edge.to,
    x1: end === 'from' ? pt.x : edge.x1,
    y1: end === 'from' ? pt.y : edge.y1,
    x2: end === 'to' ? pt.x : edge.x2,
    y2: end === 'to' ? pt.y : edge.y2,
    startClientX: e.clientX,
    startClientY: e.clientY,
    hoverNodeId: null,
    originalEdge: backup,
  };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function startBendEdge(edge: ComputedEdgeItem, e: PointerEvent) {
  if (e.button !== 0) return;
  ctxMenu.value.show = false;
  closeWireDropMenu();
  selectedEdgeId.value = edge.id;
  drag = {
    kind: 'bend-edge',
    edgeId: edge.id,
    sx: e.clientX,
    sy: e.clientY,
    startBend: { x: edge.bend.x, y: edge.bend.y },
    moved: false,
  };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function openWireDropMenu(fromId: string, worldPos: { x: number; y: number }, reconnectEdge: ReconnectEdgeBackup | null = null) {
  pendingWireUpload.value = null;
  wireDropMenu.value = {
    show: true,
    worldPos: { x: Math.round(worldPos.x), y: Math.round(worldPos.y) },
    fromId,
    activeIdx: 0,
    reconnectEdge,
  };
  focusCanvasRoot();
}

function closeWireDropMenu() {
  if (wireDropMenu.value.show) {
    wireDropMenu.value.show = false;
    wireDropMenu.value.reconnectEdge = null;
  }
}

const wireDropOptions = computed<WireDropOption[]>(() => {
  const src = nodeById(wireDropMenu.value.fromId);
  const opts: WireDropOption[] = [];
  if (src?.type === 'image') {
    opts.push({
      key: 'prompt-ref',
      label: '生图节点',
      desc: '以此图作为参考图生成新作品',
      badge: '推荐',
      tone: 'primary',
      icon: 'sparkles',
    });
    if (src.prompt?.trim()) {
      opts.push({
        key: 'prompt-iterate',
        label: '复刻 / 迭代生图',
        desc: '带入此图参考与原提示词继续微调',
        tone: 'accent',
        icon: 'iterate',
      });
    }
    opts.push({
      key: 'prompt-template',
      label: '从模板创建生图节点',
      desc: '关联此图并从提示词模板库填入',
      tone: 'accent',
      icon: 'template',
    });
    opts.push({
      key: 'note-link',
      label: '文本备注',
      desc: '新建备注卡片并与此图连线记录想法',
      tone: 'amber',
      icon: 'note',
    });
    opts.push({
      key: 'upload-link',
      label: '上传新图并连线',
      desc: '选择本地图片放到此处并与当前图关联',
      tone: 'emerald',
      icon: 'upload',
    });
  } else if (src?.type === 'note') {
    opts.push({
      key: 'prompt-from-note',
      label: '生图节点（带入备注）',
      desc: '新建生图节点并填入当前备注为提示词',
      badge: '推荐',
      tone: 'primary',
      icon: 'sparkles',
    });
    opts.push({
      key: 'note-link',
      label: '文本备注',
      desc: '新建后续备注卡片延续构思',
      tone: 'amber',
      icon: 'note',
    });
    opts.push({
      key: 'upload-link',
      label: '上传图片并连线',
      desc: '上传本地图片并与当前备注关联',
      tone: 'emerald',
      icon: 'upload',
    });
  } else {
    opts.push({
      key: 'prompt-chain',
      label: '下游生图节点',
      desc: '延续当前提示词创建新分支生图节点',
      badge: '推荐',
      tone: 'primary',
      icon: 'sparkles',
    });
    opts.push({
      key: 'note-link',
      label: '文本备注',
      desc: '新建备注卡片记录参数或修改方向',
      tone: 'amber',
      icon: 'note',
    });
    opts.push({
      key: 'upload-link',
      label: '上传图片并连线',
      desc: '上传本地图片放到此处并与当前节点关联',
      tone: 'emerald',
      icon: 'upload',
    });
  }
  if (wireDropMenu.value.reconnectEdge) {
    opts.push({
      key: 'disconnect-edge',
      label: '断开此连线',
      desc: '直接删除当前正在调整的连接',
      tone: 'danger',
      icon: 'unlink',
    });
  }
  return opts;
});

const wireDropMenuStyle = computed(() => {
  const { worldPos } = wireDropMenu.value;
  const sx = worldPos.x * viewport.value.zoom + viewport.value.x + 12;
  const sy = worldPos.y * viewport.value.zoom + viewport.value.y - 24;
  const sw = stageRef.value?.clientWidth || 1000;
  const sh = stageRef.value?.clientHeight || 700;
  const menuW = 268;
  const menuH = Math.min(360, 74 + wireDropOptions.value.length * 54);
  const left = Math.max(12, Math.min(sw - menuW - 12, sx));
  const top = Math.max(60, Math.min(sh - menuH - 12, sy));
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
});

function matchModelEntryByName(modelName?: string) {
  if (!modelName) return '';
  const kw = modelName.trim().toLowerCase();
  const found = studio.models.find((m) => m.enabled && (m.name.toLowerCase() === kw || m.id.toLowerCase() === kw));
  if (!found) return '';
  const ep = found.endpoints.find((e) => e.enabled && studio.providers.some((p) => p.id === e.providerId && p.enabled));
  return ep ? `${found.id}::${ep.providerId}` : '';
}

function selectWireDropOption(key: string) {
  const { fromId, worldPos, reconnectEdge } = wireDropMenu.value;
  const src = nodeById(fromId);
  closeWireDropMenu();
  if (!src) return;

  if (key === 'disconnect-edge' && reconnectEdge) {
    removeEdge(reconnectEdge);
    return;
  }

  if (key === 'upload-link') {
    pendingWireUpload.value = { fromId, worldPos, reconnectEdge };
    uploadRef.value?.click();
    return;
  }

  const preserveStyle = reconnectEdge?.meta?.style;
  if (reconnectEdge) removeEdgeRaw(reconnectEdge);

  if (key === 'prompt-ref' || key === 'prompt-iterate' || key === 'prompt-template' || key === 'prompt-from-note' || key === 'prompt-chain') {
    const refNodes = src.type === 'image' ? [src] : [];
    const created = addPromptNode(refNodes, { x: Math.round(worldPos.x), y: Math.round(worldPos.y - 130) }, false);
    if (key === 'prompt-iterate') {
      created.prompt = src.prompt || '';
      if (src.params) created.params = JSON.parse(JSON.stringify(src.params));
      const matched = matchModelEntryByName(src.model);
      if (matched) {
        created.modelId = matched;
        const m = modelFromEntry(matched);
        if (m?.caps.sizes?.length) created.size = m.caps.sizes[0].value;
      }
    } else if (key === 'prompt-from-note') {
      created.prompt = src.text || '';
    } else if (key === 'prompt-chain') {
      created.prompt = src.prompt || '';
      if (src.modelId) created.modelId = src.modelId;
      if (src.size) created.size = src.size;
      if (src.params) created.params = JSON.parse(JSON.stringify(src.params));
    }

    if (src.type === 'image') {
      if (preserveStyle && preserveStyle !== 'bezier') setEdgeMeta(`ref_${src.id}_${created.id}`, { style: preserveStyle }, false);
    } else {
      connectNodes(src.id, created.id, { silent: true, style: preserveStyle, commit: false });
    }
    selectedEdgeId.value = null;
    commitHistory();

    if (key === 'prompt-template') {
      openTemplatePicker(created);
    } else {
      focusNodeTextarea(created.id);
    }
    msg.success(src.type === 'image' ? '已新建生图节点并关联参考图' : '已新建并连接生图节点');
    return;
  }

  if (key === 'note-link') {
    const created = addNoteNode({ x: Math.round(worldPos.x + 120), y: Math.round(worldPos.y - 5) }, '', false);
    connectNodes(src.id, created.id, { silent: true, style: preserveStyle, commit: false });
    selectedEdgeId.value = null;
    commitHistory();
    focusNodeTextarea(created.id);
    msg.success('已新建并连接文本备注');
  }
}

/* 小地图坐标计算 */
const minimapBounds = computed(() => {
  const rects = [
    ...nodes.value.map((n) => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + nodeHeight(n) })),
    ...groups.value.map((g) => ({ x1: g.x, y1: g.y, x2: g.x + g.w, y2: g.y + g.h })),
    {
      x1: viewportWorldRect.value.x,
      y1: viewportWorldRect.value.y,
      x2: viewportWorldRect.value.x + viewportWorldRect.value.w,
      y2: viewportWorldRect.value.y + viewportWorldRect.value.h,
    },
  ];
  const pad = 160;
  const minX = Math.min(...rects.map((r) => r.x1)) - pad;
  const minY = Math.min(...rects.map((r) => r.y1)) - pad;
  const maxX = Math.max(...rects.map((r) => r.x2)) + pad;
  const maxY = Math.max(...rects.map((r) => r.y2)) + pad;
  return { x: minX, y: minY, w: Math.max(400, maxX - minX), h: Math.max(300, maxY - minY) };
});

const minimapViewBox = computed(() => `${minimapBounds.value.x} ${minimapBounds.value.y} ${minimapBounds.value.w} ${minimapBounds.value.h}`);

const viewportWorldRect = computed(() => {
  const w = (stageRef.value?.clientWidth || 1000) / viewport.value.zoom;
  const h = (stageRef.value?.clientHeight || 700) / viewport.value.zoom;
  return { x: -viewport.value.x / viewport.value.zoom, y: -viewport.value.y / viewport.value.zoom, w, h };
});

let minimapDragging = false;
function panToMinimapEvent(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const rx = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
  const ry = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
  const wx = minimapBounds.value.x + rx * minimapBounds.value.w;
  const wy = minimapBounds.value.y + ry * minimapBounds.value.h;
  const sw = stageRef.value?.clientWidth || 1000;
  const sh = stageRef.value?.clientHeight || 700;
  viewport.value.x = sw / 2 - wx * viewport.value.zoom;
  viewport.value.y = sh / 2 - wy * viewport.value.zoom;
}

function onMinimapDown(e: PointerEvent) {
  minimapDragging = true;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  panToMinimapEvent(e);
}

function onMinimapMove(e: PointerEvent) {
  if (!minimapDragging) return;
  panToMinimapEvent(e);
}

function onMinimapUp(e: PointerEvent) {
  if (!minimapDragging) return;
  minimapDragging = false;
  try { (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
  scheduleSave();
}

function screenToWorld(clientX: number, clientY: number) {
  const rect = stageRef.value!.getBoundingClientRect();
  return {
    x: (clientX - rect.left - viewport.value.x) / viewport.value.zoom,
    y: (clientY - rect.top - viewport.value.y) / viewport.value.zoom,
  };
}

function centerWorld() {
  const rect = stageRef.value?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return { x: 260, y: 180 };
  return {
    x: (rect.width / 2 - viewport.value.x) / viewport.value.zoom,
    y: (rect.height / 2 - viewport.value.y) / viewport.value.zoom,
  };
}

function selectedImageOrder(id: string) {
  const idx = selectedImageNodes.value.findIndex((n) => n.id === id);
  return idx >= 0 ? `#${idx + 1}` : '✓';
}

function noteBg(color?: string) {
  return NOTE_COLORS.find((c) => c.id === color)?.bg || NOTE_COLORS[0].bg;
}

/* 素材拖拽 */
function onAssetDragStart(img: ImageItem, e: DragEvent) {
  e.dataTransfer?.setData('application/x-lumina-image', JSON.stringify(img));
}

function onCanvasDrop(e: DragEvent) {
  const pos = screenToWorld(e.clientX, e.clientY);
  const raw = e.dataTransfer?.getData('application/x-lumina-image');
  if (raw) {
    try {
      addImageNodes([JSON.parse(raw) as ImageItem], pos, true);
      return;
    } catch { /* ignore */ }
  }
  if (e.dataTransfer?.files?.length) uploadLocalImages(e.dataTransfer.files, pos);
}

/* 交互拖动引擎 */
type DragState =
  | null
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number; moved: boolean }
  | { kind: 'marquee'; sx: number; sy: number }
  | { kind: 'move-nodes'; sx: number; sy: number; starts: Map<string, { x: number; y: number }>; moved: boolean }
  | { kind: 'resize-node'; node: CanvasNode; sx: number; sy: number; sw: number; sh: number; keepRatio: boolean; moved: boolean }
  | { kind: 'move-group'; group: CanvasGroup; sx: number; sy: number; gx: number; gy: number; childStarts: Map<string, { x: number; y: number }>; moved: boolean }
  | { kind: 'resize-group'; group: CanvasGroup; sx: number; sy: number; sw: number; sh: number; moved: boolean }
  | { kind: 'bend-edge'; edgeId: string; sx: number; sy: number; startBend: { x: number; y: number }; moved: boolean };

let drag: DragState = null;
const marquee = ref<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

function onStageDown(e: PointerEvent) {
  ctxMenu.value.show = false;
  closeWireDropMenu();
  focusCanvasRoot();
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) {
    isPanning.value = true;
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: viewport.value.x, vy: viewport.value.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  selectedGroupId.value = null;
  selectedEdgeId.value = null;
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) selectedIds.value = new Set();
  const rect = stageRef.value!.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  marquee.value = { x1: x, y1: y, x2: x, y2: y };
  drag = { kind: 'marquee', sx: x, sy: y };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onNodeDown(node: CanvasNode, e: PointerEvent) {
  ctxMenu.value.show = false;
  closeWireDropMenu();
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) return onStageDown(e);
  if (e.button !== 0) return;
  focusCanvasRoot();
  selectedGroupId.value = null;
  selectedEdgeId.value = null;
  node.z = maxZ() + 1;
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    const next = new Set(selectedIds.value);
    if (next.has(node.id)) next.delete(node.id);
    else next.add(node.id);
    selectedIds.value = next;
  } else if (!selectedIds.value.has(node.id)) {
    selectedIds.value = new Set([node.id]);
  }
  const starts = new Map<string, { x: number; y: number }>();
  for (const id of selectedIds.value) {
    const n = nodeById(id);
    if (n && !n.locked) starts.set(id, { x: n.x, y: n.y });
  }
  if (!starts.size) return;
  drag = { kind: 'move-nodes', sx: e.clientX, sy: e.clientY, starts, moved: false };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function onNodeDblClick(node: CanvasNode) {
  if (node.type === 'image' && node.imageId) openNodeDetail(node.imageId);
}

function onNodeResizeDown(node: CanvasNode, e: PointerEvent) {
  if (e.button !== 0 || node.locked) return;
  closeWireDropMenu();
  selectedEdgeId.value = null;
  node.z = maxZ() + 1;
  if (!selectedIds.value.has(node.id)) {
    selectedIds.value = new Set([node.id]);
  }
  const curH = nodeHeight(node);
  node.h = curH;
  resizingNodeId.value = node.id;
  drag = {
    kind: 'resize-node',
    node,
    sx: e.clientX,
    sy: e.clientY,
    sw: node.w,
    sh: curH,
    keepRatio: node.type === 'image' && !e.shiftKey,
    moved: false,
  };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function onGroupDown(group: CanvasGroup, e: PointerEvent) {
  closeWireDropMenu();
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) return onStageDown(e);
  selectedGroupId.value = group.id;
  selectedEdgeId.value = null;
  selectedIds.value = new Set();
  const childStarts = new Map<string, { x: number; y: number }>();
  for (const n of nodes.value) {
    if (n.locked) continue;
    const cx = n.x + n.w / 2;
    const cy = n.y + nodeHeight(n) / 2;
    if (cx >= group.x && cx <= group.x + group.w && cy >= group.y && cy <= group.y + group.h) {
      childStarts.set(n.id, { x: n.x, y: n.y });
    }
  }
  drag = { kind: 'move-group', group, sx: e.clientX, sy: e.clientY, gx: group.x, gy: group.y, childStarts, moved: false };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function onGroupResizeDown(group: CanvasGroup, e: PointerEvent) {
  closeWireDropMenu();
  selectedEdgeId.value = null;
  drag = { kind: 'resize-group', group, sx: e.clientX, sy: e.clientY, sw: group.w, sh: group.h, moved: false };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function onStageMove(e: PointerEvent) {
  if (wiring.value) {
    const pt = screenToWorld(e.clientX, e.clientY);
    const hit = findHitNodeForWire(pt, wiring.value);
    wiring.value.hoverNodeId = hit?.id || null;
    if (wiring.value.mode === 'reconnect-from') {
      if (hit) {
        wiring.value.x1 = hit.x + hit.w;
        wiring.value.y1 = hit.y + nodeHeight(hit) / 2;
      } else {
        wiring.value.x1 = pt.x;
        wiring.value.y1 = pt.y;
      }
    } else if (hit) {
      wiring.value.x2 = hit.x;
      wiring.value.y2 = hit.y + nodeHeight(hit) / 2;
    } else {
      wiring.value.x2 = pt.x;
      wiring.value.y2 = pt.y;
    }
    return;
  }
  if (!drag) return;
  const z = viewport.value.zoom;
  if (drag.kind === 'pan') {
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) drag.moved = true;
    viewport.value.x = drag.vx + dx;
    viewport.value.y = drag.vy + dy;
  } else if (drag.kind === 'bend-edge') {
    const dx = (e.clientX - drag.sx) / z;
    const dy = (e.clientY - drag.sy) / z;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;
    let nx = Math.round(drag.startBend.x + dx);
    let ny = Math.round(drag.startBend.y + dy);
    // 靠近默认中点时磁吸回零，方便快速拉直
    if (Math.hypot(nx, ny) < 8) {
      nx = 0;
      ny = 0;
    }
    setEdgeMeta(drag.edgeId, { bend: { x: nx, y: ny } }, false);
  } else if (drag.kind === 'marquee' && marquee.value) {
    const rect = stageRef.value!.getBoundingClientRect();
    marquee.value.x2 = e.clientX - rect.left;
    marquee.value.y2 = e.clientY - rect.top;
  } else if (drag.kind === 'move-nodes') {
    let dx = (e.clientX - drag.sx) / z;
    let dy = (e.clientY - drag.sy) / z;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;

    // 边缘 / 中心智能对齐吸附（按住 Alt 暂时关闭）
    const guides: { orientation: 'v' | 'h'; pos: number; start: number; end: number }[] = [];
    if (!e.altKey && drag.moved && drag.starts.size > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [id, st] of drag.starts) {
        const n = nodeById(id);
        if (!n) continue;
        const nh = nodeHeight(n);
        minX = Math.min(minX, st.x + dx);
        maxX = Math.max(maxX, st.x + dx + n.w);
        minY = Math.min(minY, st.y + dy);
        maxY = Math.max(maxY, st.y + dy + nh);
      }
      const dragCx = (minX + maxX) / 2;
      const dragCy = (minY + maxY) / 2;
      const threshold = Math.max(4, Math.min(14, 7 / z));

      let bestDx = threshold + 1;
      let snapOffsetX = 0;
      let vGuide: { pos: number; start: number; end: number } | null = null;

      let bestDy = threshold + 1;
      let snapOffsetY = 0;
      let hGuide: { pos: number; start: number; end: number } | null = null;

      for (const other of nodes.value) {
        if (drag.starts.has(other.id)) continue;
        const oh = nodeHeight(other);
        const oXs = [other.x, other.x + other.w / 2, other.x + other.w];
        const dXs = [minX, dragCx, maxX];
        for (const ox of oXs) {
          for (const dxi of dXs) {
            const diff = ox - dxi;
            if (Math.abs(diff) < Math.abs(bestDx)) {
              bestDx = diff;
              snapOffsetX = diff;
              vGuide = {
                pos: ox,
                start: Math.min(minY, other.y) - 24,
                end: Math.max(maxY, other.y + oh) + 24,
              };
            }
          }
        }
        const oYs = [other.y, other.y + oh / 2, other.y + oh];
        const dYs = [minY, dragCy, maxY];
        for (const oy of oYs) {
          for (const dyi of dYs) {
            const diff = oy - dyi;
            if (Math.abs(diff) < Math.abs(bestDy)) {
              bestDy = diff;
              snapOffsetY = diff;
              hGuide = {
                pos: oy,
                start: Math.min(minX, other.x) - 24,
                end: Math.max(maxX, other.x + other.w) + 24,
              };
            }
          }
        }
      }

      if (vGuide && Math.abs(bestDx) <= threshold) {
        dx += snapOffsetX;
        guides.push({ orientation: 'v', ...vGuide });
      }
      if (hGuide && Math.abs(bestDy) <= threshold) {
        dy += snapOffsetY;
        guides.push({ orientation: 'h', ...hGuide });
      }
    }
    snapGuides.value = guides;

    for (const [id, st] of drag.starts) {
      const n = nodeById(id);
      if (n) { n.x = Math.round(st.x + dx); n.y = Math.round(st.y + dy); }
    }
  } else if (drag.kind === 'resize-node') {
    const dx = (e.clientX - drag.sx) / z;
    const dy = (e.clientY - drag.sy) / z;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;
    const minW = drag.node.type === 'prompt' ? 280 : drag.node.type === 'note' ? 180 : 120;
    const minH = drag.node.type === 'prompt' ? 210 : drag.node.type === 'note' ? 130 : 90;
    const nw = Math.max(minW, Math.round(drag.sw + dx));
    if (drag.keepRatio && drag.sw > 0 && !e.shiftKey) {
      drag.node.w = nw;
      drag.node.h = Math.max(minH, Math.round(nw * (drag.sh / drag.sw)));
    } else {
      drag.node.w = nw;
      drag.node.h = Math.max(minH, Math.round(drag.sh + dy));
    }
  } else if (drag.kind === 'move-group') {
    const dx = (e.clientX - drag.sx) / z;
    const dy = (e.clientY - drag.sy) / z;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;
    drag.group.x = Math.round(drag.gx + dx);
    drag.group.y = Math.round(drag.gy + dy);
    for (const [id, st] of drag.childStarts) {
      const n = nodeById(id);
      if (n) { n.x = Math.round(st.x + dx); n.y = Math.round(st.y + dy); }
    }
  } else if (drag.kind === 'resize-group') {
    const dx = (e.clientX - drag.sx) / z;
    const dy = (e.clientY - drag.sy) / z;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;
    drag.group.w = Math.max(220, Math.round(drag.sw + dx));
    drag.group.h = Math.max(160, Math.round(drag.sh + dy));
  }
}

function onStageUp(e: PointerEvent) {
  try {
    stageRef.value?.releasePointerCapture?.(e.pointerId);
  } catch { /* ignore */ }
  resizingNodeId.value = null;
  snapGuides.value = [];

  if (wiring.value) {
    const w = wiring.value;
    wiring.value = null;
    const pt = screenToWorld(e.clientX, e.clientY);
    const hit = findHitNodeForWire(pt, w);
    const dist = Math.hypot(e.clientX - w.startClientX, e.clientY - w.startClientY);

    if (w.mode === 'new') {
      if (hit) {
        connectNodes(w.fromId, hit.id);
      } else {
        const dropPos = dist <= 8 ? { x: w.x1 + 76, y: w.y1 } : pt;
        openWireDropMenu(w.fromId, dropPos, null);
      }
    } else if (w.mode === 'reconnect-to' && w.originalEdge) {
      if (hit) {
        reconnectEdgeTarget(w.originalEdge, hit.id);
      } else if (dist > 16) {
        openWireDropMenu(w.fromId, pt, w.originalEdge);
      }
    } else if (w.mode === 'reconnect-from' && w.originalEdge) {
      if (hit) {
        reconnectEdgeSource(w.originalEdge, hit.id);
      } else if (dist > 28) {
        msg.info('已取消改接起点（拖到任意节点上可改接，或按 Delete 删除连线）');
      }
    }
    return;
  }
  if (!drag) return;
  if (drag.kind === 'marquee') {
    if (marquee.value) {
      const x1 = (Math.min(marquee.value.x1, marquee.value.x2) - viewport.value.x) / viewport.value.zoom;
      const y1 = (Math.min(marquee.value.y1, marquee.value.y2) - viewport.value.y) / viewport.value.zoom;
      const x2 = (Math.max(marquee.value.x1, marquee.value.x2) - viewport.value.x) / viewport.value.zoom;
      const y2 = (Math.max(marquee.value.y1, marquee.value.y2) - viewport.value.y) / viewport.value.zoom;
      if (x2 - x1 > 6 || y2 - y1 > 6) {
        const next = new Set(selectedIds.value);
        for (const n of nodes.value) {
          const nh = nodeHeight(n);
          if (n.x + n.w >= x1 && n.x <= x2 && n.y + nh >= y1 && n.y <= y2) next.add(n.id);
        }
        selectedIds.value = next;
      }
      marquee.value = null;
    }
  } else if (drag.kind === 'pan') {
    if (drag.moved) scheduleSave();
  } else if (drag.moved) {
    commitHistory();
  }
  isPanning.value = false;
  drag = null;
}

function onWheel(e: WheelEvent) {
  // 光标在可滚动的文本框（备注 / 生图提示词）内时优先滚动文字，不误触发画布缩放
  const target = e.target as HTMLElement | null;
  if (target?.tagName === 'TEXTAREA' && !e.ctrlKey && !e.metaKey) {
    const canScrollDown = target.scrollTop + target.clientHeight < target.scrollHeight - 1;
    const canScrollUp = target.scrollTop > 1;
    if ((e.deltaY > 0 && canScrollDown) || (e.deltaY < 0 && canScrollUp)) {
      return;
    }
  }
  e.preventDefault();
  const rect = stageRef.value?.getBoundingClientRect();
  if (!rect) return;
  const factor = e.deltaY < 0 ? 1.09 : 0.92;
  const prev = viewport.value.zoom;
  const next = Math.max(0.15, Math.min(3, prev * factor));
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  viewport.value.x = mx - ((mx - viewport.value.x) / prev) * next;
  viewport.value.y = my - ((my - viewport.value.y) / prev) * next;
  viewport.value.zoom = next;
  scheduleSave();
}

function setZoomAroundCenter(targetZoom: number) {
  const rect = stageRef.value?.getBoundingClientRect();
  const prev = viewport.value.zoom;
  const next = Math.max(0.15, Math.min(3, Number(targetZoom.toFixed(2))));
  if (rect && prev > 0) {
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    viewport.value.x = cx - ((cx - viewport.value.x) / prev) * next;
    viewport.value.y = cy - ((cy - viewport.value.y) / prev) * next;
  }
  viewport.value.zoom = next;
  scheduleSave();
}

function zoomBy(delta: number) {
  setZoomAroundCenter(viewport.value.zoom + delta);
}

function resetZoom() {
  setZoomAroundCenter(1);
}

function fitView() {
  const rect = stageRef.value?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return;
  const items = [
    ...nodes.value.map((n) => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + nodeHeight(n) })),
    ...groups.value.map((g) => ({ x1: g.x, y1: g.y, x2: g.x + g.w, y2: g.y + g.h })),
  ];
  if (!items.length) {
    viewport.value = { x: 80, y: 80, zoom: 1 };
    return;
  }
  const minX = Math.min(...items.map((i) => i.x1));
  const minY = Math.min(...items.map((i) => i.y1));
  const maxX = Math.max(...items.map((i) => i.x2));
  const maxY = Math.max(...items.map((i) => i.y2));
  const bw = Math.max(100, maxX - minX);
  const bh = Math.max(100, maxY - minY);
  const zoom = Math.min(1.0, Math.max(0.2, Math.min((rect.width - 120) / bw, (rect.height - 150) / bh)));
  viewport.value = {
    zoom,
    x: rect.width / 2 - ((minX + maxX) / 2) * zoom,
    y: rect.height / 2 - ((minY + maxY) / 2) * zoom + 22,
  };
  scheduleSave();
}

function onKeyDown(e: KeyboardEvent) {
  if (wireDropMenu.value.show) {
    const count = wireDropOptions.value.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeWireDropMenu();
      return;
    }
    if (e.key === 'ArrowDown' && count > 0) {
      e.preventDefault();
      wireDropMenu.value.activeIdx = (wireDropMenu.value.activeIdx + 1) % count;
      return;
    }
    if (e.key === 'ArrowUp' && count > 0) {
      e.preventDefault();
      wireDropMenu.value.activeIdx = (wireDropMenu.value.activeIdx - 1 + count) % count;
      return;
    }
    if (e.key === 'Enter' && count > 0) {
      e.preventDefault();
      const opt = wireDropOptions.value[wireDropMenu.value.activeIdx];
      if (opt) selectWireDropOption(opt.key);
      return;
    }
  }
  if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod) {
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); redo(); }
    else if (key === 'a') { e.preventDefault(); selectedEdgeId.value = null; selectedIds.value = new Set(nodes.value.map((n) => n.id)); }
    else if (key === 'c' && selectedIds.value.size) {
      e.preventDefault();
      clipboardNodes.value = JSON.parse(JSON.stringify(nodes.value.filter((n) => selectedIds.value.has(n.id))));
      msg.info(`已复制 ${clipboardNodes.value.length} 个节点`);
    }
    return;
  }
  if (e.altKey) return;
  if (e.key === 'Escape') {
    if (wiring.value) wiring.value = null;
    else if (selectedEdgeId.value) selectedEdgeId.value = null;
    else if (ctxMenu.value.show) ctxMenu.value.show = false;
  }
  else if (e.code === 'Space') { spaceHeld.value = true; e.preventDefault(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedIds.value.size) deleteNodes([...selectedIds.value]);
    else if (selectedEdge.value) removeEdge(selectedEdge.value);
    else if (selectedGroupId.value) removeGroup(selectedGroupId.value);
  }
  else if (e.key === 'v' || e.key === 'V') { toolMode.value = 'select'; }
  else if (e.key === 'h' || e.key === 'H') toolMode.value = 'pan';
  else if (e.key === 'f' || e.key === 'F') fitView();
}

function onKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') spaceHeld.value = false;
}

/* 添加节点 */
let clickDropOffset = 0;
function addImageNodes(imgs: ImageItem[], basePos?: { x: number; y: number }, selectNew = false) {
  const c = basePos || centerWorld();
  const addedIds: string[] = [];
  imgs.forEach((img, i) => {
    const ratio = img.width && img.height ? img.width / img.height : 1;
    const w = 230;
    const h = Math.max(130, Math.min(370, Math.round(w / ratio)));
    const jitter = basePos ? 0 : (clickDropOffset++ % 5) * 26;
    const id = nid('img_');
    nodes.value.push({
      id,
      type: 'image',
      x: Math.round(c.x - w / 2 + (i % 3) * (w + 22) + jitter),
      y: Math.round(c.y - h / 2 + Math.floor(i / 3) * (h + 22) + jitter),
      w,
      h,
      z: maxZ() + 1,
      imageId: img.id,
      naturalWidth: img.width || undefined,
      naturalHeight: img.height || undefined,
      file: img.file,
      url: img.url,
      thumb: `${img.thumb}?w=512`,
      refKind: 'image',
      title: img.prompt ? img.prompt.slice(0, 26) : img.file,
      prompt: img.prompt,
      params: img.params ? JSON.parse(JSON.stringify(img.params)) : undefined,
      model: img.model,
    });
    addedIds.push(id);
  });
  if (selectNew && addedIds.length) selectedIds.value = new Set(addedIds);
  commitHistory();
}

function addReferenceNodes(refs: RefItem[]) {
  const c = centerWorld(); const ids: string[] = [];
  refs.forEach((ref, i) => { const id = nid('ref_'); nodes.value.push({ id, type: 'image', x: Math.round(c.x - 115 + (i % 3) * 252), y: Math.round(c.y - 110 + Math.floor(i / 3) * 242), w: 230, h: 220, z: maxZ() + 1, file: ref.file, url: ref.url, thumb: ref.url, refKind: 'ref', referenceAssetId: ref.assetId, title: ref.name || ref.file }); ids.push(id); });
  selectedIds.value = new Set(ids); commitHistory();
}

async function uploadLocalImages(
  files: FileList | File[],
  dropPos?: { x: number; y: number },
  wireConnect?: { fromId: string; worldPos: { x: number; y: number }; reconnectEdge: ReconnectEdgeBackup | null } | null,
) {
  const c = wireConnect ? wireConnect.worldPos : (dropPos || centerWorld());
  const addedIds: string[] = [];
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const data = await fileToDataUrl(file);
      const r = await post('/api/refs', { data, name: file.name });
      const id = nid('ref_');
      const idx = addedIds.length;
      nodes.value.push({
        id,
        type: 'image',
        x: wireConnect ? Math.round(c.x + idx * 36) : Math.round(c.x + idx * 36 - 120),
        y: wireConnect ? Math.round(c.y - 115 + idx * 24) : Math.round(c.y + idx * 24 - 120),
        w: 230,
        h: 230,
        z: maxZ() + 1,
        file: r.item.file,
        url: r.item.url,
        thumb: r.item.url,
        refKind: 'ref',
        title: file.name,
      });
      addedIds.push(id);
    } catch (err: any) {
      msg.error(err.message || '图片上传失败');
    }
  }
  if (addedIds.length) {
    if (wireConnect) {
      const style = wireConnect.reconnectEdge?.meta?.style;
      if (wireConnect.reconnectEdge) removeEdgeRaw(wireConnect.reconnectEdge);
      for (const nidNew of addedIds) {
        connectNodes(wireConnect.fromId, nidNew, { silent: true, style, commit: false });
      }
      selectedEdgeId.value = null;
      selectedIds.value = new Set(addedIds);
    }
    commitHistory();
    msg.success(wireConnect ? `已上传 ${addedIds.length} 张图片并建立连线` : `已添加 ${addedIds.length} 张本地图片`);
  }
}

function onUploadLocal(e: Event) {
  const files = (e.target as HTMLInputElement).files;
  const wireConnect = pendingWireUpload.value;
  pendingWireUpload.value = null;
  if (files?.length) uploadLocalImages(files, undefined, wireConnect);
  if (uploadRef.value) uploadRef.value.value = '';
}

function onPaste(e: ClipboardEvent) {
  if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
  const items = Array.from(e.clipboardData?.items || []);
  const imgs = items.filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean) as File[];
  if (imgs.length) {
    uploadLocalImages(imgs);
    return;
  }
  if (clipboardNodes.value.length) {
    const next = new Set<string>();
    for (const n of clipboardNodes.value) {
      const copy: CanvasNode = { ...JSON.parse(JSON.stringify(n)), id: nid('n_'), x: n.x + 36, y: n.y + 36, z: maxZ() + 1 };
      nodes.value.push(copy);
      next.add(copy.id);
    }
    selectedIds.value = next;
    commitHistory();
  }
}

function addNoteNode(pos?: { x: number; y: number }, text = '', commit = true) {
  const c = pos || centerWorld();
  const node: CanvasNode = {
    id: nid('note_'),
    type: 'note',
    x: Math.round(c.x - 120),
    y: Math.round(c.y - 80),
    w: 240,
    h: 170,
    z: maxZ() + 1,
    text,
    color: 'amber',
  };
  nodes.value.push(node);
  selectedEdgeId.value = null;
  selectedIds.value = new Set([node.id]);
  if (commit) commitHistory();
  return node;
}

function addEmptyGroup() {
  const c = centerWorld();
  groups.value.push({
    id: nid('grp_'),
    title: '新分组',
    x: Math.round(c.x - 220),
    y: Math.round(c.y - 160),
    w: 480,
    h: 340,
    color: GROUP_COLORS[groups.value.length % GROUP_COLORS.length],
  });
  commitHistory();
}

function addPromptNode(refNodes: CanvasNode[] = [], customPos?: { x: number; y: number }, commit = true) {
  const entry = defaultModelEntry();
  const m = modelFromEntry(entry);
  let x = customPos ? customPos.x : centerWorld().x - 165;
  let y = customPos ? customPos.y : centerWorld().y - 110;
  if (refNodes.length && !customPos) {
    x = Math.max(...refNodes.map((n) => n.x + n.w)) + 80;
    y = Math.min(...refNodes.map((n) => n.y));
  }
  const node: CanvasNode = {
    id: nid('pmt_'),
    type: 'prompt',
    x: Math.round(x),
    y: Math.round(y),
    w: 350,
    h: 260,
    z: maxZ() + 1,
    modelId: entry,
    size: m?.caps.sizes?.[0]?.value || '',
    prompt: '',
    refNodeIds: refNodes.map((n) => n.id),
  };
  nodes.value.push(node);
  selectedEdgeId.value = null;
  selectedIds.value = new Set([node.id]);
  if (commit) commitHistory();
  return node;
}

function unlinkRef(node: CanvasNode, rid: string) {
  const edgeId = `ref_${rid}_${node.id}`;
  node.refNodeIds = (node.refNodeIds || []).filter((id) => id !== rid);
  if (edgeMeta.value[edgeId]) {
    const copy = { ...edgeMeta.value };
    delete copy[edgeId];
    edgeMeta.value = copy;
  }
  if (selectedEdgeId.value === edgeId) selectedEdgeId.value = null;
  commitHistory();
}

function createPromptWithSelectedRefs() {
  addPromptNode(selectedImageNodes.value.slice(0, 6));
  msg.success(`已创建生图节点并关联 ${Math.min(6, selectedImageNodes.value.length)} 张参考图`);
}

function sendSelectedRefsToCreate() {
  const list: RefItem[] = selectedImageNodes.value.slice(0, 6).map((n) => ({
    kind: n.refKind || (n.imageId ? 'image' : 'ref'),
    file: n.file,
    url: n.url || '',
    name: n.title || n.file,
  }));
  studio.sendToCreate({ refs: list });
  router.push('/create');
  msg.success(`已将 ${list.length} 张画布图片带入创作页`);
}

function groupSelected() {
  const picked = nodes.value.filter((n) => selectedIds.value.has(n.id));
  if (!picked.length) return;
  const pad = 28;
  const minX = Math.min(...picked.map((n) => n.x)) - pad;
  const minY = Math.min(...picked.map((n) => n.y)) - pad - 24;
  const maxX = Math.max(...picked.map((n) => n.x + n.w)) + pad;
  const maxY = Math.max(...picked.map((n) => n.y + nodeHeight(n))) + pad;
  groups.value.push({
    id: nid('grp_'),
    title: `分组 ${groups.value.length + 1}`,
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    color: GROUP_COLORS[groups.value.length % GROUP_COLORS.length],
  });
  commitHistory();
}

function arrangeSelectedRow() {
  const picked = nodes.value.filter((n) => selectedIds.value.has(n.id)).sort((a, b) => a.x - b.x);
  if (picked.length < 2) return;
  let curX = picked[0].x;
  const baseY = picked[0].y;
  for (const n of picked) {
    n.x = curX;
    n.y = baseY;
    curX += n.w + 22;
  }
  commitHistory();
}

function duplicateSelected() {
  const next = new Set<string>();
  for (const n of nodes.value.filter((x) => selectedIds.value.has(x.id))) {
    const copy: CanvasNode = { ...JSON.parse(JSON.stringify(n)), id: nid('n_'), x: n.x + 32, y: n.y + 32, z: maxZ() + 1 };
    nodes.value.push(copy);
    next.add(copy.id);
  }
  selectedIds.value = next;
  commitHistory();
}

function deleteNodes(ids: string[]) {
  const set = new Set(ids);
  for (const removed of nodes.value.filter(node => set.has(node.id) && node.imageId && node.generationBatchId)) {
    const source = nodes.value.find(node => node.type === 'prompt' && node.generationBatchIds?.includes(removed.generationBatchId!));
    if (source && removed.imageId) source.generationDismissedImageIds = [...new Set([...(source.generationDismissedImageIds || []), removed.imageId])];
  }
  nodes.value = nodes.value.filter((n) => !set.has(n.id));
  edges.value = edges.value.filter((e) => !set.has(e.from) && !set.has(e.to));
  for (const n of nodes.value) {
    if (n.refNodeIds?.length) n.refNodeIds = n.refNodeIds.filter((rid) => !set.has(rid));
  }
  pruneEdgeMeta();
  if (selectedEdgeId.value && !rawAllEdges.value.some((e) => e.id === selectedEdgeId.value)) {
    selectedEdgeId.value = null;
  }
  selectedIds.value = new Set();
  closeWireDropMenu();
  commitHistory();
}

function removeGroup(id: string) {
  groups.value = groups.value.filter((g) => g.id !== id);
  if (selectedGroupId.value === id) selectedGroupId.value = null;
  commitHistory();
}

function taskForNode(node: CanvasNode): TaskItem | undefined {
  if (!node.taskId) return undefined;
  return studio.tasks.find((t) => t.id === node.taskId);
}

function taskStatusHint(t?: TaskItem | null) {
  if (!t) return '任务记录缺失';
  if (t.status === 'queued') return '排队中…';
  if (t.status === 'running') return '生成中…';
  if (t.status === 'succeeded') return `完成 (${t.images.length} 张)`;
  if (t.status === 'failed') return `失败：${t.error}`;
  if (t.status === 'paused') return '已暂停';
  if (t.status === 'canceled') return '已取消';
  return t.status;
}

function refsForNode(node: CanvasNode): RefItem[] {
  return (node.refNodeIds || [])
    .map((id) => nodeById(id))
    .filter((n): n is CanvasNode => Boolean(n && n.type === 'image' && (n.file || n.url)))
    .map((n) => ({
      kind: n.refKind || (n.imageId ? 'image' : 'ref'),
      assetId: n.referenceAssetId,
      file: n.file,
      url: n.url || '',
      name: n.title || n.file,
    }));
}

function channelsForNode(node: CanvasNode): GenerationChannel[] {
  if (node.channels && node.channels.length > 1) return node.channels;
  const params = { ...node.params, n: nodeBatchCount(node) };
  if (isComfyEntry(node.modelId)) {
    const megapixels = nodeMegapixels(node);
    Object.assign(params, comfyResolutionFor(node), { megapixels });
    delete params.size;
  } else {
    params.size = node.size || node.params?.size || undefined;
    delete params.aspectRatio;
    delete params.megapixels;
    for (const field of COMFY_SAMPLING_FIELDS) delete params[field];
    delete params.unet;
    delete params.clip;
  }
  const primary = channelFromEntry(node.modelId || '', studio.models, studio.providers, params, node.channels?.[0]?.id || `${node.id}_primary`);
  primary.promptOnly = Boolean(node.channels?.[0]?.promptOnly);
  if (isComfyEntry(node.modelId) && nodeMegapixels(node) === null) delete primary.params.megapixels;
  return [primary];
}

function openChannelEditor(node: CanvasNode) { channelEditorNodeId.value = node.id; showChannelEditor.value = true; }
function batchesForNode(node: CanvasNode) { return (node.generationBatchIds || []).map(id => batchRecords.value[id]).filter((batch): batch is GenerationBatch => Boolean(batch && batch.input.meta?.canvasId === loadedCanvasId && batch.input.meta?.promptNodeId === node.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
function nodeBatchHint(node: CanvasNode) {
  const batches = batchesForNode(node); const latest = batches[batches.length - 1];
  if (!latest) return '查看生成任务';
  const activeOthers = batches.slice(0, -1).filter(batch => canvasBatchSummary(batch).active).length;
  const unknown = node.pendingGenerationSubmissions?.length || 0;
  return canvasBatchSummary(latest).message + (activeOthers ? ` · 另有 ${activeOthers} 批执行中` : '') + (unknown ? ` · ${unknown} 次待确认` : '');
}
function openBatchTasks(node: CanvasNode) { batchTasksNodeId.value = node.id; showBatchTasks.value = true; void recoverCanvasBatches(loadedCanvasId); }
function currentCanvasData(): CanvasData { return { viewport: viewport.value, nodes: nodes.value, groups: groups.value, edges: edges.value, edgeMeta: edgeMeta.value }; }
function applyBatch(batch: GenerationBatch, persist = true) {
  const recovered = recoverCanvasBatch(loadedCanvasId, currentCanvasData(), batch);
  if (recovered.changed) { nodes.value = recovered.data.nodes; edges.value = recovered.data.edges || []; if (persist) commitHistory(); }
  return recovered.changed;
}
function rememberBatch(batch: GenerationBatch) {
  const fresh = syncBatchTasks(batch, studio.tasks);
  batchRecords.value = { ...batchRecords.value, [batch.id]: fresh };
  const sourceId = String(batch.input.meta?.promptNodeId || '');
  const pending = pendingBatchRequests.get(sourceId);
  if (pending?.body.submissionKey === batch.submissionKey) pendingBatchRequests.delete(sourceId);
  return fresh;
}
async function attachBatch(batch: GenerationBatch) {
  const fresh = rememberBatch(batch); const canvasId = String(batch.input.meta?.canvasId || '');
  if (!canvasId) return;
  if (loadedCanvasId === canvasId) { applyBatch(fresh); return; }
  try {
    const result = await get<{ item: { data: CanvasData } }>(`/api/canvases/${encodeURIComponent(canvasId)}`);
    if (loadedCanvasId === canvasId) { applyBatch(fresh); return; }
    const recovered = recoverCanvasBatch(canvasId, result.item.data, fresh);
    if (recovered.changed) await persistCanvasSnapshot(canvasId, recovered.data);
  } catch { /* A deleted source canvas does not cancel successful generation or recreate nodes. */ }
}
async function fetchBatch(id: string) {
  if (loadingBatches.has(id)) return loadingBatches.get(id)!;
  const promise = (async () => { try { const result = await get<{ item: GenerationBatch }>(`/api/task-batches/${encodeURIComponent(id)}`); await attachBatch(result.item); } catch { /* Imported canvases may refer to unavailable task history. */ } finally { loadingBatches.delete(id); } })();
  loadingBatches.set(id, promise); return promise;
}
async function recoverCanvasBatches(canvasId: string) {
  if (!canvasId) return;
  const sequence = canvasLoadSeq;
  try {
    const result = await get<{ items: GenerationBatch[] }>(`/api/task-batches?canvasId=${encodeURIComponent(canvasId)}&limit=500`);
    if (loadedCanvasId !== canvasId || sequence !== canvasLoadSeq) return;
    let changed = false;
    for (const batch of result.items || []) changed = applyBatch(rememberBatch(batch), false) || changed;
    if (changed) commitHistory();
    const missing = new Set(nodes.value.flatMap(node => node.generationBatchIds || []).filter(id => !batchRecords.value[id]));
    await Promise.all([...missing].filter(id => !id.startsWith('legacy_')).map(fetchBatch));
    const legacyIds = new Map<string, string>();
    for (const node of nodes.value.filter(node => node.type === 'prompt')) {
      if (node.taskId) legacyIds.set(node.taskId, node.id);
      for (const batchId of node.generationBatchIds || []) if (batchId.startsWith('legacy_')) legacyIds.set(batchId.slice(7), node.id);
    }
    await Promise.all([...legacyIds].map(async ([taskId, nodeId]) => {
      try { const task = studio.tasks.find(item => item.id === taskId) || (await get<{ item: TaskItem }>(`/api/tasks/${encodeURIComponent(taskId)}`)).item;
        if (loadedCanvasId !== canvasId || sequence !== canvasLoadSeq) return;
        const node = nodeById(nodeId); if (node) applyBatch(rememberBatch(legacyCanvasBatch(canvasId, node, task)));
      } catch { /* Legacy task history is not part of old data transfer packages. */ }
    }));
  } catch (error: any) { if (canvasActive && loadedCanvasId === canvasId) msg.warning(error.message || '生成任务暂未恢复，可稍后重新查看任务'); }
}
function markBatchAction(id: string, active: boolean) { const next = new Set(batchActions.value); if (active) next.add(id); else next.delete(id); batchActions.value = next; }
// 按模型缓存选项引用，避免重渲染时 n-select 重建菜单把列表滚回选中项
const retryModelOptions = computed(() => {
  const models = studio.models;
  const providers = studio.providers;
  const cache = new Map<string, ReturnType<typeof channelEntryOptions>>();
  return (modelId: string) => {
    let options = cache.get(modelId);
    if (!options) {
      options = channelEntryOptions(models.filter(model => model.id === modelId), providers);
      cache.set(modelId, options);
    }
    return options;
  };
});
function retryChannelOptions(item: GenerationBatchItem) { return retryModelOptions.value(item.input.modelId); }
async function cancelBatch(batch: GenerationBatch) {
  markBatchAction(batch.id, true);
  try { const result = await post<{ item: GenerationBatch }>(`/api/task-batches/${batch.id}/cancel`); await attachBatch(result.item); } catch (error: any) { msg.error(error.message || '取消失败'); } finally { markBatchAction(batch.id, false); }
}
async function cancelChannel(batch: GenerationBatch, item: GenerationBatchItem) {
  markBatchAction(item.taskId, true);
  try { await post(`/api/tasks/${item.taskId}/cancel`); if (!batch.id.startsWith('legacy_')) await fetchBatch(batch.id); } catch (error: any) { msg.error(error.message || '取消失败'); } finally { markBatchAction(item.taskId, false); }
}
async function retryChannel(batch: GenerationBatch, item: GenerationBatchItem) {
  markBatchAction(item.taskId, true);
  try {
    const entry = retryEntries.value[`${batch.id}:${item.channelId}`] || `${item.input.modelId}::${item.input.providerId}::${item.input.endpointId}`;
    const [modelId, providerId, endpointId] = entry.split('::');
    const result = await post<{ item: GenerationBatch }>(`/api/task-batches/${batch.id}/channels/${encodeURIComponent(item.channelId)}/retry`, { modelId, providerId, endpointId, params: item.input.params });
    await attachBatch(result.item);
  } catch (error: any) { msg.error(error.message || '重试失败'); } finally { markBatchAction(item.taskId, false); }
}
async function restorePendingSubmission(submissionKey: string) {
  const node = nodeById(batchTasksNodeId.value); const pending = node?.pendingGenerationSubmissions?.find(item => item.submissionKey === submissionKey);
  if (!node || !pending?.body || submittingNodes.value.has(node.id)) return;
  const meta = pending.body.meta as Record<string, unknown> | undefined;
  if (meta?.canvasId !== loadedCanvasId || meta.promptNodeId !== node.id) return msg.warning('此提交来自其他画布，原有结果仍保留在图库');
  submittingNodes.value = new Set([...submittingNodes.value, node.id]);
  try { const result = await post<{ item: GenerationBatch }>('/api/task-batches', pending.body); await attachBatch(result.item); msg.success('已恢复该次提交'); }
  catch (error: any) { msg.error(error.message || '恢复提交失败，已保留原请求与预留位置'); }
  finally { const next = new Set(submittingNodes.value); next.delete(node.id); submittingNodes.value = next; }
}

async function generateFromNode(node: CanvasNode) {
  if (submittingNodes.value.has(node.id)) return;
  if (!node.prompt?.trim()) return msg.warning('请输入提示词');
  const canvasId = loadedCanvasId; if (!canvasId) return msg.warning('请先打开画布');
  const channels = JSON.parse(JSON.stringify(channelsForNode(node))) as GenerationChannel[];
  const refs = refsForNode(node);
  for (const [index, channel] of channels.entries()) { const errors = validateGenerationChannel(channel, studio.models, studio.providers, refs); if (errors.length) { openChannelEditor(node); return msg.warning(`渠道 ${index + 1}：${errors.join('；')}`); } }
  const fingerprint = JSON.stringify({ canvasId, nodeId: node.id, prompt: node.prompt.trim(), negativePrompt: node.negativePrompt || '', channels, refs });
  let pending = pendingBatchRequests.get(node.id);
  if (!pending || pending.fingerprint !== fingerprint) {
    const saved = node.pendingGenerationSubmissions?.find(item => item.fingerprint === fingerprint && item.body);
    pending = saved?.body ? { fingerprint, body: saved.body } : { fingerprint, body: { submissionKey: newSubmissionKey(), prompt: node.prompt.trim(), negativePrompt: node.negativePrompt || '', channels, refs, source: 'canvas', meta: { canvasId, promptNodeId: node.id, canvasBatchLayout: reserveCanvasBatchLayout(node, channels) } } };
    pendingBatchRequests.set(node.id, pending);
  }
  const pendingKey = pending.body.submissionKey;
  if (!node.pendingGenerationSubmissions?.some(item => item.submissionKey === pendingKey)) {
    const layout = (pending.body.meta as Record<string, unknown>).canvasBatchLayout as Omit<import('@/types').CanvasBatchLayout, 'batchId'>;
    node.pendingGenerationSubmissions = [...(node.pendingGenerationSubmissions || []), { submissionKey: String(pendingKey), fingerprint, layout, body: JSON.parse(JSON.stringify(pending.body)), createdAt: new Date().toISOString() }];
  }
  submittingNodes.value = new Set([...submittingNodes.value, node.id]);
  try {
    scheduleSave();
    await flushCanvasSave();
    const result = await post<{ item: GenerationBatch; reused: boolean }>('/api/task-batches', pending.body);
    if (pendingBatchRequests.get(node.id)?.body.submissionKey === pendingKey) pendingBatchRequests.delete(node.id);
    await attachBatch(result.item);
    msg.success(`${result.reused ? '已恢复' : '已提交'} ${channels.length} 个渠道任务，可继续编辑或生成其他批次`);
  } catch (err: any) {
    msg.error(err.message || '提交失败，可重试恢复原批次');
  } finally {
    const next = new Set(submittingNodes.value); next.delete(node.id); submittingNodes.value = next;
  }
}

function openNodeDetail(id: number) {
  detailId.value = id;
  detailVisible.value = true;
}

watch(() => studio.tasks, tasks => {
  if (!canvasActive || !loadedCanvasId) return;
  let changed = false;
  for (const batch of Object.values(batchRecords.value)) {
    if (batch.input.meta?.canvasId !== loadedCanvasId) continue;
    const fresh = syncBatchTasks(batch, tasks);
    batchRecords.value[batch.id] = fresh;
    changed = applyBatch(fresh, false) || changed;
  }
  if (changed) commitHistory();
  for (const task of tasks) {
    if (task.meta?.canvasId !== loadedCanvasId || !task.meta.batchId || batchRecords.value[String(task.meta.batchId)]) continue;
    void fetchBatch(String(task.meta.batchId));
  }
}, { deep: true });

/* 首次进入或手动导入最近作品排布 */
function seedStarterBoard(force = false) {
  const samples = assetImages.value.slice(0, force ? 6 : 4);
  if (!samples.length) return;
  const createdImgs: CanvasNode[] = [];
  let maxRight = 0;
  let maxBottom = 0;
  samples.forEach((img, idx) => {
    const ratio = img.width && img.height ? img.width / img.height : 1;
    const w = 210;
    const h = Math.max(125, Math.min(320, Math.round(w / ratio)));
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 60 + col * 234;
    const y = 86 + row * 336;
    const n: CanvasNode = {
      id: nid('img_'),
      type: 'image',
      x,
      y,
      w,
      h,
      z: maxZ() + 1 + idx,
      imageId: img.id,
      file: img.file,
      url: img.url,
      thumb: `${img.thumb}?w=512`,
      refKind: 'image',
      title: img.prompt ? img.prompt.slice(0, 24) : img.file,
      prompt: img.prompt,
      params: img.params ? JSON.parse(JSON.stringify(img.params)) : undefined,
      model: img.model,
    };
    nodes.value.push(n);
    createdImgs.push(n);
    maxRight = Math.max(maxRight, x + w);
    maxBottom = Math.max(maxBottom, y + h);
  });

  groups.value.push({
    id: nid('grp_'),
    title: '参考素材组 · 框选多张或拖右侧圆点连线生图',
    x: 36,
    y: 40,
    w: maxRight - 36 + 26,
    h: maxBottom - 40 + 26,
    color: '#6366f1',
  });

  if (!force) {
    addPromptNode(createdImgs.slice(0, 2), { x: maxRight + 110, y: 120 });
    addNoteNode(
      { x: maxRight + 230, y: 450 },
      '画布玩法：\n• 拖图片右侧圆点 → 连到节点，或松开在空白处新建节点\n• 点击连线 → 拖两端改接节点、拖中点调弧度、切换线型或删除\n• 框选多张图 → 底部一键参考生图或编组\n• 滚轮缩放 / 空格拖拽平移 / 双击看大图',
    );
  }
  selectedIds.value = new Set();
  resetHistory();
  nextTick(() => {
    fitView();
    scheduleSave();
  });
}

/* 画布持久化 */
let saveTimer: any = null;
let pendingCanvasSave: { id: string; data: CanvasData } | null = null;
let canvasDataVersion = 0;
const canvasSaveChains = new Map<string, Promise<void>>();
function persistCanvasSnapshot(canvasId: string, data: CanvasData) {
  const version = canvasDataVersion;
  const snapshot = JSON.parse(JSON.stringify(data)) as CanvasData;
  const previous = canvasSaveChains.get(canvasId) || Promise.resolve();
  const promise = previous.catch(() => {}).then(async () => { if (version !== canvasDataVersion) return; await put(`/api/canvases/${encodeURIComponent(canvasId)}`, { data: snapshot }); });
  canvasSaveChains.set(canvasId, promise);
  const cleanup = () => { if (canvasSaveChains.get(canvasId) === promise) canvasSaveChains.delete(canvasId); };
  void promise.then(cleanup, cleanup);
  return promise;
}
async function flushCanvasSave() {
  clearTimeout(saveTimer);
  const pending = pendingCanvasSave; pendingCanvasSave = null;
  if (!pending) return;
  try { await persistCanvasSnapshot(pending.id, pending.data); }
  finally { saving.value = Boolean(pendingCanvasSave || canvasSaveChains.size); }
}
function scheduleSave() {
  if (!loadedCanvasId || canvasDirtyWhileAway || canvasReloading) return;
  saving.value = true;
  clearTimeout(saveTimer);
  pendingCanvasSave = { id: loadedCanvasId, data: JSON.parse(JSON.stringify(currentCanvasData())) as CanvasData };
  saveTimer = setTimeout(() => { void flushCanvasSave().catch(error => msg.error(error.message || '画布保存失败，请稍后重试')); }, 420);
}

function debouncedLoadAssets() {
  clearTimeout(assetSearchTimer);
  assetSearchTimer = setTimeout(() => reloadAssets(), 200);
}

function toggleAssetFav() {
  assetFavOnly.value = !assetFavOnly.value;
  reloadAssets();
}

function onAssetScroll() {
  const el = assetScrollRef.value;
  // 翻页模式下不随滚动自动追加，交给底部分页器控制
  if (!el || assetPagerMode.value !== 'more' || !assetHasMore.value || assetLoadingMore.value) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
    loadMoreAssets();
  }
}

watch([assetPagerPage, assetPagerMode], () => {
  if (assetPagerMode.value !== 'pages') return;
  assetScrollRef.value?.scrollTo({ top: 0 });
});

async function loadCanvasList() {
  const r = await get('/api/canvases');
  canvases.value = r.items || [];
  if (!canvases.value.length) {
    const created = await post('/api/canvases', { name: '主画布' });
    canvases.value = [created.item];
  }
  if (!activeCanvasId.value || !canvases.value.some((c) => c.id === activeCanvasId.value)) {
    await switchCanvas(canvases.value[0].id);
  }
}

async function switchCanvas(id: string) {
  const seq = ++canvasLoadSeq;
  showChannelEditor.value = false; showBatchTasks.value = false;
  try { await flushCanvasSave(); } catch (error: any) { if (seq === canvasLoadSeq) activeCanvasId.value = loadedCanvasId; msg.error(error.message || '切换前保存失败，请稍后重试'); return; }
  activeCanvasId.value = id;
  const r = await get(`/api/canvases/${id}`);
  if (seq !== canvasLoadSeq || activeCanvasId.value !== id) return;
  loadedCanvasId = id;
  const d: CanvasData = r.item?.data || { viewport: { x: 80, y: 80, zoom: 1 }, nodes: [], groups: [], edges: [], edgeMeta: {} };
  viewport.value = d.viewport || { x: 80, y: 80, zoom: 1 };
  nodes.value = d.nodes || [];
  for (const node of nodes.value.filter(item => item.type === 'prompt' && item.modelId && item.modelId.split('::').length < 3)) {
    const channel = channelFromEntry(node.modelId || '', studio.models, studio.providers);
    if (channel.endpointId) node.modelId = `${channel.modelId}::${channel.providerId}::${channel.endpointId}`;
  }
  groups.value = d.groups || [];
  edges.value = d.edges || [];
  edgeMeta.value = d.edgeMeta && typeof d.edgeMeta === 'object' ? d.edgeMeta : {};
  selectedIds.value = new Set();
  selectedGroupId.value = null;
  selectedEdgeId.value = null;
  closeWireDropMenu();
  resetHistory();

  void recoverCanvasBatches(id);

  if (id === 'canvas_default' && !nodes.value.length && !groups.value.length) {
    seedStarterBoard(false);
    return;
  }

  // 防呆兜底：如果已保存的视口导致所有节点都在屏幕之外或缩放过小，自动居中适应视野
  nextTick(() => {
    const rect = stageRef.value?.getBoundingClientRect();
    if (!rect || !nodes.value.length) return;
    const anyVisible = nodes.value.some((n) => {
      const sx = n.x * viewport.value.zoom + viewport.value.x;
      const sy = n.y * viewport.value.zoom + viewport.value.y;
      const sw = n.w * viewport.value.zoom;
      const sh = nodeHeight(n) * viewport.value.zoom;
      return sx + sw > 40 && sx < rect.width - 40 && sy + sh > 60 && sy < rect.height - 40;
    });
    if (!anyVisible || viewport.value.zoom < 0.35) {
      fitView();
    }
  });
}

async function createNewCanvas() {
  const r = await post('/api/canvases', { name: `画布 ${canvases.value.length + 1}` });
  await loadCanvasList();
  await switchCanvas(r.item.id);
  msg.success('已新建画布');
}

function renameCanvas() {
  const cur = canvases.value.find((c) => c.id === activeCanvasId.value);
  if (!cur) return;
  renameDraft.value = cur.name;
  showRenameModal.value = true;
}

async function confirmRenameCanvas() {
  const name = renameDraft.value.trim();
  if (!name || !activeCanvasId.value) return;
  await put(`/api/canvases/${activeCanvasId.value}`, { name });
  showRenameModal.value = false;
  await loadCanvasList();
  msg.success('画布已重命名');
}

function deleteCurrentCanvas() {
  dialog.warning({
    title: '删除当前画布？',
    content: '画布布局将被删除（不会删除本地 out/ 里的原图）。',
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await del(`/api/canvases/${activeCanvasId.value}`);
      clearTimeout(saveTimer); pendingCanvasSave = null; loadedCanvasId = '';
      activeCanvasId.value = '';
      await loadCanvasList();
    },
  });
}

function absorbPendingImages() {
  const pending = studio.consumeCanvasImages();
  if (pending.length) {
    addImageNodes(pending, undefined, true);
    msg.success(`已将 ${pending.length} 张图片放入画布`);
  }
}

let offImg: (() => void) | null = null;
let offDataImport: (() => void) | null = null;

async function reloadImportedCanvas() {
  if (canvasReloading) return canvasReloading;
  canvasReloading = (async () => {
    try {
      while (canvasDirtyWhileAway && canvasActive) {
        canvasDirtyWhileAway = false;
        await loadCanvasList();
        if (activeCanvasId.value) await switchCanvas(activeCanvasId.value);
      }
    } catch (error: any) {
      canvasDirtyWhileAway = true;
      msg.error(error.message || '导入后刷新画布失败，请重新进入画布或刷新页面');
    } finally {
      canvasReloading = null;
    }
  })();
  return canvasReloading;
}

onMounted(async () => {
  offDataImport = studio.onDataImported((type) => {
    if (type !== 'images' && type !== 'canvases') return;
    clearTimeout(saveTimer);
    canvasDataVersion += 1;
    pendingCanvasSave = null;
    saving.value = false;
    canvasLoadSeq += 1;
    canvasDirtyWhileAway = true;
    assetsDirtyWhileAway = true;
    if (canvasActive) {
      reloadImportedCanvas();
      reloadAssets();
      assetsDirtyWhileAway = false;
    }
  });
  await reloadAssets();
  await loadCanvasList();
  absorbPendingImages();
  offImg = studio.onImagesCreated(async ({ taskId, meta }) => {
    if (canvasActive) reloadAssets();
    else assetsDirtyWhileAway = true;
    if (!canvasActive || !meta?.promptNodeId || meta.canvasId !== loadedCanvasId) return;
    if (meta.batchId) { await fetchBatch(String(meta.batchId)); return; }
    const pnode = nodeById(meta.promptNodeId); if (!pnode) return;
    try { const result = await get<{ item: TaskItem }>(`/api/tasks/${encodeURIComponent(taskId)}`); if (meta.canvasId === loadedCanvasId && nodeById(pnode.id)) await attachBatch(legacyCanvasBatch(loadedCanvasId, pnode, result.item)); } catch { /* Keep the original gallery result even when task history was cleared. */ }
  });
});

onActivated(async () => {
  canvasActive = true;
  if (canvasDirtyWhileAway) await reloadImportedCanvas();
  if (!canvasActive || canvasDirtyWhileAway) return;
  absorbPendingImages();
  await recoverCanvasBatches(loadedCanvasId);
  if (assetsDirtyWhileAway) {
    assetsDirtyWhileAway = false;
    reloadAssets();
  }
});

onDeactivated(() => {
  canvasActive = false;
  void flushCanvasSave().catch(() => {});
});

onUnmounted(() => {
  offImg?.();
  offDataImport?.();
  void flushCanvasSave().catch(() => {});
  clearTimeout(assetSearchTimer);
});
</script>

<style scoped>
.canvas-shell {
  width: 100%;
  height: 100%;
  display: flex;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

/* 左侧素材面板 */
.asset-drawer {
  width: 224px;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 10px;
  gap: 8px;
  min-height: 0;
  overflow: hidden;
}

.asset-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.asset-head-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  font-size: 14px;
}

.asset-search {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.fav-mini {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.fav-mini.on {
  color: #f59e0b;
  border-color: #f59e0b;
}

.asset-tip {
  font-size: 11px;
  flex-shrink: 0;
}

.asset-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}

.asset-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}

.asset-tile {
  position: relative;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: 92px 92px;
  transition: transform 0.14s ease, border-color 0.14s ease;
}

.asset-pager {
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
  border-top: 1px solid var(--pc-border);
  margin-top: 8px;
}

.asset-tile:hover {
  transform: scale(1.03);
  border-color: var(--pc-primary);
}

.asset-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.asset-add-tag {
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: rgba(var(--pc-primary-rgb), 0.9);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.asset-tile:hover .asset-add-tag {
  opacity: 1;
}

/* 右侧画布 */
.canvas-root {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  outline: none;
  user-select: none;
}

.canvas-topbar {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  flex-wrap: wrap;
}

.tb-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tb-sep {
  width: 1px;
  height: 16px;
  background: var(--pc-border-strong);
  margin: 0 4px;
}

.save-ind {
  font-size: 11px;
  margin-left: 2px;
}

.zoom-txt {
  font-size: 12px;
  min-width: 40px;
  text-align: center;
  cursor: pointer;
}

.canvas-stage {
  position: relative;
  width: 100%;
  height: 100%;
  cursor: default;
  overflow: hidden;
  background-color: var(--pc-stage);
}

.canvas-stage.panning { cursor: grab; }
.canvas-stage.panning:active { cursor: grabbing; }

.canvas-world {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  /* 不加常驻 will-change: transform，避免 Chromium 在放大时把节点锁定在 1x 位图拉伸变糊 */
}

.edges-svg {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  z-index: 2;
}

.edges-overlay-svg {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  pointer-events: none;
  z-index: 9990;
}

.guides-svg {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  pointer-events: none;
  z-index: 9999;
}

@keyframes edgeFlow {
  to {
    stroke-dashoffset: -28;
  }
}

.edge-flowing {
  animation: edgeFlow 0.85s linear infinite;
  filter: drop-shadow(0 0 4px rgba(6, 182, 212, 0.55));
}

.edge-selected-glow {
  filter: drop-shadow(0 0 6px rgba(6, 182, 212, 0.55));
}

.edge-group:hover path:last-child {
  filter: drop-shadow(0 0 4px rgba(6, 182, 212, 0.45));
}

.edge-handle {
  pointer-events: all;
  cursor: grab;
}

.edge-handle:active {
  cursor: grabbing;
}

.edge-handle-ring {
  fill: var(--pc-bg-elevated);
  stroke: var(--pc-accent);
  stroke-width: 2.5;
  transition: transform 0.12s ease, fill 0.12s ease;
}

.edge-handle-ring.from {
  stroke: var(--pc-primary);
}

.edge-handle-core {
  fill: var(--pc-accent);
  pointer-events: none;
}

.edge-end-handle:hover .edge-handle-ring {
  fill: var(--pc-accent);
}

.edge-end-handle:hover .edge-handle-ring.from {
  fill: var(--pc-primary);
}

.edge-end-handle:hover .edge-handle-core {
  fill: #fff;
}

.edge-bend-handle {
  cursor: move;
}

.edge-bend-diamond {
  fill: var(--pc-bg-elevated);
  stroke: var(--pc-accent);
  stroke-width: 2.2;
  transition: fill 0.12s ease, stroke 0.12s ease;
}

.edge-bend-handle.bent .edge-bend-diamond,
.edge-bend-handle:hover .edge-bend-diamond {
  fill: var(--pc-accent);
  stroke: #fff;
}

.cv-group {
  position: absolute;
  border: 2px dashed;
  border-radius: 14px;
  z-index: 0;
}

.cv-group.selected {
  box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.25);
}

.group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 12px 12px 0 0;
  cursor: move;
}

.group-title-input {
  border: none;
  background: transparent;
  color: var(--pc-text);
  font-size: 13px;
  font-weight: 700;
  outline: none;
  width: 68%;
}

.group-tools, .note-dots {
  display: flex;
  align-items: center;
  gap: 4px;
}

.g-dot {
  width: 11px;
  height: 11px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  cursor: pointer;
  padding: 0;
}

.g-del {
  border: none;
  background: transparent;
  color: var(--pc-text-2);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;
}

.g-del:hover { color: #fb7185; }

.cv-node {
  position: absolute;
  cursor: move;
}

.cv-node.locked {
  cursor: default;
}

.node-lock-badge {
  position: absolute;
  top: -8px;
  right: -8px;
  z-index: 15;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 1.5px solid var(--pc-bg-elevated);
  background: #f59e0b;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.35);
}

@keyframes genGlow {
  0%, 100% {
    box-shadow: 0 0 0 1.5px rgba(6, 182, 212, 0.55), 0 0 22px -4px rgba(6, 182, 212, 0.45), var(--pc-shadow);
  }
  50% {
    box-shadow: 0 0 0 2.5px rgba(var(--pc-primary-rgb), 0.78), 0 0 32px -2px rgba(var(--pc-primary-rgb), 0.55), var(--pc-shadow);
  }
}

.cv-node.is-generating .prompt-node {
  border-color: var(--pc-accent);
  animation: genGlow 1.8s ease-in-out infinite;
}

.port-gen-out {
  opacity: 0.82;
}

.cv-node.is-generating .port-gen-out {
  background: var(--pc-accent);
  opacity: 1;
}

.cv-node.selected {
  outline: 2.5px solid var(--pc-primary);
  outline-offset: 2px;
  border-radius: 12px;
}

.cv-node.related {
  outline: 2px dashed var(--pc-accent);
  outline-offset: 2px;
  border-radius: 12px;
}

.cv-node.wire-target {
  outline: 2px dashed rgba(6, 182, 212, 0.65);
  outline-offset: 3px;
  border-radius: 12px;
}

.cv-node.wire-target-hover {
  outline: 2.5px solid var(--pc-accent);
  outline-offset: 4px;
  border-radius: 12px;
  box-shadow: 0 0 0 5px rgba(6, 182, 212, 0.22);
}

/* 连线端口圆点 */
.port {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--pc-primary);
  border: 2.5px solid var(--pc-bg-elevated);
  cursor: crosshair;
  z-index: 10;
  transition: transform 0.14s ease, background 0.14s ease, opacity 0.14s ease;
}

.port-subtle {
  opacity: 0.35;
}

.cv-node:hover .port-subtle,
.cv-node.selected .port-subtle,
.cv-node.wire-target .port-subtle,
.cv-node.wire-target-hover .port-subtle {
  opacity: 1;
}

.port:hover {
  transform: translateY(-50%) scale(1.35);
  background: var(--pc-accent);
  opacity: 1;
}

.port-out { right: -7px; }
.port-in { left: -7px; background: var(--pc-accent); }

.img-node-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--pc-border-strong);
  background: var(--pc-bg-elevated);
  box-shadow: 0 12px 28px -12px rgba(0, 0, 0, 0.45);
}

.img-node-wrap img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.img-node-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 6px 8px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.8));
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.img-node-wrap:hover .img-node-bar,
.cv-node.selected .img-node-bar {
  opacity: 1;
}

.img-node-title {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.img-node-ops {
  display: flex;
  gap: 4px;
}

.img-node-ops button {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: none;
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.img-node-ops button:hover {
  background: var(--pc-primary);
}

.sel-index {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--pc-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.note-node {
  width: 100%;
  height: 100%;
  border-radius: 12px;
  border: 1px solid var(--pc-border-strong);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 24px -10px rgba(0, 0, 0, 0.3);
}

.note-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  border-bottom: 1px solid var(--pc-border);
}

.note-textarea {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--pc-text);
  padding: 10px;
  resize: none;
  outline: none;
  font-size: 13px;
  line-height: 1.55;
  font-family: inherit;
}

.prompt-node {
  width: 100%;
  height: 100%;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
  background: var(--pc-bg-elevated);
  border: 1px solid var(--pc-border-strong);
  border-radius: var(--pc-radius);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), var(--pc-shadow);
}

.pn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
  flex-shrink: 0;
}

.pn-head-ops {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.pn-tpl-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}

.pn-tpl-btn:hover {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.1);
}

.pn-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: default;
}

.pn-row {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.pn-resolution-row {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.pn-resolution-row label {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.pn-resolution-row label > span {
  font-size: 11px;
  white-space: nowrap;
  color: var(--pc-text-3);
}

.pn-resolution-row .n-select,
.pn-resolution-row .n-input-number {
  flex: 1;
  min-width: 0;
}

.pn-prompt-area {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 84px;
  width: 100%;
}

.pn-textarea {
  flex: 1;
  min-height: 84px;
  width: 100%;
  resize: none;
  border-radius: 8px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text);
  padding: 8px 10px 34px;
  font-size: 13px;
  line-height: 1.5;
  font-family: inherit;
  outline: none;
  transition: border-color 0.15s ease;
}

.pn-inspire-btn {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid rgba(var(--pc-primary-rgb), 0.35);
  background: rgba(var(--pc-primary-rgb), 0.14);
  color: var(--pc-primary);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.pn-inspire-btn:hover:not(:disabled) {
  background: rgba(var(--pc-primary-rgb), 0.24);
  border-color: var(--pc-primary);
}

.pn-inspire-btn:disabled {
  opacity: 0.68;
  cursor: default;
}

.pn-inspire-btn.is-busy svg {
  animation: pn-inspire-spin 1.1s linear infinite;
}

@keyframes pn-inspire-spin {
  to { transform: rotate(360deg); }
}

.pn-textarea:focus {
  border-color: var(--pc-primary);
}

.pn-textarea::placeholder {
  color: var(--pc-text-3);
}

.pn-refs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
  max-height: 88px;
  overflow-y: auto;
}

.pn-ref-mini {
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--pc-border);
}

.pn-ref-mini img { width: 100%; height: 100%; object-fit: cover; }

.pn-ref-mini button {
  position: absolute;
  top: 0;
  right: 0;
  border: none;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  width: 15px;
  height: 15px;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.pn-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-shrink: 0;
  padding-right: 14px;
}

.pn-status {
  font-size: 12px;
  color: var(--pc-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pn-batch-open { background: none; border: 0; padding: 0; color: var(--pc-primary); cursor: pointer; font: inherit; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.pn-channel-summary { flex-shrink: 0; }
.canvas-modal-actions { display: flex; justify-content: flex-end; margin-top: 18px; }
.canvas-batch-card { border: 1px solid var(--pc-border); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
.canvas-batch-head { display: flex; justify-content: space-between; gap: 12px; align-items: center; font-size: 13px; margin-bottom: 10px; }
.canvas-batch-channel { padding: 10px 0; border-top: 1px solid var(--pc-border); font-size: 12px; }
.canvas-batch-error { color: var(--pc-danger, #d64e5a); margin: 8px 0; overflow-wrap: anywhere; }
.canvas-batch-warning { color: #d97706; background: rgba(245, 158, 11, 0.14); border-radius: 7px; padding: 7px 10px; margin: 8px 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.canvas-retry-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.canvas-retry-row :deep(.n-select) { width: min(360px, 100%); }

.resize-handle {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  border-right: 2.5px solid var(--pc-text-3);
  border-bottom: 2.5px solid var(--pc-text-3);
  border-radius: 0 0 6px 0;
  opacity: 0.5;
  z-index: 12;
  transition: opacity 0.14s ease, border-color 0.14s ease;
}

/* 扩大实际拖拽热区，小缩放下也容易精准点中 */
.resize-handle::before {
  content: '';
  position: absolute;
  inset: -6px;
}

.cv-node:hover .resize-handle,
.cv-node.selected .resize-handle,
.cv-group:hover .resize-handle,
.cv-group.selected .resize-handle {
  opacity: 0.9;
}

.resize-handle:hover {
  opacity: 1 !important;
  border-color: var(--pc-primary);
}

.resize-dim-pill {
  position: absolute;
  right: 20px;
  bottom: -24px;
  z-index: 20;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--pc-primary);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}

.marquee-box {
  position: absolute;
  border: 1.5px solid var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.14);
  pointer-events: none;
  z-index: 30;
}

/* 小地图 */
.minimap {
  position: absolute;
  right: 14px;
  bottom: 14px;
  width: 184px;
  height: 120px;
  z-index: 22;
  padding: 6px;
  cursor: pointer;
  overflow: hidden;
}

.minimap-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.selection-dock {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  z-index: 26;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  padding: 8px 12px;
}

.sel-count {
  font-size: 13px;
  font-weight: 700;
  color: var(--pc-primary);
  padding-right: 4px;
}

.edge-dock-route {
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-text);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edge-dock-tip {
  font-size: 11px;
  white-space: nowrap;
}

/* 选中连线的浮空快捷条 */
.edge-floating-bar {
  position: absolute;
  transform: translate(-50%, -100%);
  z-index: 32;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 5px;
  border-radius: 10px;
  white-space: nowrap;
}

.efb-btn {
  border: none;
  background: transparent;
  color: var(--pc-text-2);
  font-size: 11px;
  font-weight: 600;
  height: 24px;
  padding: 0 7px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}

.efb-btn.icon-only {
  width: 24px;
  padding: 0;
}

.efb-btn:hover {
  background: var(--pc-surface-2);
  color: var(--pc-text);
}

.efb-btn.active {
  background: rgba(var(--pc-primary-rgb), 0.18);
  color: var(--pc-primary);
}

.efb-btn.danger:hover {
  background: rgba(244, 63, 94, 0.16);
  color: #fb7185;
}

.efb-sep {
  width: 1px;
  height: 14px;
  background: var(--pc-border-strong);
  margin: 0 2px;
}

/* 拖线松开的新建节点选择弹窗 */
.wire-drop-menu {
  position: absolute;
  z-index: 36;
  width: 268px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-radius: 13px;
  border-color: var(--pc-border-strong);
}

.wdm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 4px 4px;
  border-bottom: 1px solid var(--pc-border);
}

.wdm-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  color: var(--pc-text);
  min-width: 0;
}

.wdm-title span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wdm-close {
  border: none;
  background: transparent;
  color: var(--pc-text-3);
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.wdm-close:hover {
  background: var(--pc-surface-2);
  color: var(--pc-text);
}

.wdm-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.wdm-item {
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  color: var(--pc-text);
  border-radius: 9px;
  padding: 7px 8px;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.wdm-item.active,
.wdm-item:hover {
  background: var(--pc-surface-2);
  border-color: var(--pc-border-strong);
}

.wdm-item.tone-danger.active,
.wdm-item.tone-danger:hover {
  background: rgba(244, 63, 94, 0.12);
  border-color: rgba(244, 63, 94, 0.35);
}

.wdm-icon {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.wdm-icon.tone-primary {
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
}

.wdm-icon.tone-accent {
  background: rgba(6, 182, 212, 0.16);
  color: var(--pc-accent);
}

.wdm-icon.tone-amber {
  background: rgba(245, 158, 11, 0.16);
  color: #f59e0b;
}

.wdm-icon.tone-emerald {
  background: rgba(16, 185, 129, 0.16);
  color: #10b981;
}

.wdm-icon.tone-danger {
  background: rgba(244, 63, 94, 0.16);
  color: #fb7185;
}

.wdm-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.wdm-label-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.2;
}

.wdm-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(var(--pc-primary-rgb), 0.18);
  color: var(--pc-primary);
}

.wdm-desc {
  font-size: 11px;
  color: var(--pc-text-3);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wdm-foot {
  font-size: 10.5px;
  padding: 2px 4px 0;
  border-top: 1px solid var(--pc-border);
  text-align: center;
}

.help-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 16px;
  font-size: 13px;
}

.tpl-modal-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tpl-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tpl-cats {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tpl-cat-pill {
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}

.tpl-cat-pill.active,
.tpl-cat-pill:hover {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.14);
  color: var(--pc-primary);
}

.tpl-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 440px;
  overflow-y: auto;
  padding-right: 4px;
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
  transition: border-color 0.14s ease;
}

.tpl-card:hover {
  border-color: var(--pc-primary);
}

.tpl-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.tpl-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tpl-empty {
  padding: 36px 0;
  text-align: center;
  font-size: 13px;
}

.tpl-preview-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow-y: auto;
}
</style>
