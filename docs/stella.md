# Stella · 海湾自习室的同桌

Stella 的形象来自[白天的书桌壁纸](../www/desk/day.webp)。紫色短发、两枚金星发夹、珊瑚色蝴蝶结和蓝色水手领是她的标志。四种表情共用[一张透明图片](../www/desk/stella.webp)。

<img src="../www/desk/stella.webp" width="440" alt="Stella 的四个表情，左上欢呼，右上眨眼，左下捧星，右下读书">

| 表情 | 一轮结束时的出场条件 | Stella 的话 |
| --- | --- | --- |
| 欢呼 | 全部熟悉 | 你坚持到了最后一个词！来，和我击个掌！ |
| 眨眼比耶 | 超过一半熟悉，还有词没记牢或跳过 | 又和这些词见了一面！下次读到它们，你会更有底气。 |
| 捧星微笑 | 不会和跳过合计至少一半 | 有些词要多见几面才会熟。慢慢来，我陪你。 |
| 拿起书和铅笔 | 其他情况 | 每多认识一个词，就离读懂喜欢的那本书近一步。 |

点击「换一句」会按表格顺序循环，不改变学习记录。实际文案在 [app.js](../www/app.js) 的 `stellaLines` 中，表情位置由 [style.css](../www/style.css) 的 `#stella-portrait` 控制。

## 图像生成提示词

使用内置图像生成工具，参考图为 `www/desk/day.webp` 的等比缩小版，宽 1120 像素。输出保留透明通道，转为 WebP 供网页及离线版共用。

```text
Use case: identity-preserve
Asset type: one square 2 by 2 transparent pixel-art sprite sheet for a vocabulary app.
Image 1 is the exact character and pixel art reference. Draw Stella, the same chibi study girl at the right of the reference, in FOUR different expressive waist-up poses, one centered in each equal square quadrant. Preserve her large head and tiny body, short indigo-violet bob with lavender and bright blue highlights, one curved cowlick on top, small side bun on viewer's right, pair of golden star barrettes on viewer's right, coral pink ribbons, huge ocean blue and turquoise gradient eyes with star highlights, peach cheeks with blush hatching, cream cable-knit sweater, blue sailor collar with white trim and coral bow. Gorgeous crisp premium Japanese pixel art like the reference, tiny stair-stepped pixel edges, expressive illustrated faces, deep plum fine outlines and luminous detailed clusters of color. Keep the SAME costume, hairstyle, framing, palette and scale in each cell.
Top left: celebrating, joyful wide open smile and happy closed crescent eyes, both fists raised in triumph, two tiny golden sparkles.
Top right: playful wink with one big sparkling turquoise eye open, giving a V peace sign beside her cheek, cheerful smile.
Bottom left: warm reassuring gentle smile, both eyes open, cradling a golden five-pointed wishing star close to her heart in both hands, slightly tilted head.
Bottom right: curious determined bright-eyed smile, holding an open small blue book with a gold star on its cover and a pencil raised beside her face, ready to study.
Center sprites at (25%,25%), (75%,25%), (25%,75%), (75%,75%). Each sprite fully contained within its quadrant with generous transparent margin on ALL sides, including above cowlick. Clean finished lower silhouettes below the arms. No overlap, no dividing lines, no background scene, no furniture, no captions, no lettering, no watermark, no sticker border, no glow or shadow outside. True transparent alpha everywhere around sprites.
```
