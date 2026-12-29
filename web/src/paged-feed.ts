import { computed, ref, shallowRef, type Ref } from 'vue';

/** more = 连续加载（加载更多/无限滚动，保留既有行为）；pages = 翻页（一次只看一页） */
export type PagerMode = 'more' | 'pages';

export interface PagedResponse<T> {
  items: T[];
  total: number;
  hasMore?: boolean;
  [key: string]: unknown;
}

export interface PagedRequest {
  offset: number;
  limit: number;
  /** 本次请求起始页（1 基），便于需要 page 参数的接口使用 */
  page: number;
  append: boolean;
}

export interface PagedFeedInfo<T> {
  append: boolean;
  reset: boolean;
  items: T[];
  response: PagedResponse<T>;
}

export interface UsePagedFeedOptions<T> {
  /** localStorage 持久化键，用于记住当前列表的浏览方式与每页条数 */
  key: string;
  fetch: (req: PagedRequest) => Promise<PagedResponse<T>>;
  pageSize?: number;
  pageSizes?: number[];
  /** 单次请求的条数上限，超出时自动分段请求（提示词/参考图接口上限 200，图片 500） */
  maxLimit?: number;
  keyOf?: (item: T) => string | number;
  fallbackError?: string;
  onLoaded?: (items: T[], info: PagedFeedInfo<T>) => void;
  onError?: (error: unknown) => void;
}

export interface PagedFeed<T> {
  items: Ref<T[]>;
  total: Ref<number>;
  mode: Ref<PagerMode>;
  pageSize: Ref<number>;
  pageSizes: number[];
  page: Ref<number>;
  lastPage: Ref<number>;
  totalPages: Ref<number>;
  hasMore: Ref<boolean>;
  loading: Ref<boolean>;
  loadingMore: Ref<boolean>;
  error: Ref<string>;
  /** 重新载入第一页（筛选条件变化、数据整体刷新） */
  reload: () => Promise<void>;
  /** 保留当前已加载范围重新拉取（编辑/删除等局部变更后不丢页码） */
  refresh: () => Promise<void>;
  /** 追加下一页，连续加载与翻页模式都可用 */
  loadMore: () => Promise<void>;
  goPage: (target: number, force?: boolean) => Promise<void>;
  nextPage: () => Promise<void>;
  prevPage: () => Promise<void>;
  setMode: (mode: PagerMode) => Promise<void>;
  setPageSize: (size: number) => Promise<void>;
}

interface FeedPrefs {
  mode?: PagerMode;
  size?: number;
}

function readPrefs(key: string): FeedPrefs {
  try {
    const raw = localStorage.getItem(`lumina:pager:${key}`);
    return raw ? JSON.parse(raw) as FeedPrefs : {};
  } catch {
    return {};
  }
}

function writePrefs(key: string, prefs: FeedPrefs) {
  try {
    localStorage.setItem(`lumina:pager:${key}`, JSON.stringify(prefs));
  } catch { /* 隐私模式或配额不足时忽略持久化 */ }
}

function errorText(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

export function usePagedFeed<T>(options: UsePagedFeedOptions<T>): PagedFeed<T> {
  const pageSizes = options.pageSizes?.length ? [...options.pageSizes] : [24, 48, 96];
  const defaultSize = options.pageSize && pageSizes.includes(options.pageSize) ? options.pageSize : pageSizes[0];
  const prefs = readPrefs(options.key);
  const initialMode: PagerMode = prefs.mode === 'pages' || prefs.mode === 'more' ? prefs.mode : 'more';
  const initialSize = typeof prefs.size === 'number' && pageSizes.includes(prefs.size) ? prefs.size : defaultSize;

  const items = shallowRef<T[]>([]) as Ref<T[]>;
  const total = ref(0);
  const mode = ref<PagerMode>(initialMode);
  const pageSize = ref(initialSize);
  const page = ref(1);
  const lastPage = ref(1);
  const loading = ref(false);
  const loadingMore = ref(false);
  const error = ref('');
  let seq = 0;

  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
  // 已加载区间始终是连续页：连续加载为 [1..lastPage]，翻页为 [page..lastPage]
  const hasMore = computed(() => lastPage.value < totalPages.value);

  function persist() {
    writePrefs(options.key, { mode: mode.value, size: pageSize.value });
  }

  function beginReplace(): number {
    const my = ++seq;
    loading.value = true;
    loadingMore.value = false;
    error.value = '';
    return my;
  }

  function fail(my: number, err: unknown) {
    if (my !== seq) return;
    error.value = errorText(err, options.fallbackError || '加载失败');
    options.onError?.(err);
  }

  /** 顺序抓取 [fromPage..toPage] 区间，超过单次上限时自动分段，保证切换模式/刷新时区间完整 */
  async function requestRange(fromPage: number, toPage: number, my: number, append: boolean): Promise<{ items: T[]; total: number; response: PagedResponse<T> } | null> {
    const size = pageSize.value;
    const maxLimit = Math.max(size, options.maxLimit ?? 200);
    let offset = (fromPage - 1) * size;
    let remaining = (toPage - fromPage + 1) * size;
    const out: T[] = [];
    let totalCount = 0;
    let lastResponse: PagedResponse<T> | null = null;
    while (remaining > 0) {
      const limit = Math.min(remaining, maxLimit);
      const res = await options.fetch({ offset, limit, page: Math.floor(offset / size) + 1, append });
      if (my !== seq) return null;
      const list = res.items || [];
      out.push(...list);
      totalCount = Number.isFinite(res.total) ? Number(res.total) : out.length;
      lastResponse = res;
      if (list.length < limit) break;
      offset += limit;
      remaining -= limit;
    }
    return { items: out, total: totalCount, response: lastResponse || { items: [], total: totalCount } };
  }

  function mergeAppend(current: T[], incoming: T[]): T[] {
    if (!options.keyOf) return [...current, ...incoming];
    const keyOf = options.keyOf;
    const seen = new Set(current.map(keyOf));
    const merged = [...current];
    for (const item of incoming) {
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  }

  function pagesOf(count: number): number {
    return Math.max(1, Math.ceil(count / pageSize.value));
  }

  async function reload() {
    const my = beginReplace();
    try {
      const res = await requestRange(1, 1, my, false);
      if (!res || my !== seq) return;
      items.value = res.items;
      total.value = res.total;
      page.value = 1;
      lastPage.value = 1;
      options.onLoaded?.(res.items, { append: false, reset: true, items: res.items, response: res.response });
    } catch (err) {
      fail(my, err);
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  async function loadMore() {
    if (loading.value || loadingMore.value || !hasMore.value) return;
    const my = ++seq;
    loadingMore.value = true;
    error.value = '';
    const next = lastPage.value + 1;
    try {
      const res = await requestRange(next, next, my, true);
      if (!res || my !== seq) return;
      if (!res.items.length) {
        total.value = res.total;
        return;
      }
      items.value = mergeAppend(items.value, res.items);
      total.value = res.total;
      lastPage.value = Math.min(next, pagesOf(res.total));
      options.onLoaded?.(res.items, { append: true, reset: false, items: res.items, response: res.response });
    } catch (err) {
      fail(my, err);
    } finally {
      if (my === seq) loadingMore.value = false;
    }
  }

  async function goPage(target: number, force = false) {
    const p = Math.min(Math.max(1, Math.floor(target) || 1), totalPages.value);
    if (!force && p === page.value && lastPage.value === p && items.value.length) return;
    const my = beginReplace();
    try {
      const res = await requestRange(p, p, my, false);
      if (!res || my !== seq) return;
      // 页码因删除/数据收缩越界时退回有效页，避免停在空白页
      if (!res.items.length && p > 1 && res.total > 0) {
        total.value = res.total;
        const fallback = Math.min(p - 1, pagesOf(res.total));
        await goPage(Math.max(1, fallback), true);
        return;
      }
      items.value = res.items;
      total.value = res.total;
      page.value = p;
      lastPage.value = p;
      options.onLoaded?.(res.items, { append: false, reset: false, items: res.items, response: res.response });
    } catch (err) {
      fail(my, err);
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  async function refresh() {
    const from = page.value;
    const to = Math.max(from, lastPage.value);
    const my = beginReplace();
    try {
      const res = await requestRange(from, to, my, false);
      if (!res || my !== seq) return;
      if (!res.items.length && from > 1 && res.total > 0) {
        total.value = res.total;
        await goPage(Math.max(1, Math.min(from - 1, pagesOf(res.total))), true);
        return;
      }
      items.value = res.items;
      total.value = res.total;
      page.value = from;
      lastPage.value = Math.max(from, Math.min(to, pagesOf(res.total)));
      options.onLoaded?.(res.items, { append: false, reset: false, items: res.items, response: res.response });
    } catch (err) {
      fail(my, err);
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  async function setMode(next: PagerMode) {
    if (next === mode.value) return;
    if (next === 'pages') {
      // 连续加载 → 翻页：停到已加载的最后一页，延续阅读位置
      const target = Math.max(1, Math.min(lastPage.value, totalPages.value));
      mode.value = 'pages';
      persist();
      if (lastPage.value === 1 && page.value === 1 && items.value.length) {
        page.value = 1;
        return;
      }
      await goPage(target, true);
      return;
    }
    // 翻页 → 连续加载：保留前 through 页的完整范围，不丢失翻页时已看过的内容
    const through = Math.max(1, lastPage.value);
    if (page.value === 1) {
      // 当前就是从第 1 页起连续加载的区间，直接切模式即可
      mode.value = 'more';
      persist();
      return;
    }
    mode.value = 'more';
    persist();
    const my = beginReplace();
    try {
      const res = await requestRange(1, through, my, false);
      if (!res || my !== seq) return;
      items.value = res.items;
      total.value = res.total;
      page.value = 1;
      lastPage.value = Math.min(through, pagesOf(res.total));
      options.onLoaded?.(res.items, { append: false, reset: false, items: res.items, response: res.response });
    } catch (err) {
      fail(my, err);
      mode.value = 'pages';
      persist();
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  async function setPageSize(size: number) {
    const next = Math.floor(size);
    if (next === pageSize.value || !pageSizes.includes(next)) return;
    const anchor = (page.value - 1) * pageSize.value;
    pageSize.value = next;
    persist();
    if (mode.value === 'more') {
      await reload();
      return;
    }
    const target = Math.floor(anchor / next) + 1;
    await goPage(target, true);
  }

  return {
    items, total, mode, pageSize, pageSizes, page, lastPage, totalPages, hasMore, loading, loadingMore, error,
    reload, refresh, loadMore, goPage,
    nextPage: () => goPage(page.value + 1),
    prevPage: () => goPage(page.value - 1),
    setMode, setPageSize,
  };
}
