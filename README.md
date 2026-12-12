# Rain Generator

Makes rain sounds in the browser and exports them as seamless loops. Every
layer is synthesised; no recordings are used.

![Rain Generator showing the spectrum, export settings and layers](docs/screenshot.png)

## Get started

**[Use it online](https://peers40.github.io/rain-generator/)**, or download the repository
(**Code > Download ZIP** on GitHub, or `git clone`) and open `index.html` in a
current browser. There is no server, install or build step.

## User manual

### Make the rain

1. Pick a preset on the left, from drizzle to downpour, and press **Play**
   (or `Space`).
2. **Whole sound** sets the loop length, intensity, how much the rain swells,
   the room, the high cut and the master level.
3. Below are seven layers: steady rain, drops, leaves and grass, on water, on
   canvas, tree drips and low rumble. Tick a layer to use it, **Solo** to hear
   it alone, and shape it with its sliders.

Sliders in orange change the sound at once; the others render the layer again,
which takes a moment. Hover over a slider for what it does, and double-click it
to reset it. **Seed** (or **New**) gives other drops with the same settings.

### Compare

**Load file…** plays an audio file of your own in place of the mix. Click the
file's name to switch between it and your rain.

### Keep it

**Save current…** stores your settings as a preset in your browser. **Export**
and **Import** move presets as a JSON file.

### Export it

1. Choose a name and `.ogg` or `.wav`.
2. Leave **Level to an average of −26 dB** ticked if you want your loops equally
   loud.
3. **Download**, or **Save to folder** to write straight into a folder you pick
   (Chrome and Edge).

The loop is seamless: play it on repeat and there is no click at the join.

## Network

WAV export works offline. OGG export loads
[wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders) from the
jsDelivr CDN when first used.

## Files

- `index.html` - the page and its styles
- `rain.js` - the synthesis of each layer
- `app.js` - mixing, presets and export

## License

[MIT](LICENSE).
