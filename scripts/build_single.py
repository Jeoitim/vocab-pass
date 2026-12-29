# 把 index.html + style.css + audio.js + app.js + data.js (+ 可选词库分片) 打包成一个可离线打开的 HTML
import argparse
import base64
import os
import shutil
from pathlib import Path

DEFAULT_OFFLINE_JA = ['jlpt-n5', 'jlpt-n4', 'jlpt-n3', 'jlpt-n2', 'jlpt-n1']
ROOT = Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description='Build VocabPass single-file offline HTML and static site.')
    parser.add_argument(
        '--include-decks',
        nargs='*',
        default=DEFAULT_OFFLINE_JA,
        help='Deck shard IDs to inline in dist/VocabPass.html (default: jlpt-n5..n1). Pass none with --include-decks to skip.',
    )
    args = parser.parse_args()

    www_dir = ROOT / 'www'
    dist_dir = ROOT / 'dist'
    site_dir = dist_dir / 'site'

    html = (www_dir / 'index.html').read_text(encoding='utf-8')
    css = (www_dir / 'style.css').read_text(encoding='utf-8')
    audio = (www_dir / 'audio.js').read_text(encoding='utf-8')
    app = (www_dir / 'app.js').read_text(encoding='utf-8')
    data = (www_dir / 'data.js').read_text(encoding='utf-8')

    # 内联可选词库分片（离线单文件版可切换英日双语）
    inlined_decks = []
    for deck_id in (args.include_decks or []):
        fp = www_dir / 'decks' / f'{deck_id}.js'
        if fp.exists():
            inlined_decks.append(fp.read_text(encoding='utf-8'))

    # 单文件版：图标与 manifest 内联/去掉，避免依赖外部文件
    icon = (www_dir / 'icons' / 'icon.svg').read_text(encoding='utf-8')
    out = html
    out = out.replace(
        '<link rel="icon" href="icons/favicon-32.png" sizes="32x32">',
        '<link rel="icon" href="data:image/svg+xml;base64,' + base64.b64encode(icon.encode()).decode() + '">',
    )
    out = out.replace('<link rel="apple-touch-icon" href="icons/icon-192.png">', '')
    out = out.replace('<link rel="manifest" href="manifest.webmanifest">', '')
    out = out.replace(
        '<img class="logo" src="icons/icon.svg" alt="" width="26" height="26">',
        '<img class="logo" src="data:image/svg+xml;base64,' + base64.b64encode(icon.encode()).decode() + '" alt="" width="26" height="26">',
    )
    # 单文件内联书桌原画和 Stella 表情，部署版按需加载。
    desk_images = [www_dir / 'desk' / (name + '.webp') for name in ('dawn', 'day', 'sunset', 'night', 'stella')]
    for image in desk_images:
        src = image.relative_to(www_dir).as_posix()
        assert src in css, src
        css = css.replace(src, 'data:image/webp;base64,' + base64.b64encode(image.read_bytes()).decode())
    out = out.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + css + '\n</style>')
    data_bundle = 'window.__VP_OFFLINE_SINGLE__=true;\n' + data + ('\n' + '\n'.join(inlined_decks) if inlined_decks else '')
    out = out.replace('<script src="data.js"></script>', '<script>\n' + data_bundle + '\n</script>')
    # 离线单文件版如包含日语词库，在 audio.js 之后内联开放许可例句音频清单
    ja_aud_fp = www_dir / 'decks' / 'ja_audio_manifest.js'
    has_ja_deck = any(str(d).startswith('jlpt-') for d in (args.include_decks or []))
    audio_bundle = audio + ('\n' + ja_aud_fp.read_text(encoding='utf-8') if (has_ja_deck and ja_aud_fp.exists()) else '')
    out = out.replace('<script src="audio.js"></script>', '<script>\n' + audio_bundle + '\n</script>')
    out = out.replace('<script src="app.js"></script>', '<script>\n' + app + '\n</script>')
    assert 'src="data.js"' not in out and 'src="audio.js"' not in out and 'src="app.js"' not in out and 'href="style.css"' not in out
    os.makedirs(dist_dir, exist_ok=True)
    single_out = dist_dir / 'VocabPass.html'
    single_out.write_text(out, encoding='utf-8')
    print(f'single file MB {single_out.stat().st_size / 1e6:.3f} (inlined {len(inlined_decks)} extra decks)')

    # 分文件版（部署到 Cloudflare Pages 用这个目录内容）
    os.makedirs(site_dir / 'desk', exist_ok=True)
    for image in desk_images:
        shutil.copyfile(image, site_dir / 'desk' / image.name)
    for f in ['index.html', 'style.css', 'audio.js', 'app.js', 'data.js', 'manifest.webmanifest', '_routes.json']:
        src_fp = www_dir / f
        if src_fp.exists():
            (site_dir / f).write_text(src_fp.read_text(encoding='utf-8'), encoding='utf-8')
    os.makedirs(site_dir / 'icons', exist_ok=True)
    for f in os.listdir(www_dir / 'icons'):
        shutil.copyfile(www_dir / 'icons' / f, site_dir / 'icons' / f)
    # 词库分片
    os.makedirs(site_dir / 'decks', exist_ok=True)
    for f in os.listdir(www_dir / 'decks'):
        (site_dir / 'decks' / f).write_text((www_dir / 'decks' / f).read_text(encoding='utf-8'), encoding='utf-8')
    print('site dir ready')


if __name__ == '__main__':
    main()
