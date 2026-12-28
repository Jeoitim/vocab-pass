# 把 index.html + style.css + audio.js + app.js + data.js (+ 可选词库分片) 打包成一个可离线打开的 HTML
import argparse
import base64
import os
import shutil
from pathlib import Path

DEFAULT_OFFLINE_JA = ['jlpt-n5', 'jlpt-n4', 'jlpt-n3', 'jlpt-n2', 'jlpt-n1']


def main():
    parser = argparse.ArgumentParser(description='Build VocabPass single-file offline HTML and static site.')
    parser.add_argument(
        '--include-decks',
        nargs='*',
        default=DEFAULT_OFFLINE_JA,
        help='Deck shard IDs to inline in dist/VocabPass.html (default: jlpt-n5..n1). Pass none with --include-decks to skip.',
    )
    args = parser.parse_args()

    html = open('www/index.html', encoding='utf-8').read()
    css = open('www/style.css', encoding='utf-8').read()
    audio = open('www/audio.js', encoding='utf-8').read()
    app = open('www/app.js', encoding='utf-8').read()
    data = open('www/data.js', encoding='utf-8').read()

    # 内联可选词库分片（离线单文件版可切换英日双语）
    inlined_decks = []
    for deck_id in (args.include_decks or []):
        fp = Path('www/decks') / f'{deck_id}.js'
        if fp.exists():
            inlined_decks.append(fp.read_text(encoding='utf-8'))

    # 单文件版：图标与 manifest 内联/去掉，避免依赖外部文件
    icon = open('www/icons/icon.svg', encoding='utf-8').read()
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
    desk_images = [Path('www/desk') / (name + '.webp') for name in ('dawn', 'day', 'sunset', 'night', 'stella')]
    for image in desk_images:
        src = image.relative_to('www').as_posix()
        assert src in css, src
        css = css.replace(src, 'data:image/webp;base64,' + base64.b64encode(image.read_bytes()).decode())
    out = out.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + css + '\n</style>')
    data_bundle = 'window.__VP_OFFLINE_SINGLE__=true;\n' + data + ('\n' + '\n'.join(inlined_decks) if inlined_decks else '')
    out = out.replace('<script src="data.js"></script>', '<script>\n' + data_bundle + '\n</script>')
    # 离线单文件版如包含日语词库，在 audio.js 之后内联开放许可例句音频清单
    ja_aud_fp = Path('www/decks/ja_audio_manifest.js')
    has_ja_deck = any(str(d).startswith('jlpt-') for d in (args.include_decks or []))
    audio_bundle = audio + ('\n' + ja_aud_fp.read_text(encoding='utf-8') if (has_ja_deck and ja_aud_fp.exists()) else '')
    out = out.replace('<script src="audio.js"></script>', '<script>\n' + audio_bundle + '\n</script>')
    out = out.replace('<script src="app.js"></script>', '<script>\n' + app + '\n</script>')
    assert 'src="data.js"' not in out and 'src="audio.js"' not in out and 'src="app.js"' not in out and 'href="style.css"' not in out
    os.makedirs('dist', exist_ok=True)
    open('dist/VocabPass.html', 'w', encoding='utf-8').write(out)
    print(f'single file MB {os.path.getsize("dist/VocabPass.html") / 1e6:.3f} (inlined {len(inlined_decks)} extra decks)')

    # 分文件版（部署到 Cloudflare Pages 用这个目录内容）
    os.makedirs('dist/site', exist_ok=True)
    os.makedirs('dist/site/desk', exist_ok=True)
    for image in desk_images:
        shutil.copyfile(image, Path('dist/site/desk') / image.name)
    for f in ['index.html', 'style.css', 'audio.js', 'app.js', 'data.js', 'manifest.webmanifest']:
        open('dist/site/' + f, 'w', encoding='utf-8').write(open('www/' + f, encoding='utf-8').read())
    os.makedirs('dist/site/icons', exist_ok=True)
    for f in os.listdir('www/icons'):
        open('dist/site/icons/' + f, 'wb').write(open('www/icons/' + f, 'rb').read())
    # 词库分片
    os.makedirs('dist/site/decks', exist_ok=True)
    for f in os.listdir('www/decks'):
        open('dist/site/decks/' + f, 'w', encoding='utf-8').write(open('www/decks/' + f, encoding='utf-8').read())
    print('site dir ready')


if __name__ == '__main__':
    main()
