<template>
  <div class="canvas-shell">
    <!-- 左侧本地素材面板（独立滚动作、点击或拖拽放到画布） -->
    <aside v-if="showAssets" class="asset-drawer glass-panel">
      <div class="asset-head">
        <div class="asset-head-title">
          <Images :size="15" style="color:var(--pc-primary)" />
          <span>本地素材</span>
          <span class="muted-3" style="font-size: 11px; font-weight:400">{{ filteredAssets.length }}</span>
        </div>
        <n-button size="tiny" quaternary title="收起素材栏" @click="showAssets = false">
          <PanelLeftClose :size="15" />
        </n-button>
      </div>

      <div class="asset-search">
        <n-input v-model:value="assetSearch" size="tiny" clearable placeholder="搜索图片或提示词…" />
        <button class="fav-mini" :class="{ on: assetFavOnly }" title="仅看收藏" @click="assetFavOnly = !assetFavOnly">
          <Heart :size="13" :fill="assetFavOnly ? 'currentColor' : 'none'" />
        </button>
      </div>

      <div class="asset-tip muted-3">单击添加到画布中心，或直接拖拽放置</div>

      <div class="asset-scroll">
        <div class="asset-grid">
          <div
            v-for="img in filteredAssets.slice(0, 120)"
            :key="img.id"
            class="asset-tile"
            draggable="true"
            :title="img.prompt || img.file"
            @dragstart="onAssetDragStart(img, $event)"
            @click="addImageNodes([img], undefined, true)"
          >
            <img :src="`${img.thumb}?w=256`" loading="lazy" :alt="img.file" />
            <span class="asset-add-tag">+</span>
          </div>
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
          <n-button size="small" secondary @click="uploadRef?.click()">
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
          <!-- 连线层（支持点击断开 & 选中高亮上下游 & 生图流动动效 & 拖拽实时预览线） -->
          <svg class="edges-svg">
            <g v-for="e in computedEdges" :key="e.id" class="edge-group" @click.stop="removeEdge(e)">
              <path :d="e.d" fill="none" stroke="transparent" stroke-width="14" style="cursor:pointer; pointer-events:stroke" />
              <path
                :d="e.d"
                fill="none"
                :class="{ 'edge-flowing': e.flowing }"
                :stroke="e.flowing || e.highlighted ? 'var(--pc-accent)' : 'var(--pc-primary)'"
                :stroke-width="e.flowing ? 3 : e.highlighted ? 3 : 2"
                :stroke-dasharray="e.flowing ? '8 6' : e.isRef ? '6 4' : 'none'"
                :opacity="e.flowing ? 0.96 : selectedIds.size ? (e.highlighted ? 1 : 0.28) : 0.72"
              />
            </g>
            <!-- 正在拖拽建立的连线预览 -->
            <path
              v-if="wiringPreviewPath"
              :d="wiringPreviewPath"
              fill="none"
              stroke="var(--pc-accent)"
              stroke-width="2.5"
              stroke-dasharray="5 4"
            />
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
            v-for="node in sortedNodes"
            :key="node.id"
            class="cv-node"
            :class="[
              `type-${node.type}`,
              {
                selected: selectedIds.has(node.id),
                related: !selectedIds.has(node.id) && relatedNodeIds.has(node.id),
                'wire-target': wiring && node.type === 'prompt',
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
              <!-- 右侧输出连线端口：拖到任意生图节点即可设为参考图 -->
              <div
                class="port port-out"
                title="拖拽连线到「生图节点」作为参考图"
                @pointerdown.stop="startWire(node, $event)"
              />
              <span v-if="resizingNodeId === node.id" class="resize-dim-pill mono">{{ node.w }} × {{ nodeHeight(node) }}</span>
              <div v-if="!node.locked" class="resize-handle" title="拖拽缩放（按住 Shift 自由比例）" @pointerdown.stop="onNodeResizeDown(node, $event)" />
            </template>

            <!-- 备注/文本节点 -->
            <template v-else-if="node.type === 'note'">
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
              <!-- 左侧输入端口（接收参考图连线） -->
              <div class="port port-in" title="接收参考图连线" @pointerup.stop="finishWireOn(node)" />
              <div class="port-gen-out" title="生成结果自动落在此侧" />
              <div class="prompt-node" @pointerup="wiring && finishWireOn(node)">
                <div class="pn-head">
                  <div style="display:flex; align-items:center; gap:6px; min-width:0">
                    <Sparkles :size="14" style="color:var(--pc-primary); flex-shrink:0" />
                    <b>生图节点</b>
                    <span v-if="node.refNodeIds?.length" class="pill-tag">{{ node.refNodeIds.length }} 参考图</span>
                  </div>
                  <div class="pn-head-ops" @pointerdown.stop>
                    <button type="button" class="pn-tpl-btn" title="从提示词模板填入" @click="openTemplatePicker(node)">
                      <BookMarked :size="12" />
                      <span>模板</span>
                    </button>
                    <button class="g-del" @click="deleteNodes([node.id])">×</button>
                  </div>
                </div>
                <div class="pn-body" @pointerdown.stop="bringToFront(node)">
                  <div class="pn-row">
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
                      v-model:value="node.size"
                      size="tiny"
                      :options="sizesForEntry(node.modelId)"
                      placeholder="尺寸"
                      style="width: 102px; flex-shrink: 0"
                      @update:value="commitHistory()"
                    />
                  </div>
                  <textarea
                    v-model="node.prompt"
                    class="pn-textarea"
                    placeholder="输入提示词（Ctrl+Enter 生成），可从图片右侧圆点拖线连入参考图，右下角可拖拽调整节点大小…"
                    @keydown.ctrl.enter.prevent="generateFromNode(node)"
                    @keydown.meta.enter.prevent="generateFromNode(node)"
                    @change="commitHistory()"
                  />
                  <div v-if="node.refNodeIds?.length" class="pn-refs">
                    <div v-for="rid in node.refNodeIds" :key="rid" class="pn-ref-mini">
                      <img v-if="nodeById(rid)?.url" :src="nodeById(rid)?.thumb || nodeById(rid)?.url" />
                      <button title="断开参考图" @click="unlinkRef(node, rid)">×</button>
                    </div>
                  </div>
                  <div class="pn-foot">
                    <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1">
                      <n-select
                        v-if="(modelFromEntry(node.modelId)?.caps.maxCount || 1) > 1"
                        :value="nodeBatchCount(node)"
                        size="tiny"
                        style="width: 64px; flex-shrink:0"
                        :options="[1, 2, 3, 4].slice(0, modelFromEntry(node.modelId)?.caps.maxCount || 1).map((n) => ({ label: `${n}张`, value: n }))"
                        @update:value="(v: number) => setNodeBatchCount(node, v)"
                      />
                      <span v-if="taskForNode(node)" class="pn-status">{{ taskStatusHint(taskForNode(node)!) }}</span>
                      <span v-else class="muted-3" style="font-size: 11px; white-space:nowrap">自动存本地 out/</span>
                    </div>
                    <n-button
                      size="tiny"
                      type="primary"
                      :loading="taskForNode(node)?.status === 'running' || taskForNode(node)?.status === 'queued'"
                      @click="generateFromNode(node)"
                    >
                      <template #icon><Sparkles :size="12" /></template>生成
                    </n-button>
                  </div>
                </div>
              </div>
              <span v-if="resizingNodeId === node.id" class="resize-dim-pill mono">{{ node.w }} × {{ nodeHeight(node) }}</span>
              <div v-if="!node.locked" class="resize-handle" title="拖拽调整生图节点大小" @pointerdown.stop="onNodeResizeDown(node, $event)" />
            </template>
          </div>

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

      <!-- 底部选中浮动操作栏 -->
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
          <b>拖拽图片右侧圆点</b><span>连线到「生图节点」设为参考图</span>
          <b>点击连线</b><span>断开连接</span>
          <b>双击图片节点</b><span>全屏查看大图并左右切换</span>
          <b>Ctrl + Z / Ctrl + Shift + Z</b><span>撤销 / 重做</span>
          <b>Ctrl + A</b><span>全选节点</span>
          <b>Ctrl + C / Ctrl + V</b><span>复制粘贴节点 / 粘贴剪贴板图片</span>
          <b>F</b><span>缩放并居中适应全部内容</span>
          <b>Delete / Backspace</b><span>删除选中节点或分组</span>
        </div>
      </n-modal>
    </div>

    <ImageDetailModal
      v-model:show="detailVisible"
      :image-id="detailId"
      :image-ids="canvasImageIds"
      :items="canvasImageItems"
      @update:image-id="(id) => detailId = id"
      @deleted="loadAssets"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import {
  Plus, Pencil, Trash2, Images, Upload, Sparkles, StickyNote, FolderKanban,
  MousePointer2, Hand, ZoomIn, ZoomOut, Maximize2, Eye, X, Wand2, LayoutGrid, Copy,
  PanelLeftClose, PanelLeftOpen, Heart, Undo2, Redo2, Grid, Map as MapIcon,
  HelpCircle, MoreHorizontal, Lock, BookMarked,
} from 'lucide-vue-next';
import { get, post, put, patch, del, fileToDataUrl } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { CanvasData, CanvasEdge, CanvasGroup, CanvasNode, CanvasRecord, ImageItem, PromptTemplate, RefItem, TaskItem } from '@/types';
import ImageDetailModal from '@/components/ImageDetailModal.vue';

defineOptions({ name: 'CanvasView' });

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();

const GROUP_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6'];
const NOTE_COLORS = [
  { id: 'amber', dot: '#f59e0b', bg: 'linear-gradient(rgba(245, 158, 11, 0.20), rgba(245, 158, 11, 0.20)), var(--pc-bg-elevated)' },
  { id: 'indigo', dot: '#6366f1', bg: 'linear-gradient(rgba(99, 102, 241, 0.20), rgba(99, 102, 241, 0.20)), var(--pc-bg-elevated)' },
  { id: 'emerald', dot: '#10b981', bg: 'linear-gradient(rgba(16, 185, 129, 0.20), rgba(16, 185, 129, 0.20)), var(--pc-bg-elevated)' },
  { id: 'rose', dot: '#f43f5e', bg: 'linear-gradient(rgba(244, 63, 94, 0.20), rgba(244, 63, 94, 0.20)), var(--pc-bg-elevated)' },
];

// 左侧本地素材栏
const showAssets = ref(true);
const assetImages = ref<ImageItem[]>([]);
const assetSearch = ref('');
const assetFavOnly = ref(false);

const filteredAssets = computed(() => {
  const kw = assetSearch.value.trim().toLowerCase();
  return assetImages.value.filter((img) => {
    if (assetFavOnly.value && !img.favorite) return false;
    if (kw && !img.prompt.toLowerCase().includes(kw) && !img.file.toLowerCase().includes(kw)) return false;
    return true;
  });
});

// 画布核心状态
const stageRef = ref<HTMLElement | null>(null);
const uploadRef = ref<HTMLInputElement | null>(null);
const importRef = ref<HTMLInputElement | null>(null);
const canvases = ref<CanvasRecord[]>([]);
const activeCanvasId = ref('');
const saving = ref(false);

const viewport = ref({ x: 80, y: 80, zoom: 1 });
const nodes = ref<CanvasNode[]>([]);
const groups = ref<CanvasGroup[]>([]);
const edges = ref<CanvasEdge[]>([]);
const selectedIds = ref<Set<string>>(new Set());
const selectedGroupId = ref<string | null>(null);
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
const ctxMenu = ref<{ show: boolean; x: number; y: number; worldPos: { x: number; y: number }; nodeId: string | null }>({
  show: false,
  x: 0,
  y: 0,
  worldPos: { x: 0, y: 0 },
  nodeId: null,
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
  return JSON.stringify({ nodes: nodes.value, groups: groups.value, edges: edges.value });
}

function resetHistory() {
  history.value = [snapshot()];
  historyIdx.value = 0;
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
    selectedIds.value = new Set();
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
        selectedIds.value = new Set();
        commitHistory();
      },
    });
  } else if (key === 'delete') deleteCurrentCanvas();
}

function exportJson() {
  const cur = canvases.value.find((c) => c.id === activeCanvasId.value);
  const blob = new Blob([JSON.stringify({ name: cur?.name || 'canvas', viewport: viewport.value, nodes: nodes.value, groups: groups.value, edges: edges.value }, null, 2)], { type: 'application/json' });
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
    if (parsed.viewport) viewport.value = parsed.viewport;
    commitHistory();
    msg.success('画布导入成功');
  } catch {
    msg.error('JSON 文件格式不正确');
  } finally {
    if (importRef.value) importRef.value.value = '';
  }
}

const canvasOptions = computed(() => canvases.value.map((c) => ({ label: c.name, value: c.id })));
const sortedNodes = computed(() => [...nodes.value].sort((a, b) => a.z - b.z));
const selectedImageNodes = computed(() => nodes.value.filter((n) => selectedIds.value.has(n.id) && n.type === 'image'));
const canvasImageIds = computed(() => nodes.value.filter((n) => n.type === 'image' && n.imageId).map((n) => n.imageId!));
const canvasImageItems = computed<ImageItem[]>(() => {
  const byId = new Map(assetImages.value.map((i) => [i.id, i]));
  const res: ImageItem[] = [];
  for (const n of nodes.value) {
    if (n.type !== 'image' || !n.imageId) continue;
    const found = byId.get(n.imageId);
    if (found) res.push(found);
  }
  return res;
});

function nodeHeight(node: CanvasNode) {
  if (node.h && node.h > 0) return node.h;
  return node.type === 'prompt' ? 250 : 200;
}

function imageNodeSrc(node: CanvasNode) {
  // 节点在屏幕上放大展示时自动切高清原图，避免缩略图发糊
  if (node.url && node.w * viewport.value.zoom > 420) return node.url;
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
  ctxMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    worldPos: screenToWorld(e.clientX, e.clientY),
    nodeId: null,
  };
}

function onNodeContextMenu(node: CanvasNode, e: MouseEvent) {
  if (!selectedIds.value.has(node.id)) {
    selectedIds.value = new Set([node.id]);
  }
  ctxMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    worldPos: screenToWorld(e.clientX, e.clientY),
    nodeId: node.id,
  };
}

function onCtxMenuSelect(key: string) {
  const { worldPos, nodeId } = ctxMenu.value;
  ctxMenu.value.show = false;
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
  const res: any[] = [];
  for (const p of studio.providers) {
    if (!p.enabled) continue;
    const children: any[] = [];
    for (const m of studio.models) {
      if (!m.enabled) continue;
      if (!m.endpoints.some((e) => e.enabled && e.providerId === p.id)) continue;
      children.push({ label: m.name, value: `${m.id}::${p.id}` });
    }
    if (children.length) res.push({ type: 'group', label: p.name, key: p.id, children });
  }
  return res;
});

function defaultModelEntry() {
  return providerGroupedModelOptions.value[0]?.children?.[0]?.value || '';
}

function modelFromEntry(entry?: string) {
  const [mid] = (entry || '').split('::');
  return studio.models.find((m) => m.id === mid) || studio.models.find((m) => m.id === entry);
}

function sizesForEntry(entry?: string) {
  const m = modelFromEntry(entry);
  return (m?.caps.sizes || []).map((s) => ({ label: `${s.label} (${s.value})`, value: s.value }));
}

function onPromptNodeModelChange(node: CanvasNode) {
  const m = modelFromEntry(node.modelId);
  const sizes = m?.caps.sizes || [];
  if (sizes.length && !sizes.some((s) => s.value === node.size)) node.size = sizes[0].value;
  commitHistory();
}

function nodeBatchCount(node: CanvasNode) {
  return Number((node as any).batchCount) || 1;
}

function setNodeBatchCount(node: CanvasNode, n: number) {
  (node as any).batchCount = n;
  commitHistory();
}

function nodeById(id: string) { return nodes.value.find((n) => n.id === id); }
function maxZ() { return nodes.value.reduce((m, n) => Math.max(m, n.z || 1), 1); }
function nid(prefix = 'n_') { return prefix + Math.random().toString(36).slice(2, 10); }

/* 连线与上下游高亮 */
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

const computedEdges = computed(() => {
  const out: { id: string; from: string; to: string; isRef: boolean; d: string; highlighted: boolean; flowing: boolean }[] = [];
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
    const dx = Math.max(60, Math.abs(x2 - x1) * 0.45);
    const highlighted = selectedIds.value.has(e.from) || selectedIds.value.has(e.to);
    const flowing = (b.type === 'prompt' && isNodeGenerating(b)) || (a.type === 'prompt' && isNodeGenerating(a));
    out.push({ ...e, d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, highlighted, flowing });
  }
  return out;
});

function removeEdge(e: { id: string; from: string; to: string; isRef: boolean }) {
  if (e.isRef) {
    const target = nodeById(e.to);
    if (target?.refNodeIds) target.refNodeIds = target.refNodeIds.filter((id) => id !== e.from);
  } else {
    edges.value = edges.value.filter((x) => x.id !== e.id);
  }
  commitHistory();
  msg.info('已断开连线');
}

/* 拖拽端口连线 */
const wiring = ref<{ fromId: string; x1: number; y1: number; x2: number; y2: number } | null>(null);

const wiringPreviewPath = computed(() => {
  if (!wiring.value) return '';
  const { x1, y1, x2, y2 } = wiring.value;
  const dx = Math.max(50, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
});

function startWire(node: CanvasNode, e: PointerEvent) {
  const x1 = node.x + node.w;
  const y1 = node.y + node.h / 2;
  const pt = screenToWorld(e.clientX, e.clientY);
  wiring.value = { fromId: node.id, x1, y1, x2: pt.x, y2: pt.y };
  stageRef.value?.setPointerCapture(e.pointerId);
}

function finishWireOn(target: CanvasNode) {
  if (!wiring.value || target.type !== 'prompt') return;
  const list = target.refNodeIds || [];
  if (!list.includes(wiring.value.fromId)) {
    target.refNodeIds = [...list, wiring.value.fromId].slice(0, 6);
    commitHistory();
    msg.success('已连线为参考图');
  }
  wiring.value = null;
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
  | { kind: 'resize-group'; group: CanvasGroup; sx: number; sy: number; sw: number; sh: number; moved: boolean };

let drag: DragState = null;
const marquee = ref<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

function onStageDown(e: PointerEvent) {
  ctxMenu.value.show = false;
  stageRef.value?.focus();
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) {
    isPanning.value = true;
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: viewport.value.x, vy: viewport.value.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  selectedGroupId.value = null;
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
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) return onStageDown(e);
  if (e.button !== 0) return;
  selectedGroupId.value = null;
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
  if (e.button === 1 || toolMode.value === 'pan' || spaceHeld.value) return onStageDown(e);
  selectedGroupId.value = group.id;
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
  drag = { kind: 'resize-group', group, sx: e.clientX, sy: e.clientY, sw: group.w, sh: group.h, moved: false };
  stageRef.value?.setPointerCapture?.(e.pointerId);
}

function onStageMove(e: PointerEvent) {
  if (wiring.value) {
    const pt = screenToWorld(e.clientX, e.clientY);
    wiring.value.x2 = pt.x;
    wiring.value.y2 = pt.y;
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
    // 检测松手位置是否命中某个提示词生图节点
    const pt = screenToWorld(e.clientX, e.clientY);
    const hit = nodes.value.find((n) => (
      n.type === 'prompt'
      && pt.x >= n.x - 20 && pt.x <= n.x + n.w + 20
      && pt.y >= n.y - 20 && pt.y <= n.y + nodeHeight(n) + 20
    ));
    if (hit) finishWireOn(hit);
    else wiring.value = null;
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
  if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { spaceHeld.value = true; e.preventDefault(); }
  else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (mod && ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')) { e.preventDefault(); redo(); }
  else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectedIds.value = new Set(nodes.value.map((n) => n.id)); }
  else if (mod && e.key.toLowerCase() === 'c' && selectedIds.value.size) {
    clipboardNodes.value = JSON.parse(JSON.stringify(nodes.value.filter((n) => selectedIds.value.has(n.id))));
    msg.info(`已复制 ${clipboardNodes.value.length} 个节点`);
  }
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedIds.value.size) deleteNodes([...selectedIds.value]);
    else if (selectedGroupId.value) removeGroup(selectedGroupId.value);
  }
  else if (e.key === 'v' || e.key === 'V') { if (!mod) toolMode.value = 'select'; }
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
      model: img.model,
    });
    addedIds.push(id);
  });
  if (selectNew && addedIds.length) selectedIds.value = new Set(addedIds);
  commitHistory();
}

async function uploadLocalImages(files: FileList | File[], dropPos?: { x: number; y: number }) {
  const c = dropPos || centerWorld();
  let added = 0;
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const data = await fileToDataUrl(file);
      const r = await post('/api/refs', { data, name: file.name });
      nodes.value.push({
        id: nid('ref_'),
        type: 'image',
        x: Math.round(c.x + added * 36 - 120),
        y: Math.round(c.y + added * 24 - 120),
        w: 230,
        h: 230,
        z: maxZ() + 1,
        file: r.item.file,
        url: r.item.url,
        thumb: r.item.url,
        refKind: 'ref',
        title: file.name,
      });
      added += 1;
    } catch (err: any) {
      msg.error(err.message || '图片上传失败');
    }
  }
  if (added) {
    commitHistory();
    msg.success(`已添加 ${added} 张本地图片`);
  }
}

function onUploadLocal(e: Event) {
  const files = (e.target as HTMLInputElement).files;
  if (files?.length) uploadLocalImages(files);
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

function addNoteNode(pos?: { x: number; y: number }, text = '') {
  const c = pos || centerWorld();
  const id = nid('note_');
  nodes.value.push({
    id,
    type: 'note',
    x: Math.round(c.x - 120),
    y: Math.round(c.y - 80),
    w: 240,
    h: 170,
    z: maxZ() + 1,
    text,
    color: 'amber',
  });
  selectedIds.value = new Set([id]);
  commitHistory();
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

function addPromptNode(refNodes: CanvasNode[] = [], customPos?: { x: number; y: number }) {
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
  selectedIds.value = new Set([node.id]);
  commitHistory();
  return node;
}

function unlinkRef(node: CanvasNode, rid: string) {
  node.refNodeIds = (node.refNodeIds || []).filter((id) => id !== rid);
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
  nodes.value = nodes.value.filter((n) => !set.has(n.id));
  edges.value = edges.value.filter((e) => !set.has(e.from) && !set.has(e.to));
  for (const n of nodes.value) {
    if (n.refNodeIds?.length) n.refNodeIds = n.refNodeIds.filter((rid) => !set.has(rid));
  }
  selectedIds.value = new Set();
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

function taskStatusHint(t: TaskItem) {
  if (t.status === 'queued') return '排队中…';
  if (t.status === 'running') return '生成中…';
  if (t.status === 'succeeded') return `完成 (${t.images.length} 张)`;
  if (t.status === 'failed') return `失败：${t.error}`;
  return t.status;
}

async function generateFromNode(node: CanvasNode) {
  const m = modelFromEntry(node.modelId);
  if (!m) return msg.warning('请选择模型');
  if (!node.prompt?.trim()) return msg.warning('请输入提示词');
  const [, pid] = (node.modelId || '').split('::');
  const refs: RefItem[] = (node.refNodeIds || [])
    .map((id) => nodeById(id))
    .filter((n): n is CanvasNode => Boolean(n && n.type === 'image' && (n.file || n.url)))
    .map((n) => ({
      kind: n.refKind || (n.imageId ? 'image' : 'ref'),
      file: n.file,
      url: n.url || '',
      name: n.title || n.file,
    }));
  try {
    const r = await post('/api/tasks', {
      modelId: m.id,
      providerId: pid || null,
      prompt: node.prompt.trim(),
      negativePrompt: m.caps.negativePrompt && node.negativePrompt ? node.negativePrompt.trim() : '',
      params: { size: node.size || undefined, n: nodeBatchCount(node) },
      refs,
      source: 'canvas',
      meta: { canvasId: activeCanvasId.value, promptNodeId: node.id },
    });
    node.taskId = r.item.id;
    scheduleSave();
    msg.success('已提交生成，结果将自动落到节点右侧并存本地 out/');
  } catch (err: any) {
    msg.error(err.message || '生成失败');
  }
}

function openNodeDetail(id: number) {
  detailId.value = id;
  detailVisible.value = true;
}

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
      '画布玩法：\n• 拖图片右侧圆点 → 连到生图节点即可作参考图\n• 框选多张图 → 底部一键参考生图或编组\n• 滚轮缩放 / 空格拖拽平移 / 双击看大图',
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
function scheduleSave() {
  if (!activeCanvasId.value) return;
  saving.value = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const data: CanvasData = { viewport: viewport.value, nodes: nodes.value, groups: groups.value, edges: edges.value };
      await put(`/api/canvases/${activeCanvasId.value}`, { data });
    } catch { /* ignore */ } finally {
      saving.value = false;
    }
  }, 420);
}

async function loadAssets() {
  try {
    const r = await get('/api/images');
    assetImages.value = r.items || [];
  } catch { /* ignore */ }
}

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
  activeCanvasId.value = id;
  const r = await get(`/api/canvases/${id}`);
  const d: CanvasData = r.item?.data || { viewport: { x: 80, y: 80, zoom: 1 }, nodes: [], groups: [], edges: [] };
  viewport.value = d.viewport || { x: 80, y: 80, zoom: 1 };
  nodes.value = d.nodes || [];
  groups.value = d.groups || [];
  edges.value = d.edges || [];
  selectedIds.value = new Set();
  selectedGroupId.value = null;
  resetHistory();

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

onMounted(async () => {
  await loadAssets();
  await loadCanvasList();
  absorbPendingImages();
  offImg = studio.onImagesCreated(async ({ ids, meta }) => {
    loadAssets();
    if (!meta?.promptNodeId || meta.canvasId !== activeCanvasId.value) return;
    const pnode = nodeById(meta.promptNodeId);
    if (!pnode) return;
    for (let i = 0; i < ids.length; i += 1) {
      try {
        const r = await get(`/api/images/${ids[i]}`);
        const img = r.item as ImageItem;
        const ratio = img.width && img.height ? img.width / img.height : 1;
        const w = 250;
        const h = Math.max(140, Math.min(400, Math.round(w / ratio)));
        const newId = nid('gen_');
        nodes.value.push({
          id: newId,
          type: 'image',
          x: Math.round(pnode.x + pnode.w + 90),
          y: Math.round(pnode.y + i * (h + 24)),
          w,
          h,
          z: maxZ() + 1,
          imageId: img.id,
          file: img.file,
          url: img.url,
          thumb: `${img.thumb}?w=512`,
          refKind: 'image',
          title: img.prompt.slice(0, 26) || img.file,
          prompt: img.prompt,
          model: img.model,
        });
        edges.value.push({ id: nid('e_'), from: pnode.id, to: newId });
      } catch { /* ignore */ }
    }
    commitHistory();
  });
});

onActivated(() => {
  absorbPendingImages();
});

onUnmounted(() => {
  offImg?.();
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
  transition: transform 0.14s ease, border-color 0.14s ease;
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

.edge-group:hover path:last-child {
  stroke: #fb7185;
  stroke-width: 3.5;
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
  position: absolute;
  top: 50%;
  right: -5px;
  transform: translateY(-50%);
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--pc-primary);
  border: 2px solid var(--pc-bg-elevated);
  pointer-events: none;
  z-index: 10;
  opacity: 0.75;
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
  outline: 2.5px dashed var(--pc-accent);
  outline-offset: 4px;
  border-radius: 12px;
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
  transition: transform 0.14s ease, background 0.14s ease;
}

.port:hover {
  transform: translateY(-50%) scale(1.35);
  background: var(--pc-accent);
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

.pn-textarea {
  flex: 1;
  min-height: 64px;
  width: 100%;
  resize: none;
  border-radius: 8px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text);
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.5;
  font-family: inherit;
  outline: none;
  transition: border-color 0.15s ease;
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
