// 按需扩展一块连续缓冲区。即使上游分成大量小块也不会累积块对象。
export async function readBytes(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  let size = 0;
  let bytes = new Uint8Array(0);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, size);
      const end = size + value.byteLength;
      if (end > limit) {
        reader.cancel().catch(() => {});
        return null;
      }
      if (end > bytes.length) {
        const next = new Uint8Array(Math.min(limit, Math.max(4096, bytes.length * 2, end)));
        next.set(bytes);
        bytes = next;
      }
      bytes.set(value, size);
      size = end;
    }
  } finally {
    reader.releaseLock();
  }
}
