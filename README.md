# Rain Generator

Makes rain sounds in the browser and exports them as seamless loops. Every
layer is synthesised; no recordings are used.

Open `index.html` in a browser. There is no server, install or build step.

- Seven layers: steady rain, drops, leaves and grass, on water, on canvas,
  tree drips and low rumble. Each has its own level, room send, mute and solo.
- Shared intensity, swell, room, high cut and master settings.
- Built-in presets; your own are kept in the browser and can be exported and
  imported as JSON.
- **Compare** plays an audio file of your own in place of the mix.
- Export as WAV or OGG Vorbis, levelled to an average of −26 dB if you like, by
  download or straight into a folder (Chrome and Edge).

Space plays and stops.

## Network

WAV export works offline. OGG export loads
[wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders) from the
jsDelivr CDN when first used.

## Files

- `index.html` - the page and its styles
- `rain.js` - the synthesis of each layer
- `app.js` - mixing, presets and export
