// Cloudflare Pages Function: 微软必应每日壁纸同源代理（摄影风格）
// 拉取当日必应高清壁纸并 302 跳转至 cn.bing.com 官方图片地址，附带 6 小时缓存。

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const idx = Math.max(0, Math.min(7, parseInt(url.searchParams.get('idx') || '0', 10) || 0));
  const api = `https://www.bing.com/HPImageArchive.aspx?format=js&idx=${idx}&n=1&mkt=zh-CN`;

  try {
    const r = await fetch(api, {
      headers: { 'User-Agent': 'VocabPass/1.0' },
      cf: { cacheTtl: 21600, cacheEverything: true },
    });
    if (!r.ok) throw new Error('Bing API ' + r.status);
    const data = await r.json();
    const img = data && data.images && data.images[0];
    if (!img || !img.url) throw new Error('No image');
    const imgUrl = 'https://www.bing.com' + img.url.replace('&pid=hp', '');
    return new Response(null, {
      status: 302,
      headers: {
        Location: imgUrl,
        'Cache-Control': 'public, max-age=21600',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (e) {
    // 兜底跳转至公开必应壁纸镜像
    return new Response(null, {
      status: 302,
      headers: {
        Location: 'https://bing.img.run/1920x1080.php',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
}
