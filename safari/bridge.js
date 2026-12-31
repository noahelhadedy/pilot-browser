// Pilot for Safari, the part that talks to Safari: started with `osascript -l JavaScript`. Reads one JSON request per line,
// answers with one JSON line. Everything goes through macOS's own automation (Apple Events); nothing is installed in Safari.
ObjC.import("AppKit");
const app = Application("Safari");
const ascii = (s) => s.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const load = (f) => $.NSBitmapImageRep.imageRepWithData($.NSData.dataWithContentsOfFile(f)); // by content, not by file name
const win = (id) => app.windows.byId(id);
const ops = {
  js: ({ win: w, code }) => { const r = app.doJavaScript(code, { in: win(w).currentTab }); return r === undefined ? null : r; },
  ids: () => app.windows.id(),
  open({ url, bounds }) {
    const before = app.windows.id();
    app.Document().make();
    let id; for (let i = 0; i < 40 && !id; i++) { id = app.windows.id().find((x) => !before.includes(x)); if (!id) delay(0.05); }
    if (!id) throw new Error("Safari did not open a window");
    if (bounds) win(id).bounds = bounds;
    if (url) win(id).currentTab.url = url;
    return id;
  },
  go: ({ win: w, url }) => { win(w).currentTab.url = url; },
  info: ({ win: w }) => { const x = win(w); return { url: x.currentTab.url(), title: x.currentTab.name(), bounds: x.bounds(), minimized: x.miniaturized(), tabs: x.tabs.length }; },
  state: ({ win: w }) => { const x = win(w); return { bounds: x.bounds(), minimized: x.miniaturized() }; },
  minimize: ({ win: w, on }) => { if (win(w).miniaturized() !== on) win(w).miniaturized = on; },
  bounds: ({ win: w, bounds }) => { win(w).bounds = bounds; },
  front: ({ win: w }) => { win(w).miniaturized = false; win(w).index = 1; app.activate(); },
  close: ({ win: w }) => { win(w).close(); },
  // Cut a piece out of a picture and scale it. Coordinates start at the top left, in pixels.
  draw({ from, to, x, y, w, h, W, H, type, quality }) {
    const img = load(from); const ih = Number(img.pixelsHigh), iw = Number(img.pixelsWide);
    img.setSize($.NSMakeSize(iw, ih));
    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, W, H, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
    $.NSGraphicsContext.saveGraphicsState; const g = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep); $.NSGraphicsContext.setCurrentContext(g); g.setImageInterpolation($.NSImageInterpolationHigh);
    img.drawInRectFromRectOperationFractionRespectFlippedHints($.NSMakeRect(0, 0, W, H), $.NSMakeRect(x, ih - y - h, w, h), $.NSCompositingOperationCopy, 1, false, $());
    g.flushGraphics; $.NSGraphicsContext.restoreGraphicsState;
    const props = $.NSMutableDictionary.dictionary; if (type === "jpeg") props.setObjectForKey($(quality || 0.85), $.NSImageCompressionFactor);
    if (!rep.representationUsingTypeProperties(type === "jpeg" ? $.NSBitmapImageFileTypeJPEG : $.NSBitmapImageFileTypePNG, props).writeToFileAtomically(to, true)) throw new Error("could not write the picture");
  },
  // Put pictures of the same width under each other (a full page is taken screen by screen).
  stack({ parts, to, W, H, type, quality }) {
    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, W, H, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
    const g = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep); $.NSGraphicsContext.setCurrentContext(g);
    for (const p of parts) { const img = load(p.file); const h = Number(img.pixelsHigh); img.setSize($.NSMakeSize(img.pixelsWide, h)); img.drawInRect($.NSMakeRect(0, H - p.y - h, W, h)); }
    g.flushGraphics; const props = $.NSMutableDictionary.dictionary; if (type === "jpeg") props.setObjectForKey($(quality || 0.88), $.NSImageCompressionFactor);
    rep.representationUsingTypeProperties(type === "jpeg" ? $.NSBitmapImageFileTypeJPEG : $.NSBitmapImageFileTypePNG, props).writeToFileAtomically(to, true);
  },
};
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput, output = $.NSFileHandle.fileHandleWithStandardOutput; let buf = "";
  for (;;) {
    const d = input.availableData; if (!Number(d.length)) return;
    buf += $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding).js; let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line) continue; const q = JSON.parse(line); let a;
      try { const r = ops[q.op](q); a = { id: q.id, r: r === undefined ? null : r }; } catch (e) { a = { id: q.id, e: String(e.message || e), n: e.errorNumber }; }
      output.writeData($(ascii(JSON.stringify(a)) + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
    }
  }
}
