export type SseEventHandler = (event: string, data: any) => void;

/** 增量解析 SSE 文本流；服务端事件以空行分隔，每个 data 行为一条 JSON。 */
export function createSseDecoder(onEvent: SseEventHandler) {
  let buffer = '';
  const emit = (block: string) => {
    if (!block.trim()) return;
    let event = 'message';
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith('event:')) event = rawLine.slice(6).trim();
      else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let data: any;
    try { data = JSON.parse(dataLines.join('\n')); } catch { return; }
    onEvent(event, data);
  };
  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      let index = -1;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        emit(block);
      }
    },
    flush() {
      if (buffer.trim()) emit(buffer);
      buffer = '';
    },
  };
}
