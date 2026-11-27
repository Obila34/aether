# Third-party assets

| Asset | Source | Licence | How it is used |
|---|---|---|---|
| Drone footage of sunrise over a misty river and mountains (3840×2160, 24 fps, 16 s) | [Pexels video 2711145](https://www.pexels.com/video/drone-footage-of-the-thick-fog-on-a-mountain-forest-2711145/) by "K" | [Pexels License](https://www.pexels.com/license/): free to use and modify, no attribution required | Graded to the Aether ink/lime palette and sampled at 9 fps into `public/frames/f_0000–0143.webp` (3840×2160 WebP, 13 MB total) for the 24 fps scroll scrub. Per-frame luminance is stored in `manifest.json` and drives the adaptive scrim. |
| Dark Rock texture (4K diffuse + OpenGL normal) | [Poly Haven — Dark Rock](https://polyhaven.com/a/dark_rock) by Amal Kumar | CC0 | The normal map is used to bake upper-right lighting into the diffuse map, which is then tinted to the palette → `public/textures/rock_lit_2k.jpg`, used as the texture fill of the floating low-poly rocks. |

The original downloads are kept in `assets-src/`, which is git-ignored and not shipped. To regenerate, use the ffmpeg commands recorded in the session notes (grade: `eq=saturation=0.72:contrast=1.08:brightness=-0.08:gamma=0.93`, plus `colorbalance` that pushes shadows and mids toward green).
