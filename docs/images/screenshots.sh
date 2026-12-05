#!/bin/sh
# Regenerates the README terminal screenshots from the built CLI and the
# synthetic pages in examples/demo/. Run `npm run build` first.
# Needs charmbracelet freeze and rsvg-convert (librsvg); the PNGs use a
# locally installed JetBrains Mono (PNG_FONT), since rsvg-convert ignores the
# font freeze embeds in the SVG.
set -eu
cd "$(dirname "$0")/../.."
OUT=docs/images
PNG_FONT=${PNG_FONT:-"JetBrainsMono Nerd Font Mono, JetBrains Mono, Menlo, monospace"}

for shot in fail pass batch; do
  # freeze waits on a terminal unless stdin is closed.
  freeze -c "$OUT/freeze.json" --execute "node $OUT/demo.mjs $shot" -o "$OUT/cli-$shot.svg" </dev/null
  sed "s/font-family=\"JetBrains Mono\"/font-family=\"$PNG_FONT\"/" "$OUT/cli-$shot.svg" |
    rsvg-convert --zoom 2 -o "$OUT/cli-$shot.png"
done
