import { Vectorscope } from './scope.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bridge as app } from '../bridge.js';
import { Dropdown, Icon, Modal, PanelHandle } from './ui.jsx';
import { Slider } from './slider.jsx';
import { CurveEditor } from './curve.jsx';
import { BRUSH_DEFAULT, MASK_OPTIONS_DEFAULT, MaskAdjust, MaskOverlay, MaskPanel, OVERLAY_DEFAULT, maskActions, overlayMenu, maskView, useStored } from './masks.jsx';
import { AiDenoise, useAiInstall, useAiMasks } from './ai.jsx';
import { MoodPanel, useMoodGrade } from './mood.jsx';
import { BUILT_IN, GLOW_BUILT_IN, CopyDialog, PresetPanel } from './copy.jsx';
import { fileItems, fromMenuBar, openMenu, photoLabel, ratingMenu } from './menu.jsx';
import { copyActions } from '../cull/copies.js';
import { applyTo, pick as pickSettings } from '../develop/copy.js';
import { MASK_EDGE, POINT_DEFAULT, forgetMaskImages, newId } from '../develop/masks.js';
import { toggle, useLayout } from '../layout.js';
import { ExportedTag, Filmstrip, photoRating } from './cull.jsx';
import { fileKind, imgUrl, ROTATION } from '../cull/previews.js';
import { inFilter, STAR_FILTERS } from '../cull/filter.js';
import { cachedFolder, startAt, startId, useFolder, usePosition, useStripPick } from '../cull/folder.js';
import { keepThumb, pixelsToBlob, thumbSize } from '../develop/thumbs.js';
import { thumbBuilder } from '../develop/thumbbuilder.js';
import { edited, keepSettings, session } from '../develop/session.js';
import { createSaver } from '../develop/saver.js';
import { RESERVED_KEYS, keyLabel, normKey, ratingForKey, ratingKeys, zoomKey } from '../cull/keys.js';
import {
  COLORS, COLOR_HUES, CURVE_PRESETS, PROFILES, SECTIONS, SLIDER, SLIDERS, TONE_MAPPERS, VIGNETTE_STYLES, WB_PRESETS,
  curveName, defaults, editedFrom, fromXmp, isEdited, rememberProfile, resetSection, sectionEdited, toXmp,
} from '../develop/params.js';
import { asShotTempTint, inv3 } from '../develop/color.js';
import { adobeRendering } from '../develop/adobe.js';
import { Geometry, Renderer, ap, cameraTransform, tempTintFor, constrainedCrop, fitScale, lookFor, mat, mm, outToFrame, parseFrame, sourceMap } from '../develop/renderer.js';
import { lightGraphics } from '../develop/graphics.js';
import { engineKind, ensureEngine, watchResets } from '../develop/gpu/engine.js';
import { ExportModal } from './export.jsx';
import { LookPicker } from './looks.jsx';
import { loadLook, lookPending } from '../develop/looks.js';
import { activeToneMap } from '../develop/tonemap.js';
import { DEFAULT_STYLE, GLOW_STYLES } from '../develop/glow.js';
import { useRetouch } from './retouch.jsx';
import { screenColorOn, screenProfile } from '../develop/icc.js';
import { RetouchStage } from './rtstage.jsx';
import { OptionsBar, RetouchPanels, ToolRail } from './rtpanels.jsx';
import { MenuBar, RetouchDialogs } from './rtmenus.jsx';
import { findSpotSource, layersFromText, sourceRegions, visibleLayers } from '../develop/retouch.js';
import { forgetPlacedImages, setLayerUrls } from '../develop/raster.js';
import { greyPixels, psdLayers } from '../develop/psdlayers.js';
import { NewDocDialog, RetouchEmpty, copyToRetouch, openIntoRetouch, retouchFolder, saveOnOpen, takePending, useAutosave } from './rtdocs.jsx';
import { forgetSelectionImages } from '../develop/selection.js';

// The Develop tab: the full RAW file with Lightroom-style controls. Edits are
// never written into the photo: they're saved, as Lightroom's own settings,
// in the .xmp file next to it (with the star rating), and Lightroom applies
// them when it imports the photo or reads its metadata again.

const TRANSFORM_KEYS = ['perspVertical', 'perspHorizontal', 'perspRotate', 'perspAspect', 'perspScale', 'perspX', 'perspY', 'distortion', 'lensProfile'];
const META_WINDOW = 20;
// Stands in for a photo's as-shot colour when it isn't decoded (see applyPart).
const NO_AS_SHOT = { temp: 5500, tint: 0 };
const NO_SUGGESTIONS = {};
const HISTORY_PHOTOS = 60;
// The RAW data stays in memory a while after leaving, so coming straight back is instant.
const RELEASE_AFTER = 120000;
// A Photoshop document's layers read their pixels from the document (raster.js).
setLayerUrls((file, i) => app?.develop.psdLayerUrl(file, i));
let releaseTimer = 0;
// Outlives the view, so a save still pending when Develop closes is written.
let saveFailed = () => {};
const saver = createSaver((sidecar, s) => app.develop.save(sidecar, toXmp(s)), {
  unsaved: session.unsaved,
  onError: (p, err) => saveFailed(p, err),
});

let rtDir = null; // the Retouch documents folder, once known

export function DevelopView({ store, onCull, mode = 'develop', onMode, space }) {
  const retouch = mode === 'retouch';
  // Retouch's own documents (rtdocs.jsx), apart from the folder open in Culling.
  const docs = space === 'retouch';
  const bridge = app?.cull;
  const { state, actions } = store;
  const [docsDir, setDocsDir] = useState(rtDir);
  const [docsErr, setDocsErr] = useState('');
  useEffect(() => {
    if (docs && !docsDir && app) retouchFolder().then((d) => { rtDir = d; setDocsDir(d); }, (e) => setDocsErr(e.message || String(e)));
  }, []);
  const folder = docs ? docsDir : state.cull?.folder;
  const keys = ratingKeys(state.settings);
  const zKey = zoomKey(state.settings);

  // Coming from Culling: its photo list, at once (open() reads the folder again quietly).
  const [seen] = useState(() => cachedFolder(folder));
  const [currentId, setCurrentId] = useState(() => startId(seen, state.cull?.positions));
  const [opened, setOpened] = useState(null); // { id, info, asShot } | { id, error }
  const [s, setS] = useState(null);
  const [crop, setCrop] = useState(false);
  const [cropOverlay, setCropOverlayState] = useState(() => { try { return localStorage.getItem('flightroom-crop-overlay') || 'always'; } catch { return 'always'; } });
  const setCropOverlay = (v) => { setCropOverlayState(v); try { localStorage.setItem('flightroom-crop-overlay', v); } catch {} };
  const [before, setBefore] = useState(false);
  const [clip, setClip] = useState(false);
  const [toast, setToast] = useState('');
  const [exporting, setExporting] = useState(null); // modal state
  const [clipboard, setClipboard] = useState(null); // { part, groups }
  const [copyGroups, setCopyGroups] = useStored('flightroom-copy-groups', { groups: null });
  const [dialog, setDialog] = useState(null); // 'copy' | 'preset' | 'newdoc'
  const [presets, setPresets] = useStored('flightroom-presets', { list: [], open: true });
  const [hoverPreset, setHoverPreset] = useState(null);
  const [hoverLook, setHoverLook] = useState(null); // a look tile under the pointer: shown on the photo
  // Color grading wheels hidden with their eye (Lightroom's), for the view only.
  const [gradeHidden, setGradeHidden] = useState(() => new Set());
  const [picking, setPicking] = useState(false); // 'wb' (white balance selector) | 'point' (a mask's Point Color)
  const [sel, setSelState] = useState(null); // selected mask and part: { mask, part }
  const [overlay, setOverlay] = useStored('flightroom-mask-overlay-2', OVERLAY_DEFAULT);
  const [brush, setBrush] = useStored('flightroom-brush', BRUSH_DEFAULT);
  const stageApi = useRef({});
  const geoCache = useRef(null);
  const rxRef = useRef(null);
  const settingsCache = useRef(session.settings);
  const history = useRef(session.history);
  const dirty = useRef(false);
  const shownMemo = useRef(null);

  // Shared with Culling; its "Likely rejects" is Culling's own.
  const [filter, setFilter] = useState(() => (seen?.filter && seen.filter !== 'rejects' ? seen.filter : 'all')); // see inFilter
  // Same folder and position as the Culling tab.
  const { list, setList, meta, requestMeta, open: readFolder } = useFolder(bridge, folder, seen, filter, (res) => setCurrentId(res.photos[startAt(res, state.cull?.positions)]?.id ?? null));
  const layout = useLayout();
  // The crop tool lives in the right panel, so cropping shows the panel.
  useEffect(() => { if (crop && !layout.panel) toggle('panel'); }, [crop]);
  // Masking and cropping take turns.
  const setSel = (v) => { setSelState(v); if (v) setCrop(false); };
  useEffect(() => { if (crop) setSelState(null); }, [crop]);
  const allPhotos = list?.photos || [];
  const photos = useMemo(() => (filter === 'all' ? allPhotos : allPhotos.filter((p) => inFilter(filter, photoRating(p, meta[p.id])))),
    [allPhotos, meta, filter]);
  // The current photo is tracked by id. If it drops out of the star filter
  // (rated lower), the one now in its place is shown.
  // Counted once per rating change, not on every slider move.
  const starOptions = useMemo(() => [{ value: 'all', label: 'All photos', hint: allPhotos.length },
    ...[['rated', 'Rated'], ['unrated', 'Unrated'], ...STAR_FILTERS].map(([k, label]) => ({ value: k, label, hint: allPhotos.filter((p) => inFilter(k, photoRating(p, meta[p.id]))).length }))], [allPhotos, meta]);
  const lastIndex = useRef(0);
  let index = photos.findIndex((p) => p.id === currentId);
  if (index < 0) index = Math.min(lastIndex.current, Math.max(0, photos.length - 1));
  lastIndex.current = index;
  const photo = photos[index];
  // Filmstrip photos selected with the current one (Ctrl/Shift+click, Ctrl+A).
  const { picked, setPicked, selectInStrip } = useStripPick(photos, index, (i) => go(i));

  usePosition(actions, list?.folder, photo ? allPhotos.findIndex((p) => p.id === photo.id) : -1);
  // A Retouch document just made or opened: shown as soon as the list has it.
  useEffect(() => {
    const id = docs && takePending(list?.photos);
    if (id) { setFilter('all'); setCurrentId(id); }
  }, [list]);
  useEffect(() => {
    if (!photo) return;
    requestMeta([photo.id, ...photos.slice(Math.max(0, index - 3), index + META_WINDOW).map((p) => p.id)]);
  }, [photo?.id, photos, requestMeta]);

  // Free the graphics card's copy of the photo on leaving the tab, with the
  // pictures kept for drawing it (mask images, placed pictures, selections),
  // and the RAW data a while after (coming straight back doesn't decode it again).
  useEffect(() => {
    clearTimeout(releaseTimer);
    return () => {
      dropStage();
      forgetMaskImages(); forgetPlacedImages(); forgetSelectionImages();
      releaseTimer = setTimeout(() => app?.develop.close(), RELEASE_AFTER);
    };
  }, []);

  // Open the current photo: decode its RAW and read its saved settings.
  useEffect(() => {
    if (!photo) return;
    setCrop(false);
    setSelState(null);
    rxRef.current?.reset();
    let live = true;
    setOpened((o) => (o?.id === photo.id ? o : { id: photo.id, loading: true }));
    app.develop.open(photo).then((info) => {
      if (!live) return;
      if (info.error) { setOpened({ id: photo.id, error: info.error }); setS(null); return; }
      const asShot = asShotTempTint(info);
      setOpened({ id: photo.id, info, asShot });
      // Settings whose save failed are saved again.
      dirty.current = session.unsaved.has(photo.id);
      let st = settingsCache.current.get(photo.id);
      if (!st) {
        st = fromXmp(info.settings, info.curves, asShot, info.own, info.look);
        // A JPEG, PNG or Photoshop document is already sharpened and clean: Lightroom starts those at 0.
        if (info.rendered) {
          if (info.settings?.Sharpness == null) st.sharpen = 0;
          if (info.settings?.ColorNoiseReduction == null) st.nrColor = 0;
        }
      }
      // A Photoshop document Flightroom saved: its layers as they were (Retouch's own, all editable).
      const fresh = !settingsCache.current.has(photo.id);
      const saved = info.psd?.saved;
      if (fresh && saved?.ok && info.own?.Layers == null) st = { ...st, layers: layersFromText(saved.layers) };
      setS(st);
      rxRef.current?.reset(st.layers);
      // A Photoshop document opened for the first time, or changed in Photoshop since
      // Flightroom saved it: its layers rebuilt in Retouch.
      const changed = !!saved && !saved.ok;
      if (info.psd && fresh && (changed || (!saved && info.own?.Layers == null)) && info.psd.layers.length) {
        if (docs) saveOnOpen(photo.id);
        psdLayers(info.psd, (i) => greyPixels(app.develop.psdMaskUrl(photo.id, i))).then((layers) => {
          if (!live || !layers.length) return;
          if (changed) dirty.current = true;
          setS((old) => (old && (changed || !old.layers?.length) ? { ...old, layers } : old));
          rxRef.current?.reset(layers);
          const notes = info.psd.notes || [];
          const more = notes.length > 2 ? ` and ${notes.length - 2} more` : '';
          setToast(`${layers.length} Photoshop layer${layers.length === 1 ? '' : 's'} opened in Retouch${notes.length ? `. Not carried over: ${notes.slice(0, 2).join('; ')}${more}` : ''}`);
        });
      }
    });
    return () => { live = false; };
  }, [photo?.id]);

  // Save edits to the sidecar shortly after the last change. Moving to another
  // photo or leaving Develop writes a pending save at once (closing the window
  // starts it too, though the window may be gone before it finishes).
  useEffect(() => {
    if (!s || !opened?.info || !photo || opened.id !== photo.id) return;
    if (dirty.current) saver.schedule(photo.id, photo.sidecar, s);
    keepSettings(photo.id, s, dirty.current);
  }, [s]);
  useEffect(() => { saver.flush(); }, [photo?.id]);
  useEffect(() => {
    saveFailed = (p, err) => setToast(`Couldn't save the edit to ${p.sidecar.split(/[\\/]/).pop()}: ${err?.message || err}`);
    const flush = () => saver.flush();
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); saveFailed = () => {}; saver.flush(); };
  }, []);

  // Changes settings. Rapid changes of the same thing (dragging a slider) share
  // one undo step; `label` names it in Retouch's History panel.
  const update = useCallback((patch, label = 'Develop Settings') => {
    if (!photo) return;
    setS((old) => {
      if (!old) return old;
      const h = history.current.get(photo.id) || { past: [], future: [], pastL: [], futureL: [], last: 0 };
      if (Date.now() - h.last > 600 || h.pastL.at(-1) !== label) {
        h.past.push(old); h.pastL.push(label);
        if (h.past.length > 100) { h.past.shift(); h.pastL.shift(); }
      }
      h.last = Date.now();
      h.future = []; h.futureL = [];
      // Most recently edited last; the oldest photos' history goes first.
      history.current.delete(photo.id);
      history.current.set(photo.id, h);
      if (history.current.size > HISTORY_PHOTOS) history.current.delete(history.current.keys().next().value);
      dirty.current = true;
      return typeof patch === 'function' ? patch(old) : { ...old, ...patch };
    });
  }, [photo?.id]);

  const undo = (redo = false) => {
    const h = history.current.get(photo?.id);
    if (!h) return;
    const from = redo ? h.future : h.past, to = redo ? h.past : h.future;
    const fromL = redo ? h.futureL : h.pastL, toL = redo ? h.pastL : h.futureL;
    if (!from.length) return;
    setS((cur) => { if (!from.length) return cur; to.push(cur); toL.push(fromL.pop()); dirty.current = true; h.last = 0; return from.pop(); });
  };
  // History: every state of this photo, oldest first; jump(i) goes to one.
  const hist = history.current.get(photo?.id);
  const historyView = hist && {
    states: [hist.past.length >= 100 ? 'Earlier' : 'Open', ...hist.pastL, ...[...hist.futureL].reverse()],
    at: hist.past.length,
    jump: (i) => setS((cur) => {
      const all = [...hist.past, cur, ...[...hist.future].reverse()], labels = [...hist.pastL, ...[...hist.futureL].reverse()];
      if (i < 0 || i >= all.length) return cur;
      hist.past = all.slice(0, i); hist.pastL = labels.slice(0, i);
      hist.future = all.slice(i + 1).reverse(); hist.futureL = labels.slice(i).reverse();
      hist.last = 0;
      dirty.current = true;
      return all[i];
    }),
  };

  // Develop's reset leaves Retouch layers alone (they're a separate piece of work).
  const reset = () => opened?.asShot && update((old) => ({ ...defaults(opened.asShot), masksOwned: old.masksOwned, layers: old.layers }));

  // White balance from a camera colour that should look neutral (the selector, Auto).
  const wbFrom = (camRgb, name) => {
    const info = opened?.info;
    if (!info || !camRgb || camRgb.some((v) => !(v > 0))) { setToast('Pick a spot that isn\'t pure black or clipped'); return; }
    const t = tempTintFor(info, s?.profile, camRgb);
    const temp = Math.min(50000, Math.max(2000, Math.round(t.temp / 50) * 50)), tint = Math.min(150, Math.max(-150, Math.round(t.tint)));
    update({ wb: name, temp, tint });
  };
  const autoWb = () => wbFrom(stageApi.current.average?.(), 'Auto');
  const pick = (camRgb) => { setPicking(false); wbFrom(camRgb, 'Custom'); };
  // Point Color: the colour clicked, as shown (hue in degrees, saturation and brightness 0-1).
  const pickPoint = (rgb) => {
    setPicking(false);
    if (!selMask || !rgb) return;
    const mx = Math.max(...rgb), mn = Math.min(...rgb), d = mx - mn;
    let h = 0;
    if (d > 1e-5) h = mx === rgb[0] ? ((rgb[1] - rgb[2]) / d + 6) % 6 : mx === rgb[1] ? (rgb[2] - rgb[0]) / d + 2 : (rgb[0] - rgb[1]) / d + 4;
    acts.change(selMask.id, { point: { ...POINT_DEFAULT, ...selMask.point, h: h * 60, s: mx > 0 ? d / mx : 0, v: mx } });
  };
  // Auto tone: exposure for a good middle, then pull in clipping highlights and lift crushed shadows.
  const autoTone = () => {
    const st = stageApi.current.stats?.(s);
    if (!st) return;
    const look = lookFor(opened?.info, s);
    const base = look.auto ?? look.exposure;
    const exposure = Math.round(Math.min(4, Math.max(-4, Math.log2(0.17 / st.median) - base)) * 20) / 20;
    const k = 2 ** (exposure + base);
    const hiStops = Math.log2(Math.max(st.p99 * k, 1e-4));
    const loStops = Math.log2(Math.max(st.p02 * k, 1e-5));
    const r = (v) => Math.round(Math.min(100, Math.max(-100, v)));
    update({
      exposure,
      contrast: r(st.spread < 6 ? 10 : st.spread > 9 ? -10 : 0),
      highlights: r(hiStops > -0.3 ? -(hiStops + 0.3) * 35 : 0),
      shadows: r(loStops < -6 ? (-6 - loStops) * 12 : 0),
      whites: r(hiStops < -0.8 ? (-0.8 - hiStops) * 20 : 0),
      blacks: r(loStops > -5 ? -(loStops + 5) * 10 : -5),
    });
  };
  const copy = () => { if (s) setDialog('copy'); };
  // The photos an action applies to: the current one and any picked in the filmstrip.
  const targets = () => (picked.size ? photos.filter((p) => p.id === photo?.id || picked.has(p.id)) : photo ? [photo] : []);
  // Puts settings onto photos. Others than the one on screen get them written
  // straight to their sidecars, without decoding their RAW files.
  const applyPart = async (part, what) => {
    const list = targets();
    const changed = [];
    let n = 0;
    for (const p of list) {
      if (p.id === photo?.id) {
        if (opened?.asShot) { update((old) => applyTo(old, part, opened.asShot)); n++; }
        continue;
      }
      // After any save of this photo still on its way, so it reads (and keeps) that.
      await saver.idle(p.sidecar);
      const res = await saver.queue(p.sidecar, async () => {
        const saved = await app.develop.read(p);
        if (saved?.error) return { skip: true };
        // Its as-shot colour isn't known without decoding; "As Shot" is written as just that.
        const base = settingsCache.current.get(p.id) || fromXmp(saved.settings, saved.curves, NO_AS_SHOT, saved.own, saved.look);
        const out = toXmp(applyTo(base, part, null));
        if (out.set.WhiteBalance === 'As Shot') { delete out.set.Temperature; delete out.set.Tint; out.remove.push('Temperature', 'Tint'); }
        return app.develop.save(p.sidecar, out);
      });
      if (res?.skip) continue;
      if (res?.error) { setToast(`Couldn't save ${p.name}: ${res.error}`); return; }
      settingsCache.current.delete(p.id);
      history.current.delete(p.id);
      session.unsaved.delete(p.id);
      edited(p.id);
      changed.push(p);
      n++;
    }
    // Their filmstrip thumbnails are made again, in the background.
    if (changed.length) {
      const ids = new Set(changed.map((p) => p.id));
      setList((l) => (l?.photos ? { ...l, photos: l.photos.map((x) => (ids.has(x.id) ? { ...x, developed: true } : x)) } : l));
      builder.current?.redo(changed.map((p) => ({ ...p, developed: true })));
    }
    setToast(n > 1 ? `${what} ${n} photos` : `${what} this photo`);
  };
  const paste = () => clipboard && applyPart(clipboard.part, 'Settings pasted to');
  const applyPreset = (p) => { setHoverPreset(null); applyPart(p.part, `${p.name} applied to`); };

  // Developed thumbnails for the filmstrip, made in the background for photos
  // edited before (here or in Lightroom) that have none for their sidecar as it is.
  const builder = useRef(null);
  const quietSince = useRef(0);
  const loadingRef = useRef(false);
  loadingRef.current = !!opened?.loading;
  useEffect(() => {
    if (!app) return;
    const b = thumbBuilder({ busy: () => document.hidden || loadingRef.current || performance.now() - quietSince.current < 1500 });
    builder.current = b;
    const mark = (e) => { if (e.type !== 'pointermove' || e.buttons) quietSince.current = performance.now(); };
    const evs = ['pointerdown', 'pointermove', 'keydown', 'wheel'];
    for (const ev of evs) window.addEventListener(ev, mark, { capture: true, passive: true });
    return () => { b.stop(); builder.current = null; for (const ev of evs) window.removeEventListener(ev, mark, { capture: true }); };
  }, []);
  useEffect(() => {
    if (!app || !photos.length) return;
    const t = setTimeout(async () => {
      const want = photos.filter((p) => p.developed);
      if (!want.length) return;
      const missing = await app.cull.developedMissing(want);
      if (missing?.error || !builder.current) return;
      const at = new Map(photos.map((p, i) => [p.id, i]));
      const here = at.get(currentId) ?? 0;
      const set = new Set(missing);
      builder.current.want(want.filter((p) => set.has(p.id)).sort((a, b) => Math.abs(at.get(a.id) - here) - Math.abs(at.get(b.id) - here)));
    }, 2000);
    return () => clearTimeout(t);
  }, [list?.folder, photos.length, filter]);

  // Virtual copies (Ctrl+' as in Lightroom): a copy starts with the photo's settings and opens.
  const copies = copyActions({
    cull: bridge, setList, toast: setToast, saved: (p) => saver.idle(p.sidecar),
    show: (c) => { if (filter !== 'all' && !inFilter(filter, photoRating(c, meta[c.id]))) setFilter('all'); setCurrentId(c.id); },
    forget: (p) => { settingsCache.current.delete(p.id); history.current.delete(p.id); session.unsaved.delete(p.id); session.edited.delete(p.id); },
  });

  // Right-click on the photo or a filmstrip photo, as in Lightroom. A photo
  // outside the selection becomes the current one first; `onStage` adds the view items.
  const photoMenu = (e, p, i, onStage) => {
    if (!p) return;
    const inPick = picked.size > 1 && picked.has(p.id);
    if (!inPick && p.id !== photo?.id) selectInStrip(i);
    const many = inPick ? picked.size : 0;
    const ready = !!s && p.id === photo?.id;
    const preset = (x) => ({ label: x.name, onClick: () => applyPreset(x) });
    openMenu(e, [
      { heading: many ? `${many} photos selected` : photoLabel(p) },
      ratingMenu(many ? undefined : photoRating(p, meta[p.id]), (r) => (many ? targets().forEach((x) => rate(x, r)) : rate(p, r)), keys),
      {
        label: 'Develop settings', icon: 'sliders', items: [
          { label: 'Copy settings…', hint: 'Ctrl+C', disabled: !s, onClick: copy },
          { label: many ? `Paste settings to ${many} photos` : 'Paste settings', hint: 'Ctrl+V', disabled: !clipboard, onClick: paste },
          '-',
          { label: 'Auto tone', disabled: !ready || retouch, onClick: autoTone },
          { label: 'Auto white balance', disabled: !ready || retouch, onClick: autoWb },
          '-',
          { label: 'Reset all settings', disabled: !ready, onClick: reset },
        ],
      },
      {
        label: many ? `Apply preset to ${many} photos` : 'Apply preset', icon: 'palette', disabled: !s, items: [
          ...(presets.list.length ? [{ heading: 'Yours' }, ...presets.list.map(preset), '-'] : []),
          { heading: 'Flightroom' }, ...BUILT_IN.map(preset),
          { heading: 'Glow' }, ...GLOW_BUILT_IN.map(preset),
        ],
      },
      '-',
      !many && { label: 'Create virtual copy', icon: 'copy', hint: "Ctrl+'", disabled: !p.raw, onClick: () => copies.make(p) },
      !many && p.copy && { label: 'Remove virtual copy…', icon: 'trash', danger: true, onClick: () => copies.askRemove(p) },
      '-',
      ...(onStage && !retouch ? [
        { label: 'Before / after', hint: '\\', checked: before, disabled: !s, onClick: () => setBefore((b) => !b) },
        { label: 'Show clipping', hint: 'J', checked: clip, onClick: () => setClip((c) => !c) },
        { label: 'Crop and straighten', hint: 'R', checked: crop, disabled: !s, onClick: () => setCrop((c) => !c) },
        { label: 'Mask overlay', icon: 'mask', items: overlayMenu(overlay, setOverlay) },
        { label: 'Zoom in / fit', hint: keyLabel(zKey), onClick: () => stageApi.current.toggleZoom?.() },
        '-',
      ] : []),
      onMode && { label: retouch ? 'Back to Develop' : docs ? 'Back to Retouch' : 'Edit in Retouch', icon: retouch ? 'develop' : 'layers', hint: 'Ctrl+E', disabled: !s || copying, onClick: switchMode },
      onCull && { label: 'Show in Culling', icon: 'photo', hint: 'G', onClick: onCull },
      { label: many ? `Export ${many} photos…` : 'Export…', icon: 'export', hint: 'Ctrl+Shift+E', disabled: !s, onClick: () => setExporting({}) },
      '-',
      !many && fileItems(p, app.reveal)[0],
      !many && fileItems(p, app.reveal)[1],
    ]);
  };

  // Retouch: right-click on the picture, as in Photoshop (what a selection can do when there's one).
  const retouchMenu = (e) => {
    if (!s || !info) return;
    const sel = !!rxRef.current?.selection;
    openMenu(e, fromMenuBar(rxRef.current.menus, sel ? [
      'Select/Deselect', 'Select/Inverse', 'Select/Modify/Feather…', 'Select/Transform Selection', '-',
      'Layer/New/Layer Via Copy', 'Layer/New/Layer Via Cut', '-',
      'Edit/Free Transform', 'Edit/Fill…', 'Edit/Stroke…', 'Edit/Content-Aware Fill', '-',
      'Select/Save Selection…',
    ] : [
      'Edit/Undo', 'Edit/Redo', '-',
      'Select/All', 'Select/Reselect', 'Select/Subject', 'Select/Sky', '-',
      'Edit/Free Transform', 'Layer/New/Layer…', 'Layer/New/Layer Via Copy', 'Layer/New Adjustment Layer', '-',
      ['File/Export…', 'Export…'], ['File/Close (back to Develop)', 'Back to Develop'],
    ]));
  };

  const rate = useCallback(async (p, rating) => {
    if (!p) return;
    const before = p.rating;
    const set = (r) => setList((l) => ({ ...l, photos: l.photos.map((x) => (x.id === p.id ? { ...x, rating: r } : x)) }));
    set(rating);
    const res = await bridge.rate(p, rating);
    if (res?.error) { set(before); setToast(`Couldn't save the rating: ${res.error}`); }
    else setToast(rating ? `${'★'.repeat(rating)} saved` : 'Rating cleared');
  }, [bridge]);

  // Which way you're going through the photos: the next one that way is decoded ahead.
  const way = useRef(1);
  const go = (i) => {
    if (!photos.length) return;
    if (i !== index) way.current = i < index ? -1 : 1;
    setCurrentId(photos[Math.max(0, Math.min(photos.length - 1, i))].id);
  };

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2200); return () => clearTimeout(t); }, [toast]);

  const selMask = sel && s?.masks?.find((m) => m.id === sel.mask);
  const selPart = selMask && (selMask.parts.find((p) => p.id === sel.part) || selMask.parts[0]);
  const [maskOptions, setMaskOptions] = useStored('flightroom-mask-options', MASK_OPTIONS_DEFAULT);
  const acts = maskActions(s, update, sel, setSel, maskOptions);
  const [ensureAi, aiDialog] = useAiInstall();
  const aiMasks = useAiMasks({ photo, picture: () => stageApi.current.aiPicture?.(), acts, ensure: ensureAi, toast: setToast });
  const mood = useMoodGrade({ photo, s, update, stage: stageApi, aiMasks, ensure: ensureAi, toast: setToast });
  const editing = selMask && !before && !crop;
  const picker = picking === 'wb' ? { tip: 'Click something white or grey to set the white balance (Esc to cancel)', fn: pick }
    : picking === 'point' && selMask ? { tip: 'Click a colour in the photo to change it with Point Color (Esc to cancel)', shown: true, fn: pickPoint } : null;

  // Retouch: Photoshop's tools, layers, selections, menus and keys (retouch.jsx).
  const info = photo && opened?.id === photo.id ? opened.info : null;
  const geo = info && (geoCache.current?.info === info ? geoCache.current.geo : (geoCache.current = { info, geo: new Geometry(info.width, info.height, info.orientation, info.lens) }).geo);
  // Retouch documents: a new one, a picture or Photoshop file opened as one, and
  // Develop's "Edit in Retouch" (a copy of the photo, developed, as a document).
  const docFailed = (e) => setToast(`Couldn't open that in Retouch: ${e?.message || e}`);
  const newDoc = () => setDialog('newdoc');
  const openDoc = () => openIntoRetouch().then((path) => { if (path) readFolder(folder); }, docFailed);
  const [copying, setCopying] = useState(false);
  const toRetouch = async () => {
    if (!s || !info || copying) return;
    // Layers made on the photo itself before Retouch had its own documents stay editable there.
    if (info.own?.Layers != null && s.layers?.length) { onMode('retouch'); return; }
    setCopying(true);
    setToast(info.rendered ? 'Opening a copy in Retouch…' : 'Developing a copy for Retouch…');
    try {
      saver.flush();
      // A picture is copied as it is unless Develop changed it (a RAW is always developed).
      const base = fromXmp({}, null, opened.asShot, {}, info.look);
      if (info.rendered) { base.sharpen = 0; base.nrColor = 0; }
      await copyToRetouch(photo, info, s, editedFrom(s, base));
      setToast('');
      onMode('retouch', 'retouch');
    } catch (e) { docFailed(e); } finally { setCopying(false); }
  };
  // Ctrl+E, the menu and the Develop / Retouch switch.
  const switchMode = () => (retouch ? onMode('develop') : docs ? onMode('retouch') : toRetouch());
  useAutosave(docs, photo, info, s, !!info, setToast);

  const rx = useRetouch({
    s, update, undo, info, geo, photo, stage: stageApi, toast: setToast, onMode, setCrop, autoTone,
    ...(docs ? { newDoc, openDoc } : {}),
    aiMasks,
    exportNow: () => s && setExporting({}),
    revert: () => update((old) => ({ ...old, layers: [] }), 'Revert'),
    cropTo: (b) => {
      if (!b || !geo) return;
      update({ crop: geo.toCrop({ cx: ((b[0] + b[2]) / 2) * geo.ow, cy: ((b[1] + b[3]) / 2) * geo.oh, hw: ((b[2] - b[0]) / 2) * geo.ow, hh: ((b[3] - b[1]) / 2) * geo.oh, angle: 0 }) }, 'Crop');
    },
  });
  // Retouch: pictures pasted (Ctrl+V) or dropped on the window are placed as layers.
  useEffect(() => {
    if (!retouch) return undefined;
    const typing = (e) => /^(INPUT|TEXTAREA)$/.test(e.target?.tagName) || e.target?.isContentEditable;
    const onPaste = (e) => { if (!typing(e)) rxRef.current.onPaste(e); };
    const files = (e) => [...(e.dataTransfer?.items || [])].some((it) => it.kind === 'file');
    const over = (e) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
    const drop = (e) => { if (!files(e)) return; e.preventDefault(); rxRef.current.placeFiles(e.dataTransfer.files); };
    document.addEventListener('paste', onPaste);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => { document.removeEventListener('paste', onPaste); document.removeEventListener('dragover', over); document.removeEventListener('drop', drop); };
  }, [retouch]);
  rxRef.current = rx;
  useEffect(() => { if (retouch) { setCrop(false); setSelState(null); setPicking(false); } }, [retouch]);

  // Keyboard, as in Lightroom where it makes sense.
  useEffect(() => {
    const onKey = (e) => {
      if (exporting || dialog || (retouch && rx.dialog)) return;
      const typing = e.target.closest?.('input[type=text], input[type=number], textarea, select, [contenteditable], .overlay');
      if (typing) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      // Ctrl+Shift+E: Export, as in Lightroom (Retouch has Photoshop's keys).
      if (ctrl && e.shiftKey && k === 'e' && !retouch) { e.preventDefault(); if (s) setExporting({}); return; }
      // Ctrl+E: Develop <-> Retouch (Lightroom's "Edit in Photoshop").
      if (ctrl && k === 'e') { e.preventDefault(); if (s && onMode) switchMode(); return; }
      // Retouch documents: New (Ctrl+N) and Open (Ctrl+O), as in Photoshop.
      if (docs && ctrl && !e.shiftKey && !e.altKey && (k === 'n' || k === 'o')) { e.preventDefault(); if (k === 'n') newDoc(); else openDoc(); return; }
      if (retouch && rx.onKey(e)) return;
      if (retouch && ctrl && (k === 'c' || k === 'v')) return;
      if (retouch && !ctrl && !e.altKey && (k.length === 1 || e.key === 'Delete') && !/^\d$/.test(e.key) && e.key !== '\\' && normKey(e.key) !== zKey) return;
      if (ctrl && e.key === "'") { e.preventDefault(); copies.make(photo); return; }
      if (ctrl && k === 'z') { e.preventDefault(); undo(e.shiftKey); return; }
      if (ctrl && k === 'y') { e.preventDefault(); undo(true); return; }
      if (ctrl && k === 'c') { e.preventDefault(); copy(); return; }
      if (ctrl && k === 'v') { e.preventDefault(); paste(); return; }
      if (ctrl && k === 'a') { e.preventDefault(); setPicked(new Set(photos.map((p) => p.id))); return; }
      if (e.key === 'Escape' && picked.size) { setPicked(new Set()); return; }
      if (ctrl || e.altKey) return;
      if (e.target.type === 'range') e.target.blur();
      if (e.key === '\\') { e.preventDefault(); if (!e.repeat) setBefore((b) => !b); return; }
      if (k === 'j') { setClip((c) => !c); return; }
      if (k === 'w' && ratingForKey(keys, e.key) === undefined) { if (s) setPicking((p) => (p === 'wb' ? false : 'wb')); return; }
      if (k === 'g' && onCull && ratingForKey(keys, e.key) === undefined) { onCull(); return; }
      if (k === 'r') { if (s) setCrop((c) => !c); return; }
      // X while cropping: the ratio between landscape and portrait, as in Lightroom.
      if (k === 'x' && crop && s && geo && ratingForKey(keys, e.key) === undefined) { cropTools(geo, s.crop, (c) => update({ crop: c })).flip(); return; }
      // Masks: K brush, M linear, Shift+M radial, O overlay, H outlines and pins, [ ] or the wheel brush size.
      const free = ratingForKey(keys, e.key) === undefined;
      if (s && free && !before) {
        if (k === 'k') { acts.create('brush'); return; }
        if (k === 'm') { acts.create(e.shiftKey ? 'radial' : 'linear'); return; }
        if (k === 'o') { setOverlay({ show: !overlay.show }); return; }
        if (k === 'h' && selMask) { setOverlay({ pinsHidden: !overlay.pinsHidden }); return; }
        if ((e.key === '[' || e.key === ']') && selPart?.type === 'brush') {
          setBrush({ size: Math.min(100, Math.max(1, brush.size + (e.key === ']' ? 5 : -5))) });
          return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && selMask) { e.preventDefault(); acts.removePart(selMask.id, selPart.id); return; }
      }
      if (e.key === 'Escape') { if (picking) { setPicking(false); return; } if (selMask) { setSel(null); return; } setCrop(false); stageApi.current.unzoom?.(); return; }
      if (e.key === 'Enter' && crop) { setCrop(false); return; }
      if (normKey(e.key) === zKey) { e.preventDefault(); if (!e.repeat && !(retouch && e.key === ' ')) stageApi.current.toggleZoom?.(); return; }
      const r = ratingForKey(keys, e.key);
      if (r !== undefined && !RESERVED_KEYS.includes(e.key)) { e.preventDefault(); if (!e.repeat) rate(photo, r); return; }
      const moves = { ArrowRight: 1, ArrowLeft: -1 };
      if (moves[e.key]) { e.preventDefault(); go(index + moves[e.key]); }
      else if (e.key === 'Home') { e.preventDefault(); go(0); }
      else if (e.key === 'End') { e.preventDefault(); go(photos.length - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!app) {
    return <div className="view"><div className="hero-empty"><div className="hero-icon"><Icon name="develop" size={40} /></div><h2>Develop runs in the desktop app</h2><p className="muted">Open Flightroom on your PC to edit RAW photos.</p></div></div>;
  }

  if (docs && (!folder || list?.error)) {
    return (
      <div className="view"><div className="hero-empty">
        <div className="hero-icon"><Icon name="heal" size={40} /></div>
        <h2>{docsErr || list?.error ? 'The Retouch folder could not be opened' : 'Opening Retouch…'}</h2>
        {(docsErr || list?.error) && <p className="muted">{docsErr || list.error}</p>}
      </div></div>
    );
  }
  if (!folder || list?.error) {
    return (
      <div className="view"><div className="hero-empty">
        <div className="hero-icon"><Icon name="develop" size={40} /></div>
        <h2>{list?.error ? 'That folder could not be opened' : 'Pick a shoot to develop'}</h2>
        <p className="muted">Develop works on the folder open in Culling, so you can rate first and then edit your keepers.</p>
        <button className="btn btn-primary" onClick={async () => { const d = await bridge.pickFolder(); if (d) actions.setCullFolder(d); }}><Icon name="folder" size={16} />Open a folder</button>
      </div></div>
    );
  }

  // What the stage draws. The same object until one of these changes, so an
  // unrelated redraw of this view (a toast, a menu) doesn't draw the photo again.
  const shownFrom = [s, before, hoverPreset, gradeHidden, opened?.asShot, hoverLook];
  if (!shownMemo.current || shownFrom.some((x, i) => x !== shownMemo.current.from[i])) {
    let next = s && before && opened?.asShot ? { ...defaults(opened.asShot), crop: s.crop }
      : s && hoverPreset && opened?.asShot ? applyTo(s, hoverPreset.part, opened.asShot) : s;
    if (next && !before && hoverLook != null) next = { ...next, look: hoverLook, lookAmount: hoverLook === s.look ? s.lookAmount : 100 };
    if (next && !before && gradeHidden.size) {
      next = { ...next };
      for (const k of gradeHidden) { next[`${k}Sat`] = 0; next[`${k}Lum`] = 0; }
    }
    shownMemo.current = { from: shownFrom, value: next };
  }
  const shown = shownMemo.current.value;
  // On the main photo: the mask overlay (when on) and Point Color's Visualize Range.
  const pointView = !!(maskOptions.visualize && selMask?.point);
  const mainMaskView = selMask && (overlay.show || pointView) ? { ...maskView(selMask, overlay), noOverlay: !overlay.show, point: pointView } : null;
  const onDenoised = (amount) => {
    setOpened((o) => (o?.info ? { ...o, info: { ...o.info, denoised: true } } : o));
    update({ aiDenoise: amount });
  };
  const curMeta = photo && meta[photo.id];
  const rating = photo ? photoRating(photo, curMeta) : 0;

  return (
    <div className="develop">
      <header className="cull-bar">
        {docs && <div className="dev-tools rt-docbtns">
          <button className="icon-btn" title="New document (Ctrl+N)" onClick={newDoc}><Icon name="plus" size={16} /></button>
          <button className="icon-btn" title="Open a picture or Photoshop file (Ctrl+O)" onClick={openDoc}><Icon name="folder" size={16} /></button>
        </div>}
        <div className="grow cull-title">
          <div className="cull-folder" title={list?.folder || folder}>{photo ? <>{photoLabel(photo)}<ExportedTag id={photo.id} /></> : (list?.folder || folder).split(/[\\/]/).pop()}</div>
          <div className="cull-sub">{list?.loading ? 'Reading folder…' : `${photos.length ? index + 1 : 0} of ${photos.length}`}</div>
        </div>
        <Dropdown className={`cull-stars${filter !== 'all' ? ' on' : ''}`} value={filter} label={filter === 'all' ? 'Stars…' : undefined} onChange={setFilter} title="Show photos by star rating"
          options={starOptions} />
        {onMode && (
          <div className="seg small dev-mode">
            <button className={retouch ? '' : 'on'} onClick={() => retouch && switchMode()} title={docs ? 'Develop this document: Lightroom-style adjustments under its layers (Ctrl+E)' : 'Develop: Lightroom-style adjustments (Ctrl+E)'}>Develop</button>
            <button className={retouch ? 'on' : ''} disabled={copying} onClick={() => !retouch && switchMode()} title={docs || (info?.own?.Layers != null && s?.layers?.length) ? 'Retouch: layers, brushes, clone and heal (Ctrl+E)' : 'Edit in Retouch: opens a copy of this photo as a Photoshop document (Ctrl+E)'}>Retouch</button>
          </div>
        )}
        <div className="dev-tools">
          {onCull && <button className="icon-btn" onClick={onCull} title="Back to Culling (G)"><Icon name="photo" size={16} /></button>}
          {onCull && <span className="bar-gap" />}
          <button className="icon-btn" title="Undo (Ctrl+Z)" onClick={() => undo()} disabled={!s}><Icon name="undo" size={16} /></button>
          <button className="icon-btn" title="Redo (Ctrl+Y)" onClick={() => undo(true)} disabled={!s}><Icon name="redo" size={16} /></button>
          <button className={`icon-btn${before ? ' on' : ''}`} title={`${before ? 'Showing before' : 'Before / after'} (\\)`} onClick={() => setBefore((b) => !b)} disabled={!s}><Icon name="compare" size={16} /></button>
          {!retouch && <button className={`btn btn-sm${crop ? ' btn-primary' : ''}`} title="Crop and straighten (R)" onClick={() => setCrop((c) => !c)} disabled={!s}><Icon name="crop" size={14} />{crop ? 'Done' : 'Crop'}</button>}
          <button className="btn btn-sm btn-primary" onClick={() => setExporting({})} disabled={!s} title="Export JPEG (Ctrl+Shift+E)"><Icon name="export" size={14} />Export</button>
        </div>
      </header>
      {retouch && s && info && <div className="rt-top"><MenuBar menus={rx.menus} /><OptionsBar rx={rx} /></div>}
      <div className="dev-main">
        {retouch && <aside className="rt-left">{s && info && <ToolRail rx={rx} />}</aside>}
        {!retouch && layout.nav && <aside className="dev-left">
          <MaskPanel presets={(
            <PresetPanel presets={presets.list} open={presets.open} setOpen={(open) => setPresets({ open })} disabled={!s || !info}
              onApply={applyPreset} onHover={setHoverPreset} onNew={() => setDialog('preset')}
              onDelete={(p) => setPresets({ list: presets.list.filter((x) => x.id !== p.id) })} />
          )} s={s && info ? s : null} size={geo} sel={selMask ? sel : null} setSel={setSel} acts={acts} overlay={overlay} setOverlay={setOverlay} ai={aiMasks} />
        </aside>}
        {!retouch && <PanelHandle side="left" open={layout.nav} onClick={() => toggle('nav')} title={`${layout.nav ? 'Hide' : 'Show'} masks (F7)`} />}
        <div className="dev-stage-col" onContextMenu={(e) => {
          if (!photo || e.target.closest('.strip-wrap, .dev-msg')) return;
          if (retouch) retouchMenu(e); else photoMenu(e, photo, index, true);
        }}>
          {photo && opened?.id === photo.id && opened.error ? (
            <div className="hero-empty dev-msg">
              <h2>This photo can't be developed</h2>
              <p className="muted">{opened.error}</p>
            </div>
          ) : photo ? (
            <DevelopStage key={photo.id} photo={photo} meta={curMeta} info={info} s={shown} editS={s} cropMode={crop} cropOverlay={cropOverlay} clip={clip}
              onCrop={(c) => update({ crop: c })} apiRef={stageApi} nextPhoto={photos[index + way.current] || photos[index - way.current]} before={before} picker={picker}
              maskView={editing && !retouch ? mainMaskView : null} previewView={layout.nav && !retouch ? maskView(selMask, overlay) || 'none' : null}
              maskTool={editing && selPart && !picker && !retouch ? { part: selPart, brush, hidden: overlay.pinsHidden, onPart: (patch) => acts.changePart(selMask.id, selPart.id, patch), setBrush } : null}
              retouch={retouch && s ? { rx, toast: setToast } : null} />
          ) : docs && !(filter !== 'all' && allPhotos.length) ? (
            <RetouchEmpty loading={list?.loading} onNew={newDoc} onOpen={openDoc} />
          ) : (
            <div className="hero-empty dev-msg"><h2>{list?.loading ? 'Reading folder…' : filter !== 'all' && allPhotos.length ? 'No photos with those stars' : 'No photos in this folder'}</h2></div>
          )}
          <Filmstrip photos={photos} index={index} meta={meta} suggestions={NO_SUGGESTIONS} onSelect={selectInStrip} requestMeta={requestMeta} picked={picked.size ? picked : null} onMenu={(e, i) => photoMenu(e, photos[i], i)} />
        </div>
        <PanelHandle side="right" open={layout.panel} onClick={() => toggle('panel')} title={`${layout.panel ? 'Hide' : 'Show'} adjustments (F8)`} />
        {layout.panel && <aside className="dev-panel">
          {s && info && retouch ? (
            <RetouchPanels rx={rx} history={historyView} onDevelop={() => onMode('develop')} />
          ) : s && info ? (
            <Panel s={s} info={info} geo={geo} asShot={opened.asShot} update={update} meta={curMeta} rating={rating} keys={keys}
              onRate={(r) => rate(photo, r)} onReset={reset} onCopy={copy} onPaste={clipboard ? paste : null}
              cropMode={crop} cropOverlay={cropOverlay} setCropOverlay={setCropOverlay} onCropClose={() => setCrop(false)}
              override={selMask && <MaskAdjust m={selMask} part={selPart} acts={acts} brush={brush} setBrush={setBrush} options={maskOptions} setOptions={setMaskOptions}
                ai={aiMasks} sampling={picking === 'point'} onSample={() => setPicking((p) => (p === 'point' ? false : 'point'))} onDone={() => setSel(null)} />}
              photo={photo} ensureAi={ensureAi} onDenoised={onDenoised} gradeHidden={gradeHidden} mood={mood}
              looks={{ onHover: setHoverLook, base: () => stageApi.current.lookBase?.(), toast: setToast }}
              onGradeHide={(k, on) => setGradeHidden((h) => { const n = new Set(h); if (on) n.add(k); else n.delete(k); return n; })}
              edited={isEdited(s, opened.asShot)} picking={picking === 'wb'} onPick={() => setPicking((p) => (p === 'wb' ? false : 'wb'))} onAutoWb={autoWb} onAutoTone={autoTone} />
          ) : (
            <div className="dev-panel-empty muted small">{opened?.loading ? 'Reading RAW data…' : ''}</div>
          )}
        </aside>}
      </div>
      {toast && <div className="cull-toast">{toast}</div>}
      {retouch && s && info && <RetouchDialogs rx={rx} />}
      {aiDialog}
      {aiMasks.lock}
      {mood.lock}
      {dialog === 'newdoc' && <NewDocDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); readFolder(folder); }} />}
      {dialog === 'copy' && s && (
        <CopyDialog groups={copyGroups.groups} onClose={() => setDialog(null)} onDone={(groups) => {
          setCopyGroups({ groups });
          setClipboard({ part: pickSettings(s, groups), groups });
          setDialog(null);
          setToast('Settings copied');
        }} />
      )}
      {dialog === 'preset' && s && (
        <CopyDialog naming onClose={() => setDialog(null)} onDone={(groups, name) => {
          setPresets({ list: [...presets.list, { id: newId(), name, groups, part: pickSettings(s, groups) }].sort((a, b) => a.name.localeCompare(b.name)) });
          setDialog(null);
          setToast(`Preset "${name}" saved`);
        }} />
      )}
      {exporting && <ExportModal photo={photo} photos={allPhotos} shown={photos} picked={picked.size ? picked : null} meta={meta} folder={list?.folder} info={info} s={s}
        onClose={() => setExporting(null)} onDone={(msg) => { setExporting(null); setToast(msg); }} />}
    </div>
  );
}

// --- the photo ---------------------------------------------------------------

const PREVIEW_W = 224, PREVIEW_H = 168; // css px
const fitEdge = () => Math.min(4096, Math.round(Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1)));

async function fetchFrame(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return parseFrame(await res.arrayBuffer());
}

// Half floats (the RAW data's format) to numbers.
function halfTable() {
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const e = (h >> 10) & 31, m = h & 1023, sign = h & 0x8000 ? -1 : 1;
    t[h] = sign * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15));
  }
  return t;
}
let h2f = null;

// A small copy of the photo's camera colours, for Auto and the white balance selector.
function sampleGrid(frame, edge = 320) {
  h2f ||= halfTable();
  const step = Math.max(1, Math.ceil(Math.max(frame.w, frame.h) / edge));
  const gw = Math.floor(frame.w / step), gh = Math.floor(frame.h / step);
  const out = new Float32Array(gw * gh * 3);
  const d = frame.data, half = Math.max(1, step >> 1);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let r = 0, g = 0, b = 0;
    for (const [dx, dy] of [[0, 0], [half, 0], [0, half], [half, half]]) {
      const i = ((y * step + dy) * frame.w + x * step + dx) * 3;
      r += h2f[d[i]]; g += h2f[d[i + 1]]; b += h2f[d[i + 2]];
    }
    const o = (y * gw + x) * 3;
    out[o] = r / 4; out[o + 1] = g / 4; out[o + 2] = b / 4;
  }
  return { gw, gh, data: out };
}

// Graphics resets (Windows restarting the driver: the screen goes black for a
// few seconds), with the frames just before, for the graphics report in Settings.
const recentFrames = []; // [at, ms, w, h, masks], the last 30
function noteFrame(ms, w, h, masks) {
  recentFrames.push([Date.now(), Math.round(ms), w, h, masks]);
  if (recentFrames.length > 30) recentFrames.shift();
}
export const RESET_LOG = 'flightroom-gpu-resets';
function noteReset() {
  try {
    const log = JSON.parse(localStorage.getItem(RESET_LOG) || '[]');
    log.push({ at: new Date().toISOString(), version: window.flightroomVersion, frames: recentFrames.slice(-10) });
    localStorage.setItem(RESET_LOG, JSON.stringify(log.slice(-20)));
  } catch {}
}

// One canvas and renderer for every photo while Develop is open. A new WebGL
// context per photo would compile the shaders again and keep another
// screen-sized drawing buffer until garbage collection. Freed on leaving Develop.
let stage = null; // { canvas, renderer }
function stageRenderer() {
  if (!stage || stage.renderer.lost()) {
    const canvas = document.createElement('canvas');
    canvas.style.width = canvas.style.height = '100%';
    stage = { canvas, renderer: new Renderer(canvas, { onScreen: true }) };
  }
  return stage;
}
// After the context comes back from a reset: everything on the card is gone, so a new renderer.
function restoreStage() {
  stage.renderer = new Renderer(stage.canvas, { onScreen: true });
  return stage.renderer;
}
function dropStage() {
  if (!stage) return;
  stage.renderer.dispose();
  stage.renderer.release();
  stage.canvas.remove();
  stage = null;
}

function DevelopStage({ photo, meta, info, s, editS, cropMode, cropOverlay, clip, onCrop, apiRef, nextPhoto, before, picker, maskView, previewView, maskTool, retouch }) {
  const wrapRef = useRef();
  const hostRef = useRef();
  const canvasRef = useRef();
  const rendererRef = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [ready, setReady] = useState(false); // RAW on the graphics card
  const [error, setError] = useState('');
  const [glGen, setGlGen] = useState(0); // counts graphics resets survived
  const [glTry, setGlTry] = useState(0); // "Try again" after the renderer gave up
  const [view, setView] = useState(null); // null = fit; { scale (oriented px -> css px), u, v }
  // A zoom is relative to the crop, so a new crop (or going in and out of
  // cropping) starts again from the whole cropped photo, as in Lightroom.
  const cropKey = s?.crop && JSON.stringify(s.crop);
  useEffect(() => setView(null), [cropMode, cropKey]);
  const [hist, setHist] = useState(null);
  const drag = useRef(null);
  const hiReq = useRef(0);
  const grid = useRef(null);
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(size.w * dpr), H = Math.round(size.h * dpr);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The graphics card's device is made with the first photo (and again after an idle release).
  useEffect(() => {
    let dead = false, undo = null;
    ensureEngine().finally(() => { if (!dead) undo = mountStage(); });
    return () => { dead = true; undo?.(); };
  }, [glTry]);
  const mountStage = () => {
    let st;
    try { st = stageRenderer(); } catch (err) { setError(String(err.message || err)); return null; }
    hostRef.current.appendChild(st.canvas);
    canvasRef.current = st.canvas;
    rendererRef.current = st.renderer;
    // WebGPU reads what the adaptive sliders measure back a frame later: drawn again then.
    st.renderer.onStale = () => drawRef.current();
    // Windows resets a graphics driver that stops answering; the browser then
    // hands the context back, and the photo is put on the card again. Only if
    // that doesn't happen does the stage give up.
    let giveUp = 0;
    const lost = () => {
      noteReset();
      setReady(false);
      giveUp = setTimeout(() => setError('The graphics card stopped the photo renderer'), 8000);
    };
    const restored = () => {
      clearTimeout(giveUp);
      // WebGPU gave up for good: a canvas can't change engines, so a new one.
      if (engineKind() !== st.renderer.kind) { dropStage(); setGlTry((t) => t + 1); setGlGen((g) => g + 1); return; }
      try { rendererRef.current = restoreStage(); rendererRef.current.onStale = () => drawRef.current(); } catch (err) { setError(String(err.message || err)); return; }
      setError('');
      setGlGen((g) => g + 1);
    };
    const unwatch = watchResets(st.canvas, lost, restored);
    return () => {
      clearTimeout(giveUp);
      unwatch();
      st.canvas.remove();
      rendererRef.current = null;
    };
  };

  // How much AI Denoise to show; slider moves are let settle before the photo is fetched again.
  const dnWant = info?.denoised ? (s?.aiDenoise || 0) : 0;
  const [dn, setDn] = useState(null);
  useEffect(() => {
    if (!info) return;
    if (dn === null) { setDn(dnWant); return; }
    const t = setTimeout(() => setDn(dnWant), 150);
    return () => clearTimeout(t);
  }, [!!info, dnWant]);

  // The whole photo, decoded from the RAW; then the next photo, ahead of time.
  useEffect(() => {
    if (!info || dn === null) return;
    let live = true;
    // The stage's renderer is made once the graphics device is (ensureEngine, above).
    Promise.all([fetchFrame(app.develop.imageUrl(photo, fitEdge(), false, dn)), ensureEngine()]).then(([frame]) => {
      if (!live || !rendererRef.current) return;
      rendererRef.current.setSource(frame);
      grid.current = sampleGrid(frame);
      setReady(true);
      drawRef.current(); // a new source (AI Denoise amount) with nothing else changed still shows now
      // Only so the desktop side decodes it ahead: its answer is empty and let go at once.
      if (nextPhoto) fetch(app.develop.imageUrl(nextPhoto, fitEdge(), true)).then((res) => res.body?.cancel(), () => {}).catch(() => {});
    }, (err) => live && setError(String(err.message || err)));
    return () => { live = false; };
  }, [!!info, dn, glGen]);

  const geo = useMemo(() => info && new Geometry(info.width, info.height, info.orientation, info.lens), [info]);
  // In crop mode the whole photo shows (turned by the straighten angle) with the crop on top.
  const frame = useMemo(() => {
    if (!geo || !s) return null;
    if (cropMode) {
      const a = ((s.crop?.angle || 0) * Math.PI) / 180;
      const c = Math.abs(Math.cos(a)), si = Math.abs(Math.sin(a));
      const hw = (geo.ow / 2) * c + (geo.oh / 2) * si, hh = (geo.ow / 2) * si + (geo.oh / 2) * c;
      return { cx: geo.ow / 2, cy: geo.oh / 2, hw, hh, angle: s.crop?.angle || 0 };
    }
    return geo.frame(s.crop);
  }, [geo, s?.crop, cropMode]);
  // Where each point of the finished photo comes from (Transform and lens distortion).
  const xform = s && TRANSFORM_KEYS.map((k) => s[k]).join('|');
  const toSource = useMemo(() => geo && s && sourceMap(geo, s), [geo, xform]);
  const fit = frame && W ? fitScale(W, H, frame, cropMode ? 28 * dpr : 0) : 1;
  const v = !cropMode && view ? { scale: view.scale * dpr, u: view.u, v: view.v } : { scale: fit, u: 0, v: 0 };

  // Sharper pixels for the visible part when zoomed in.
  useEffect(() => {
    const r = rendererRef.current;
    // A new id also cancels a fetch still on its way from before an unzoom.
    const id = ++hiReq.current;
    if (!r || !ready || !geo || !frame) return;
    if (!view || cropMode) { r.clearHi(); return; }
    const t = setTimeout(async () => {
      const toPhoto = (x, y) => {
        const o2f = outToFrame(W, H, frame, v);
        const fx = o2f[0] * x + o2f[1] * y + o2f[2], fy = o2f[3] * x + o2f[4] * y + o2f[5];
        const a = (frame.angle * Math.PI) / 180;
        const ox = frame.cx + Math.cos(a) * fx * frame.hw - Math.sin(a) * fy * frame.hh;
        const oy = frame.cy + Math.sin(a) * fx * frame.hw + Math.cos(a) * fy * frame.hh;
        const [px, py] = toSource(ox, oy);
        return [px * geo.sw, py * geo.sh];
      };
      const pts = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => toPhoto(x, y));
      const pad = 0.25;
      let x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]));
      let y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
      const ex = (x1 - x0) * pad, ey = (y1 - y0) * pad;
      x0 = Math.max(0, Math.floor(x0 - ex)); y0 = Math.max(0, Math.floor(y0 - ey));
      x1 = Math.min(geo.sw, Math.ceil(x1 + ex)); y1 = Math.min(geo.sh, Math.ceil(y1 + ey));
      if (x1 - x0 < 2 || y1 - y0 < 2) return;
      const k = Math.min(1, v.scale * 1.05);
      const max = r.maxTex;
      const ow = Math.min(max, Math.round((x1 - x0) * k)), oh = Math.min(max, Math.round((y1 - y0) * k));
      try {
        const f = await fetchFrame(app.develop.regionUrl(photo, { x: x0, y: y0, w: x1 - x0, h: y1 - y0, ow, oh }, dn));
        if (id !== hiReq.current || !rendererRef.current) return;
        const rect = [x0 / geo.sw, y0 / geo.sh, (x1 - x0) / geo.sw, (y1 - y0) / geo.sh];
        const inset = [3 / geo.sw, 3 / geo.sh];
        rendererRef.current.setHi(f, rect, [rect[0] + inset[0], rect[1] + inset[1], rect[2] - 2 * inset[0], rect[3] - 2 * inset[1]]);
        drawRef.current(); // the current view, not the one this fetch started from
      } catch {}
    }, 120);
    return () => clearTimeout(t);
  }, [ready, view, W, H, cropMode, frame, toSource, dn]);

  // Full quality once a frame settles: the view processed again from
  // full-resolution raw data and scaled down properly (Renderer.refine), as
  // Lightroom shows a photo smaller than 100%. Any new frame cancels it. The
  // full-resolution parts are kept, so changing a slider only redraws.
  const refineGen = useRef(0);
  const refineTimer = useRef(null);
  const regions = useRef({ key: '', map: new Map(), bytes: 0 });
  const fetchRegionKept = async (rect) => {
    const c = regions.current, ck = `${photo.id}|${dn}`;
    if (c.key !== ck) { c.key = ck; c.map = new Map(); c.bytes = 0; }
    const key = `${rect.x},${rect.y},${rect.w},${rect.h}`;
    let f = c.map.get(key);
    if (f) { c.map.delete(key); c.map.set(key, f); return f; }
    f = await fetchFrame(app.develop.regionUrl(photo, { ...rect, ow: rect.w, oh: rect.h }, dn));
    c.map.set(key, f); c.bytes += f.data.byteLength;
    while (c.bytes > 600e6 && c.map.size > 1) { const [k0, f0] = c.map.entries().next().value; c.map.delete(k0); c.bytes -= f0.data.byteLength; }
    return f;
  };
  useEffect(() => () => { clearTimeout(refineTimer.current); refineGen.current++; regions.current = { key: '', map: new Map(), bytes: 0 }; }, [photo?.id]);
  // The sensor rectangle an output tile (gl pixels, y up) needs, with room for sharpening and noise reduction.
  const regionFor = (o2f, tx, ty, ow, oh) => {
    const a = (frame.angle * Math.PI) / 180;
    const pts = [];
    for (let i = 0; i <= 4; i++) for (const [x, y] of [[tx + (ow * i) / 4, ty], [tx + (ow * i) / 4, ty + oh], [tx, ty + (oh * i) / 4], [tx + ow, ty + (oh * i) / 4]]) {
      const fx = o2f[0] * x + o2f[1] * y + o2f[2], fy = o2f[3] * x + o2f[4] * y + o2f[5];
      const ox = frame.cx + Math.cos(a) * fx * frame.hw - Math.sin(a) * fy * frame.hh;
      const oy = frame.cy + Math.sin(a) * fx * frame.hw + Math.cos(a) * fy * frame.hh;
      const [px, py] = toSource(ox, oy);
      pts.push([px * geo.sw, py * geo.sh]);
    }
    const m = 24 + 4 * (s.sharpenRadius || 1);
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q[0])) - m)), x1 = Math.min(geo.sw, Math.ceil(Math.max(...pts.map((q) => q[0])) + m));
    const y0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q[1])) - m)), y1 = Math.min(geo.sh, Math.ceil(Math.max(...pts.map((q) => q[1])) + m));
    return x1 - x0 < 2 || y1 - y0 < 2 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  // A Retouch stroke being painted; dropped once the settings hold it.
  const liveRef = useRef(null);
  const renderBusy = useRef(false);
  const pendingRender = useRef(null);
  const renderTimer = useRef(0);
  const lastRenderAt = useRef(0);
  const lastRenderDoneAt = useRef(0);
  const renderMs = useRef(0);
  const issueRenderRef = useRef(() => {});
  const pumpRenderRef = useRef(() => {});
  const draw = (settingsOnly = false, light = false) => {
    const r = rendererRef.current;
    if (!r || r.lost() || !ready || !s || !info || !frame || !W || !H) return;
    refineGen.current++;
    clearTimeout(refineTimer.current);
    const pending = pendingRender.current;
    pendingRender.current = pending
      ? { settingsOnly: pending.settingsOnly && settingsOnly, light: pending.light && light }
      : { settingsOnly, light };
    pumpRenderRef.current();
  };

  const drawRef = useRef(draw);
  drawRef.current = draw;
  // A placed picture finished decoding (opened from the sidecar): draw it.
  // A layer's picture finished loading: drawn again, and the navigator and filmstrip thumbnail made again.
  const [pictures, setPictures] = useState(0);
  useEffect(() => { const on = () => { drawRef.current(); setPictures((n) => n + 1); }; window.addEventListener('retouch:image', on); return () => window.removeEventListener('retouch:image', on); }, []);
  // Drawn right away, for the colour picker, which reads the canvas straight after.
  const drawNow = () => {
    refineGen.current++;
    clearTimeout(refineTimer.current);
    clearTimeout(renderTimer.current);
    renderTimer.current = 0;
    pendingRender.current = null;
    issueRenderRef.current();
  };

  const issueRender = (settingsOnly = false, light = false) => {
    const r = rendererRef.current;
    const c = canvasRef.current;
    if (!r || r.lost() || !ready || !s || !info || !frame || !W || !H) return;
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    let live = liveRef.current;
    // Dropped once the settings hold the stroke (or the moved layer's place).
    if (live && s.layers?.some((l) => (live.op ? l.ops.includes(live.op) || l.mask?.ops.includes(live.op) : l.id === live.layerId && l.tf === live.tf))) live = liveRef.current = null;
    const opts = { showClip: clip, maskView, live };
    const gen = refineGen.current;
    const o2f = outToFrame(W, H, frame, v);
    renderBusy.current = true;
    lastRenderAt.current = performance.now();
    const lightFrame = light && !live;
    try {
      if (lightFrame) r.renderLight(info, s, geo, frame, v, opts);
      else r.render(info, s, geo, frame, o2f, opts);
    } catch {
      renderBusy.current = false;
      lastRenderDoneAt.current = performance.now();
      pumpRenderRef.current();
      return;
    }
    const finishFrame = () => {
      const finishedAt = performance.now();
      // Light frames don't count: the pacing is for what a full frame costs.
      if (!lightFrame) {
        renderMs.current = finishedAt - lastRenderAt.current;
        noteFrame(renderMs.current, W, H, s.masks?.length || 0);
      }
      renderBusy.current = false;
      lastRenderDoneAt.current = finishedAt;
      pumpRenderRef.current();
    };
    r.waitFrame().then(finishFrame, finishFrame);
    if (!live && !lightFrame && !cropMode && toSource) {
      refineTimer.current = setTimeout(() => {
        const refine = async () => {
          if (gen !== refineGen.current || rendererRef.current !== r) return;
          if (renderBusy.current) { refineTimer.current = setTimeout(refine, 16); return; }
          renderBusy.current = true;
          try {
            await r.refine({ info, s, geo, frame, out2frame: o2f, opts,
              regionFor: (tx, ty, ow, oh) => regionFor(o2f, tx, ty, ow, oh),
              fetchRegion: fetchRegionKept,
              current: () => gen === refineGen.current && rendererRef.current === r });
          } catch {}
          finally {
            renderBusy.current = false;
            lastRenderDoneAt.current = performance.now();
            pumpRenderRef.current();
          }
        };
        refine();
      }, 250);
    }
  };
  issueRenderRef.current = issueRender;

  const pumpRender = () => {
    if (renderBusy.current || !pendingRender.current) return;
    const { settingsOnly, light } = pendingRender.current;
    const now = performance.now();
    // Pace only when a full-quality GPU frame takes over 25 ms. Fast GPUs
    // update at the input rate; slower ones get a 40 ms breather per frame.
    const slow = renderMs.current > 25 || lightGraphics();
    const nextAt = Math.max(lastRenderAt.current + 100, lastRenderDoneAt.current + 40);
    const delay = settingsOnly && slow ? Math.max(0, nextAt - now) : 0;
    if (delay > 0) {
      if (!renderTimer.current) renderTimer.current = setTimeout(() => {
        renderTimer.current = 0;
        pumpRenderRef.current();
      }, delay);
      return;
    }
    clearTimeout(renderTimer.current);
    renderTimer.current = 0;
    pendingRender.current = null;
    issueRenderRef.current(settingsOnly, light);
  };
  pumpRenderRef.current = pumpRender;

  // Colours corrected for this screen (Settings), as Lightroom does.
  useEffect(() => {
    let live = true;
    const apply = () => screenProfile().then((p) => {
      const r = rendererRef.current;
      if (!live || !r) return;
      r.setDisplay(screenColorOn() ? p.transform : null);
      drawRef.current();
    });
    apply();
    window.addEventListener('screen-color', apply);
    return () => { live = false; window.removeEventListener('screen-color', apply); };
  }, [glGen]);

  // Redraw at full quality, but never queue multiple GPU frames. Slider and
  // curve edits keep only the latest settings and pause briefly between frames.
  // On weak built-in graphics (develop/graphics.js, Settings > Graphics) a
  // setting that keeps changing draws at half size, then in full 200 ms after
  // it stops, so the chip keeps up and Windows doesn't reset its driver.
  const raf = useRef(0);
  const drawn = useRef(null);
  const lastChange = useRef(0);
  const fullTimer = useRef(0);
  useEffect(() => {
    const key = [ready, s, info, frame, W, H, v.scale, v.u, v.v, clip, maskView && JSON.stringify(maskView)];
    const prev = drawn.current;
    if (prev && key.every((k, i) => k === prev[i])) return;
    const settingsOnly = !!prev && key.every((k, i) => i === 1 || k === prev[i]);
    const now = performance.now();
    const light = settingsOnly && lightGraphics() && now - lastChange.current < 150;
    if (settingsOnly) lastChange.current = now;
    drawn.current = key;
    cancelAnimationFrame(raf.current);
    clearTimeout(fullTimer.current);
    raf.current = requestAnimationFrame(() => draw(settingsOnly, light));
    if (light) fullTimer.current = setTimeout(() => drawRef.current(), 200);
  });
  // Settings > Graphics changed: a full frame.
  useEffect(() => { const on = () => drawRef.current(); window.addEventListener('graphics-mode', on); return () => window.removeEventListener('graphics-mode', on); }, []);
  useEffect(() => () => {
    cancelAnimationFrame(raf.current);
    clearTimeout(fullTimer.current);
    clearTimeout(renderTimer.current);
    clearTimeout(refineTimer.current);
    pendingRender.current = null;
    refineGen.current++;
  }, []);

  // Retouch: a stroke shown while it's painted, at most once per frame.
  const liveRaf = useRef(0);
  const setLive = (l) => {
    liveRef.current = l;
    cancelAnimationFrame(liveRaf.current);
    liveRaf.current = requestAnimationFrame(() => drawRef.current());
  };
  // The photo upright and uncropped, developed but without layers, small: what spot heals search.
  // (Pictures read back from the graphics card come as promises: WebGPU has no waiting read.)
  const basePicture = async () => {
    const r = rendererRef.current;
    if (!r || !ready || !s || !info) return null;
    const k = 1024 / Math.max(geo.ow, geo.oh);
    const w = Math.round(geo.ow * k), h = Math.round(geo.oh * k);
    const data = await r.previewReady(info, { ...s, crop: null, layers: [] }, geo, geo.frame(null), w, h, null);
    return data && { w, h, data };
  };
  const commitOp = async (layerId, op, mask, label) => {
    let o = op;
    if (op.t === 'spot') {
      const pic = await basePicture().catch(() => null);
      o = { ...op, t: 'heal', ...(pic ? findSpotSource(op, pic, pic.w, pic.h) : { dx: op.size * 3, dy: 0 }) };
    }
    setLive({ layerId, op: o, target: mask ? 'mask' : undefined }); // shown until the settings have it, so nothing flickers
    retouch.rx.acts.addOp(layerId, o, mask, label);
  };
  // The colour under a point (css px) as shown, 0-1 (a promise).
  const pickColor = async (cssX, cssY) => {
    const r = rendererRef.current;
    if (!r) return null;
    drawNow();
    return r.readShown(Math.round(cssX * dpr), Math.round(H - cssY * dpr));
  };
  apiRef.current.basePicture = basePicture;
  // The photo upright and uncropped as it looks, layers and all (RGBA, bottom row first): what selections by colour read.
  apiRef.current.picture = async (edge = 2048) => {
    const r = rendererRef.current;
    if (!r || !ready || !s || !info) return null;
    const k = Math.min(1, edge / Math.max(geo.ow, geo.oh));
    const w = Math.max(8, Math.round(geo.ow * k)), h = Math.max(8, Math.round(geo.oh * k));
    const rgba = await r.previewReady(info, { ...s, crop: null }, geo, geo.frame(null), w, h, null);
    return rgba && { w, h, rgba };
  };
  // A look of your own loads from its file: drawn once it has.
  const lookId = s?.look;
  useEffect(() => {
    if (lookPending(lookId)) loadLook(lookId).then(() => drawRef.current?.());
  }, [lookId]);
  // The photo as edited but without its look, small (RGBA, bottom row first): what the look tiles show each look on.
  apiRef.current.lookBase = async (edge = 160) => {
    const r = rendererRef.current;
    const es = editS || s;
    if (!r || !ready || !es || !info) return null;
    const f = geo.frame(es.crop);
    const k = edge / Math.max(f.hw, f.hh) / 2;
    const w = Math.max(8, Math.round(f.hw * 2 * k)), h = Math.max(8, Math.round(f.hh * 2 * k));
    const rgba = await r.previewReady(info, { ...es, look: '', layers: [] }, geo, f, w, h, null, 'lookTarget');
    return rgba && { w, h, rgba };
  };
  // Zoomed in: sharp copies of what visible clones and heals copy from.
  const layersNow = s?.layers;
  useEffect(() => {
    const r = rendererRef.current;
    if (!r || !ready || !geo || !frame || !toSource) return;
    const layers = visibleLayers(s);
    if (!view || cropMode || !layers.length) { if (r.opHi) { r.setOpHi(null); drawRef.current(); } return; }
    let live = true;
    const t = setTimeout(async () => {
      const o2o = mm(geo.frameToOriented(frame), outToFrame(W, H, frame, v));
      const pts = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => ap(o2o, x, y));
      const box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
      const regions = sourceRegions(layers, geo, toSource, box, v.scale);
      try {
        const frames = await Promise.all(regions.map((g) => fetchFrame(app.develop.regionUrl(photo, g, dn))));
        if (!live || !rendererRef.current) return;
        rendererRef.current.setOpHi(new Map(regions.map((g, i) => [g.id, { frame: frames[i], rect: [g.x / geo.sw, g.y / geo.sh, g.w / geo.sw, g.h / geo.sh] }])));
        drawRef.current();
      } catch {}
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [ready, view, W, H, cropMode, frame, toSource, dn, layersNow]);

  // Histogram: follows the sliders live while they move (one at a time, at
  // most every 40 ms, always ending on the latest settings). Read back
  // without waiting for the graphics card, so dragging never stalls on it.
  const histJob = useRef({ busy: false, at: 0, timer: 0, args: null, gen: 0 });
  const runHist = () => {
    const j = histJob.current;
    if (j.busy || !j.args) return;
    // Slower graphics cards (frames over 25 ms) keep more room for the photo itself.
    const wait = j.at + (renderMs.current > 25 ? 120 : 40) - performance.now();
    if (wait > 0) { if (!j.timer) j.timer = setTimeout(() => { j.timer = 0; runHist(); }, wait); return; }
    const r = rendererRef.current;
    if (!r) return;
    const { info: i, s: st, geo: g, gen } = j.args;
    j.args = null; j.busy = true; j.at = performance.now();
    const done = (h) => {
      j.busy = false;
      if (h && gen === j.gen) setHist(h);
      runHist();
    };
    try { r.histogram(i, st, g, g.frame(st.crop), true).then(done, () => done(null)); } catch { done(null); }
  };
  useEffect(() => { histJob.current.gen++; }, [info]);
  useEffect(() => {
    if (!ready || !s || !info || !geo) return;
    histJob.current.args = { info, s, geo, gen: histJob.current.gen };
    runHist();
  }, [ready, s, info]);
  useEffect(() => () => clearTimeout(histJob.current.timer), []);
  // The mask preview on the left: the whole photo with the selected mask.
  const previewKey = previewView && JSON.stringify(previewView);
  useEffect(() => {
    if (!ready || !s || !info || !geo || !previewView) return;
    let live = true;
    const t = setTimeout(() => {
      const r = rendererRef.current;
      if (!r) return;
      const f = geo.frame(s.crop);
      const k = Math.min(PREVIEW_W / (2 * f.hw), PREVIEW_H / (2 * f.hh)) * dpr;
      const w = Math.max(8, Math.round(2 * f.hw * k)), h = Math.max(8, Math.round(2 * f.hh * k));
      r.preview(info, s, geo, f, w, h, previewView === 'none' ? null : previewView, true).then((px) => {
        if (live && px) window.dispatchEvent(new CustomEvent('develop:preview', { detail: { w, h, px } }));
      });
    }, 60);
    return () => { live = false; clearTimeout(t); };
  }, [ready, s, info, previewKey, pictures]);
  // The filmstrip's thumbnail of this photo as developed (crop and all), a
  // moment after the last change.
  useEffect(() => {
    if (!ready || !editS || !info || !geo) return;
    let live = true;
    const t = setTimeout(() => {
      const r = rendererRef.current;
      if (!r) return;
      const f = geo.frame(editS.crop);
      const { w, h } = thumbSize(f);
      // Kept on disk too when there's something to show (an edit, or a sidecar with one).
      const keep = photo.developed || isEdited(editS, asShotTempTint(info));
      r.preview(info, editS, geo, f, w, h, null, true, 'thumbTarget')
        .then((px) => (live && px ? pixelsToBlob(px, w, h) : null))
        .then((blob) => { if (blob) keepThumb(photo, blob, keep ? saver.idle(photo.sidecar) : null); }, () => {});
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [ready, editS, info, pictures]);
  useEffect(() => { apiRef.current.hist = hist; window.dispatchEvent(new CustomEvent('develop:hist', { detail: hist })); }, [hist]);

  // Zoom: the spot you click stays under the pointer, at 100%.
  const zoomTo = (cssX, cssY, scale) => {
    if (!frame) return;
    const curK = v.scale;
    const px = cssX * dpr - W / 2, py = cssY * dpr - H / 2;
    const fu = v.u + px / (curK * frame.hw), fv = v.v + py / (curK * frame.hh);
    const k = scale * dpr;
    setView({ scale, u: fu - px / (k * frame.hw), v: fv - py / (k * frame.hh) });
  };
  apiRef.current.toggleZoom = () => (view ? setView(null) : zoomTo(size.w / 2, size.h / 2, 1 / dpr));
  apiRef.current.unzoom = () => setView(null);
  // Zooms by `f` about a point (css px), down to fitting the screen.
  const zoomAt = (cssX, cssY, f) => {
    const next = Math.min(32, (view ? view.scale : fit / dpr) * f);
    if (next <= (fit / dpr) * 1.001) setView(null);
    else zoomTo(cssX, cssY, next);
  };
  apiRef.current.zoomBy = (f) => zoomAt(size.w / 2, size.h / 2, f);
  apiRef.current.zoom100 = () => zoomTo(size.w / 2, size.h / 2, 1 / dpr);
  // Brightness spread at this white balance (linear, before the sliders).
  apiRef.current.stats = (st) => {
    const g = grid.current;
    if (!g) return null;
    const { wb, matrix: m } = cameraTransform(info, st);
    const ys = new Float32Array(g.gw * g.gh);
    for (let i = 0; i < ys.length; i++) {
      const r = Math.min(1, g.data[i * 3] * wb[0]), gg = Math.min(1, g.data[i * 3 + 1] * wb[1]), b = Math.min(1, g.data[i * 3 + 2] * wb[2]);
      const lr = m[0] * r + m[1] * gg + m[2] * b, lg = m[3] * r + m[4] * gg + m[5] * b, lb = m[6] * r + m[7] * gg + m[8] * b;
      ys[i] = Math.max(1e-5, 0.2126 * lr + 0.7152 * lg + 0.0722 * lb);
    }
    ys.sort();
    const at = (q) => ys[Math.min(ys.length - 1, Math.floor(ys.length * q))];
    return { median: at(0.5), p99: at(0.99), p02: at(0.02), spread: Math.log2(at(0.99) / at(0.02)) };
  };
  // Average camera colour of the parts that are neither clipped nor near black (grey world).
  // The photo upright and uncropped, without Transform or masks, at mask size:
  // what AI masks are worked out from (RGBA, bottom row first). The lens
  // correction stays as shown, since masks sit on the corrected photo.
  // renderFlat(settings, edge) is the same for any settings (AI grade measures its tries with it).
  apiRef.current.renderFlat = async (st, edge = MASK_EDGE) => {
    const r = rendererRef.current;
    if (!r || !ready || !st || !info) return null;
    const k = edge / Math.max(geo.ow, geo.oh);
    const w = Math.round(geo.ow * k), h = Math.round(geo.oh * k);
    const flat = { ...st, crop: null, masks: [], layers: [], ...Object.fromEntries(TRANSFORM_KEYS.filter((key) => SLIDER[key]).map((key) => [key, SLIDER[key].def])) };
    const rgba = await r.previewReady(info, flat, geo, geo.frame(null), w, h, null);
    return rgba && { w, h, rgba };
  };
  apiRef.current.aiPicture = () => apiRef.current.renderFlat(s);
  apiRef.current.average = () => {
    const g = grid.current;
    if (!g) return null;
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < g.gw * g.gh; i++) {
      const r = g.data[i * 3], gg = g.data[i * 3 + 1], b = g.data[i * 3 + 2];
      const mx = Math.max(r, gg, b);
      if (mx > 0.97 || mx < 0.01) continue;
      sum[0] += r; sum[1] += gg; sum[2] += b; n++;
    }
    return n ? sum.map((v) => v / n) : null;
  };
  // The camera colour under a point of the canvas (css px).
  const colorAt = (cssX, cssY) => {
    const g = grid.current;
    if (!g || !frame || !toSource) return null;
    const f = ap(outToFrame(W, H, frame, v), cssX * dpr, H - cssY * dpr);
    const [u, w] = toSource(...ap(geo.frameToOriented(frame), f[0], f[1]));
    if (u < 0 || w < 0 || u > 1 || w > 1) return null;
    const cx = Math.round(u * (g.gw - 1)), cy = Math.round(w * (g.gh - 1));
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
      if (x < 0 || y < 0 || x >= g.gw || y >= g.gh) continue;
      const i = (y * g.gw + x) * 3;
      sum[0] += g.data[i]; sum[1] += g.data[i + 1]; sum[2] += g.data[i + 2]; n++;
    }
    return sum.map((c) => c / n);
  };

  const onPointerDown = (e) => {
    if (e.button !== 0 || cropMode || !ready) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false, start: view };
  };
  // Where the pointer is on the photo, for the Vectorscope's marker (frame units, -1..1).
  const hoverScope = (e) => {
    if (!frame || !canvasRef.current || cropMode) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const f = ap(outToFrame(W, H, frame, v), (e.clientX - rect.left) * dpr, H - (e.clientY - rect.top) * dpr);
    window.dispatchEvent(new CustomEvent('develop:scope-hover', { detail: Math.abs(f[0]) <= 1 && Math.abs(f[1]) <= 1 ? f : null }));
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    hoverScope(e);
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.moved && d.start) {
      const k = d.start.scale * dpr;
      setView({ ...d.start, u: d.start.u - (dx * dpr) / (k * frame.hw), v: d.start.v - (dy * dpr) / (k * frame.hh) });
    }
  };
  const onPointerUp = (e) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    if (picker) {
      const rect = canvasRef.current.getBoundingClientRect();
      const [x, y] = [e.clientX - rect.left, e.clientY - rect.top];
      if (!picker.shown) { picker.fn(colorAt(x, y)); return; }
      // The colour as it looks: drawn now, then read back from the canvas.
      drawNow();
      Promise.resolve(rendererRef.current.readShown(Math.round(x * dpr), Math.round(H - y * dpr))).then((c) => c && picker.fn(c), () => {});
      return;
    }
    if (view) setView(null);
    else {
      const rect = canvasRef.current.getBoundingClientRect();
      zoomTo(e.clientX - rect.left, e.clientY - rect.top, 1 / dpr);
    }
  };
  const wheelSize = useRef(0);
  const onWheel = (e) => {
    if (cropMode || !ready || !frame) return;
    // Painting a brush mask: the wheel sizes the brush (Ctrl + wheel still zooms).
    if (maskTool?.part.type === 'brush' && maskTool.setBrush && !e.ctrlKey) {
      wheelSize.current -= e.deltaY / 50; // a mouse notch is 2; trackpads add up small steps
      const step = Math.trunc(wheelSize.current);
      if (step) {
        wheelSize.current -= step;
        const size = Math.min(100, Math.max(1, maskTool.brush.size + step));
        if (size !== maskTool.brush.size) maskTool.setBrush({ size });
      }
      return;
    }
    const rect = canvasRef.current.getBoundingClientRect();
    const cur = view ? view.scale : fit / dpr;
    const next = Math.min(32, Math.max(fit / dpr, cur * Math.exp(-e.deltaY * 0.0015)));
    if (next <= fit / dpr * 1.001) { setView(null); return; }
    zoomTo(e.clientX - rect.left, e.clientY - rect.top, next);
  };

  // Stage css px <-> oriented photo px, for drawing masks.
  const css2ori = frame && W ? mm(geo.frameToOriented(frame), mm(outToFrame(W, H, frame, v), mat(dpr, 0, 0, 0, -dpr, H))) : null;
  const ori2css = css2ori && inv3(css2ori);

  const rot = ROTATION[meta?.orientation] || 0;
  const pct = Math.round(((view ? view.scale : fit / dpr) * dpr) * 100);
  return (
    <div className={`stage dev-stage${view ? ' zoomed' : ''}${cropMode ? ' cropping' : ''}${picker ? ' picking' : ''}`} ref={wrapRef} onWheel={onWheel}>
      {picker && <div className="dev-pick-tip">{picker.tip}</div>}
      {!ready && (
        <img className="dev-placeholder" src={imgUrl('preview', photo.id)} alt="" draggable={false}
          style={rot ? { transform: `rotate(${rot}deg)`, maxWidth: rot % 180 ? size.h : undefined, maxHeight: rot % 180 ? size.w : undefined } : undefined} />
      )}
      <div ref={hostRef} style={{ width: size.w, height: size.h, opacity: ready ? 1 : 0 }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onPointerLeave={() => window.dispatchEvent(new CustomEvent('develop:scope-hover', { detail: null }))} />
      <div className="stage-top">
        {!ready && !error && <span className="pill-mini">Loading {fileKind(photo.name)}…</span>}
        {ready && <span className="pill-mini">{before ? 'Before' : info?.rendered ? fileKind(photo.name) : 'RAW'} · {pct}%</span>}
        {clip && <span className="pill-mini clip">Clipping shown (J)</span>}
      </div>
      {error && <div className="stage-error"><b>Can't show the RAW here.</b> {error}. You're seeing the camera's preview instead. <button className="btn btn-sm" onClick={() => { setError(''); setReady(false); setGlTry((n) => n + 1); setGlGen((g) => g + 1); }}>Try again</button></div>}
      {retouch && !cropMode && ready && css2ori && (
        <RetouchStage rx={retouch.rx} geo={geo} toOri={(x, y) => ap(css2ori, x, y)} toCss={(x, y) => ap(ori2css, x, y)}
          live={setLive} commit={commitOp} pickColor={pickColor} zoomAt={zoomAt} toast={retouch.toast} onSpaceTap={() => apiRef.current.toggleZoom?.()} />
      )}
      {maskTool && !cropMode && ready && css2ori && maskTool.part.type !== 'luminance' && maskTool.part.type !== 'ai' && (
        <MaskOverlay geo={geo} part={maskTool.part} brush={maskTool.brush} onPart={maskTool.onPart} hidden={maskTool.hidden}
          toOri={(x, y) => ap(css2ori, x, y)} toCss={(x, y) => ap(ori2css, x, y)} />
      )}
      {cropMode && ready && frame && geo && s && (
        <CropOverlay geo={geo} view={frame} k={v.scale / dpr} size={size} crop={s.crop} onChange={onCrop} overlay={cropOverlay} />
      )}
    </div>
  );
}

// --- crop --------------------------------------------------------------------

// Is a crop frame (oriented px) inside the photo?
function inside(geo, f) {
  const a = (f.angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([u, v]) => {
    const x = f.cx + c * u * f.hw - s * v * f.hh, y = f.cy + s * u * f.hw + c * v * f.hh;
    return x >= -0.5 && y >= -0.5 && x <= geo.ow + 0.5 && y <= geo.oh + 0.5;
  });
}

// Shrinks a frame around its centre until it fits.
function fitInside(geo, f) {
  let g = { ...f };
  for (let i = 0; i < 40 && !inside(geo, g); i++) g = { ...g, hw: g.hw * 0.97, hh: g.hh * 0.97 };
  if (!inside(geo, g)) g = { ...g, cx: geo.ow / 2, cy: geo.oh / 2 };
  for (let i = 0; i < 60 && !inside(geo, g); i++) g = { ...g, hw: g.hw * 0.97, hh: g.hh * 0.97 };
  return g;
}

// Aspect and angle changes, shared by the crop panel and the crop frame on the photo.
// aspect: undefined = the photo's own shape, 0 = free, else width / height.
function cropTools(geo, crop, onChange) {
  const f = geo.frame(crop);
  const aspect = crop?.aspect;
  return {
    f, aspect,
    setAngle: (angle) => onChange({ ...geo.toCrop(fitInside(geo, { ...f, angle })), aspect }),
    setAspect: (ratio) => {
      if (ratio === null) { onChange({ ...geo.toCrop(fitInside(geo, { ...f, hh: f.hw / (geo.ow / geo.oh) })), aspect: undefined }); return; }
      if (!ratio) { onChange({ ...geo.toCrop(f), aspect: 0 }); return; }
      const r = f.hw >= f.hh ? Math.max(ratio, 1 / ratio) : Math.min(ratio, 1 / ratio);
      onChange({ ...geo.toCrop(fitInside(geo, { ...f, hh: f.hw / r })), aspect: r });
    },
    // Landscape <-> portrait about the centre, kept inside the photo (a free crop turns as it is).
    flip: () => {
      const r = aspect === 0 ? f.hh / f.hw : 1 / (aspect || geo.ow / geo.oh);
      const area = f.hw * f.hh;
      const hw = Math.sqrt(area * r), hh = hw / r;
      onChange({ ...geo.toCrop(fitInside(geo, { ...f, hw, hh })), aspect: aspect === 0 ? 0 : r });
    },
  };
}

function CropOverlay({ geo, view, k, size, crop, onChange, overlay }) {
  const f = geo.frame(crop);
  // Screen (css px, from the centre of the stage) <-> oriented px, for a view turned by its angle.
  const a = (view.angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const toScreen = (x, y) => { const dx = x - view.cx, dy = y - view.cy; return [(c * dx + s * dy) * k + size.w / 2, (-s * dx + c * dy) * k + size.h / 2]; };
  const fromScreen = (X, Y) => { const dx = (X - size.w / 2) / k, dy = (Y - size.h / 2) / k; return [view.cx + c * dx - s * dy, view.cy + s * dx + c * dy]; };
  const [cx, cy] = toScreen(f.cx, f.cy);
  const box = { left: cx - f.hw * k, top: cy - f.hh * k, width: 2 * f.hw * k, height: 2 * f.hh * k };
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const aspect = crop?.aspect;

  const begin = (e, mode) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    // The ratio the drag starts from (the photo's own unless set; 0 = free).
    const ratio = aspect || (aspect === 0 ? 0 : geo.ow / geo.oh);
    drag.current = { mode, x: e.clientX, y: e.clientY, box: { ...box }, ratio, aspect };
    setDragging(true);
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    let { left, top, width, height } = d.box;
    if (d.mode === 'move') { left += dx; top += dy; }
    else {
      if (d.mode.includes('l')) { left += dx; width -= dx; }
      if (d.mode.includes('r')) width += dx;
      if (d.mode.includes('t')) { top += dy; height -= dy; }
      if (d.mode.includes('b')) height += dy;
      if (width < 24 || height < 24) return;
      let ratio = d.ratio;
      const corner = d.mode.length === 2;
      // Like Lightroom: a corner pulled past the diagonal turns a locked
      // ratio between landscape and portrait.
      if (ratio && corner && Math.abs(ratio - 1) > 1e-3 && (height > width) !== (ratio < 1)) ratio = 1 / ratio;
      if (ratio) {
        // Keep the ratio from the side the pointer leads, anchored on the opposite side.
        if (d.mode === 't' || d.mode === 'b' || (corner && ratio < 1)) width = height * ratio;
        else height = width / ratio;
        if (d.mode.includes('l')) left = d.box.left + d.box.width - width;
        if (d.mode.includes('t')) top = d.box.top + d.box.height - height;
      }
      if (ratio !== d.ratio) d.flipped = ratio;
      else d.flipped = null;
    }
    const [ncx, ncy] = fromScreen(left + width / 2, top + height / 2);
    const next = { cx: ncx, cy: ncy, hw: width / 2 / k, hh: height / 2 / k, angle: f.angle };
    if (inside(geo, next)) onChange({ ...geo.toCrop(next), aspect: d.flipped ?? d.aspect });
  };
  const end = () => { drag.current = null; setDragging(false); };

  const handles = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];
  const grid = overlay === 'always' || (overlay === 'auto' && dragging);
  return (
    <>
      <div className="crop-shade" style={{ clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${box.left}px ${box.top}px, ${box.left}px ${box.top + box.height}px, ${box.left + box.width}px ${box.top + box.height}px, ${box.left + box.width}px ${box.top}px, ${box.left}px ${box.top}px)` }} />
      <div className="crop-box" style={box} onPointerDown={(e) => begin(e, 'move')} onPointerMove={move} onPointerUp={end}>
        {grid && <div className="crop-grid" />}
        {handles.map((h) => <div key={h} className={`crop-handle ${h}`} onPointerDown={(e) => begin(e, h)} onPointerMove={move} onPointerUp={end} />)}
      </div>
    </>
  );
}

// Lightroom's Crop & Straighten tool, at the top of the panel while cropping.
const CROP_ASPECTS = [['orig', 'Original', null], ['free', 'Custom', 0], ['1:1', '1 x 1', 1], ['4:5', '4 x 5 / 8 x 10', 4 / 5], ['8.5:11', '8.5 x 11', 8.5 / 11], ['5:7', '5 x 7', 5 / 7], ['2:3', '2 x 3 / 4 x 6', 2 / 3], ['4:3', '4 x 3', 3 / 4], ['16:9', '16 x 9', 9 / 16], ['16:10', '16 x 10', 10 / 16]];
const OVERLAYS = [['always', 'Always'], ['auto', 'Auto'], ['never', 'Never']];
const ANGLE = { key: 'angle', label: 'Angle', min: -45, max: 45, step: 0.01, def: 0, decimals: 2 };

function CropPanel({ s, geo, update, overlay, setOverlay, onClose }) {
  const onChange = (c) => update({ crop: c });
  const { f, aspect, setAngle, setAspect } = cropTools(geo, s.crop, onChange);
  const ratio = (r) => Math.max(r, 1 / r);
  const current = aspect === undefined ? 'orig' : aspect === 0 ? 'free'
    : (CROP_ASPECTS.find(([, , r]) => r && Math.abs(ratio(r) - ratio(aspect)) < 1e-3)?.[0] || 'free');
  const locked = aspect !== 0;
  const toggleLock = () => {
    if (locked) onChange({ ...geo.toCrop(f), aspect: 0 });
    else onChange({ ...geo.toCrop(f), aspect: f.hw / f.hh });
  };
  return (
    <section className="dev-section open dev-tool">
      <div className="dev-section-head"><span className="grow">Crop &amp; straighten</span></div>
      <div className="dev-section-body">
        <div className="dev-line dev-wb"><span className="muted">Aspect</span>
          <span className="dev-line">
            <Dropdown value={current} options={CROP_ASPECTS.map(([value, label]) => ({ value, label }))}
              onChange={(v) => setAspect(CROP_ASPECTS.find(([k]) => k === v)[2])} />
            <button className={`icon-btn sm${locked ? ' on' : ''}`} onClick={toggleLock} title={locked ? 'Aspect locked: click to crop freely' : 'Lock the aspect'}><Icon name={locked ? 'lock' : 'unlock'} size={14} /></button>
          </span>
        </div>
        <Slider sl={ANGLE} value={f.angle} def={0} onSet={(_, v) => setAngle(v)} />
        <label className="dev-check"><input type="checkbox" checked={!!s.constrainCrop}
          onChange={(e) => update((old) => ({ ...old, constrainCrop: e.target.checked, crop: e.target.checked ? constrainedCrop(geo, old) : old.crop }))} />Constrain to image</label>
        <div className="dev-line dev-wb"><span className="muted">Tool overlay</span>
          <Dropdown value={overlay} options={OVERLAYS.map(([value, label]) => ({ value, label }))} onChange={setOverlay} />
        </div>
        <div className="dev-line dev-tool-foot">
          <button className="btn btn-sm btn-ghost" onClick={() => onChange(null)} disabled={!s.crop}>Reset</button>
          <button className="btn btn-sm" onClick={onClose} title="Enter">Close</button>
        </div>
      </div>
    </section>
  );
}

// --- the panel ---------------------------------------------------------------

const PANELS_KEY = 'flightroom-develop-panels';

// What the Profile menu's tooltip says about where the colour comes from.
function profileNote(info, profile) {
  if (profile === 'agx') return 'darktable\'s AgX film look';
  const r = adobeRendering(info, profile);
  if (r && !r.dcp.builtIn) return 'Adobe\'s own profile for this camera, from Lightroom or Adobe DNG Converter on this computer';
  if (r) return 'Adobe\'s colour processing with this camera\'s colour matrices, matched to Lightroom';
  return 'A close match to the camera\'s own look';
}

function Panel({ s, info, geo, asShot, update, meta, rating, keys, onRate, onReset, onCopy, onPaste, edited, picking, onPick, onAutoWb, onAutoTone, cropMode, cropOverlay, setCropOverlay, onCropClose, override, photo, ensureAi, onDenoised, gradeHidden, onGradeHide, mood, looks }) {
  const [open, setOpen] = useState(() => {
    try { return JSON.parse(localStorage.getItem(PANELS_KEY)) || { basic: true }; } catch { return { basic: true }; }
  });
  // Solo mode (Lightroom's, from a panel's right-click): opening a panel closes the others.
  const [solo, setSoloState] = useState(() => { try { return localStorage.getItem('flightroom-panel-solo') === '1'; } catch { return false; } });
  const setSolo = (v) => { setSoloState(v); try { localStorage.setItem('flightroom-panel-solo', v ? '1' : '0'); } catch {} };
  const keepOpen = (n) => { try { localStorage.setItem(PANELS_KEY, JSON.stringify(n)); } catch {} return n; };
  const toggleSection = (id) => setOpen((o) => keepOpen(solo && !o[id] ? { [id]: true } : { ...o, [id]: !o[id] }));
  const setAll = (on) => setOpen(() => keepOpen(on ? Object.fromEntries(SECTIONS.map((x) => [x.id, true])) : {}));

  // One stable setter for every slider, so moving one redraws only that one.
  const set = useCallback((k, v) => update((old) => {
    const n = { ...old, [k]: v };
    if (k === 'temp' || k === 'tint') n.wb = 'Custom';
    if (n.constrainCrop && TRANSFORM_KEYS.includes(k)) n.crop = constrainedCrop(geo, n);
    return n;
  }, 'Develop Settings', k), [update, geo]);

  const pickWb = (name) => {
    if (name === 'Auto') { onAutoWb(); return; }
    const p = WB_PRESETS.find(([n]) => n === name);
    if (name === 'As Shot') update({ wb: name, temp: asShot.temp, tint: asShot.tint });
    else if (p?.[1]) update({ wb: name, temp: p[1], tint: p[2] });
    else update({ wb: name });
  };

  const bodies = {
    basic: () => (
      <>
        <div className="dev-line"><span className="muted">Treatment</span>
          <div className="seg small">
            <button className={!s.bw ? 'on' : ''} onClick={() => update({ bw: false })}>Color</button>
            <button className={s.bw ? 'on' : ''} onClick={() => update({ bw: true })}>B&amp;W</button>
          </div>
        </div>
        <div className="dev-line dev-wb"><span className="muted">Profile</span>
          <Dropdown value={s.profile || 'adobe'} options={PROFILES.map(([value, label]) => ({ value, label }))} onChange={(v) => { rememberProfile(v); update({ profile: v }); }}
            title={profileNote(info, s.profile)} />
        </div>
        <LookPicker s={s} set={set} update={update} {...looks} />
        <div className="dev-line dev-wb"><span className="muted">WB</span>
          <span className="dev-line">
            <button className={`icon-btn sm${picking ? ' on' : ''}`} onClick={onPick} title="White balance selector (W): click something white or grey"><Icon name="picker" size={15} /></button>
            <Dropdown value={s.wb} options={WB_PRESETS.map(([value]) => ({ value, label: value }))} onChange={pickWb} />
          </span>
        </div>
        <Groups sec={SECTION.basic} s={s} asShot={asShot} set={set} untitled={['White balance']}
          hide={SLIDERS.filter((sl) => sl.tm && sl.tm !== activeToneMap(s)).map((sl) => sl.key)}
          before={{
            'Tone mapping': (
              <div className="dev-line dev-wb"><span className="muted">Mapper</span>
                <Dropdown value={activeToneMap(s)} options={TONE_MAPPERS.map(([value, label]) => ({ value, label }))}
                  onChange={(v) => update((old) => ({ ...old, toneMap: v, ...(v === 'none' && old.profile === 'agx' ? { profile: 'adobe' } : {}) }))}
                  title="Scene-referred tone mapping (darktable style)" />
              </div>
            ),
          }}
          extra={{ Tone: <button className="btn btn-sm btn-ghost" onClick={onAutoTone} title="Set the tone sliders for this photo">Auto</button> }} />
      </>
    ),
    curve: () => <ToneCurve s={s} set={set} update={update} />,
    color: () => <ColorMixer s={s} set={set} />,
    grading: () => <><ColorGrading s={s} set={set} hidden={gradeHidden} onHide={onGradeHide} /><Groups sec={SECTION.grading} s={s} asShot={asShot} set={set} /></>,
    detail: () => <><AiDenoise photo={photo} info={info} s={s} set={set} ensure={ensureAi} onDenoised={onDenoised} /><Groups sec={SECTION.detail} s={s} asShot={asShot} set={set} /></>,
    lens: () => (
      <>
        <label className="dev-check"><input type="checkbox" checked={!!s.removeCA} onChange={(e) => update({ removeCA: e.target.checked })} />Remove chromatic aberration</label>
        <label className="dev-check"><input type="checkbox" checked={!!s.lensProfile} onChange={(e) => update({ lensProfile: e.target.checked })} />Enable profile corrections</label>
        {info?.lens?.required
          ? <p className="muted small">Camera's distortion correction applied.</p>
          : info?.lens
            ? <p className="muted small">{s.lensProfile ? 'Camera\'s distortion correction applied.' : 'Turn on to use the camera\'s distortion correction.'}</p>
            : s.lensProfile && <p className="muted small" title="Flightroom can only apply corrections the camera writes into the file (Nikon Z bodies). Lightroom applies its own lens profile when it reads this photo.">No correction in this file: use the sliders below.</p>}
        <Groups sec={SECTION.lens} s={s} asShot={asShot} set={set} />
      </>
    ),
    transform: () => (
      <>
        <Groups sec={SECTION.transform} s={s} asShot={asShot} set={set} />
        <label className="dev-check"><input type="checkbox" checked={!!s.constrainCrop}
          onChange={(e) => update((old) => ({ ...old, constrainCrop: e.target.checked, crop: e.target.checked ? constrainedCrop(geo, old) : old.crop }))} />Constrain crop</label>
      </>
    ),
    effects: () => (
      <>
        <div className="dev-line dev-wb"><span className="muted">Style</span>
          <Dropdown value={s.vignetteStyle || 1} options={VIGNETTE_STYLES.map(([value, label]) => ({ value, label }))} onChange={(v) => update({ vignetteStyle: v })} />
        </div>
        <Groups sec={SECTION.effects} s={s} asShot={asShot} set={set} only={(g) => g.title !== 'Glow'} hide={s.vignetteStyle === 3 ? ['vignetteHighlights'] : []} />
        <GlowGroup s={s} set={set} update={update} />
      </>
    ),
    calibration: () => <Groups sec={SECTION.calibration} s={s} asShot={asShot} set={set} />,
  };

  return (
    <div className="dev-panel-inner">
      <Histogram />
      <div className="dev-shot">
        <span>{meta?.model || info.camera}</span>
        <ShotLine meta={meta} />
      </div>
      <Vectorscope />
      <div className="dev-row">
        <div className="stars small-stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className={`star${n <= rating ? ' on' : ''}`} onClick={() => onRate(n === rating ? 0 : n)} title={`${n} star${n > 1 ? 's' : ''} (key ${keyLabel(keys[n])})`}>★</button>
          ))}
        </div>
        <div className="grow" />
        <button className="icon-btn" title="Copy settings (Ctrl+C)" onClick={onCopy}><Icon name="copy" size={15} /></button>
        <button className="icon-btn" title="Paste settings (Ctrl+V)" onClick={onPaste || undefined} disabled={!onPaste}><Icon name="paste" size={15} /></button>
        <button className="btn btn-sm" onClick={onReset} disabled={!edited} title="Back to how the camera shot it. Edits are saved next to each photo (.xmp), where Lightroom reads them; your RAW files are never changed.">Reset all</button>
      </div>
      {cropMode && <CropPanel s={s} geo={geo} update={update} overlay={cropOverlay} setOverlay={setCropOverlay} onClose={onCropClose} />}
      {!override && (
        <section className={`dev-section${open.mood !== false ? ' open' : ''}`}>
          <div className="dev-section-head" role="button" tabIndex={0} onClick={() => setOpen((o) => keepOpen({ ...o, mood: o.mood === false }))}
            onKeyDown={(e) => { if (e.key === 'Enter') setOpen((o) => keepOpen({ ...o, mood: o.mood === false })); }}>
            <span className="grow">AI grade</span>
            <span className="dev-caret">{open.mood !== false ? '▾' : '▸'}</span>
          </div>
          {open.mood !== false && <div className="dev-section-body"><MoodPanel mood={mood} /></div>}
        </section>
      )}
      {override || SECTIONS.map((sec) => {
        const changed = sectionEdited(s, sec.id, asShot);
        return (
          <section key={sec.id} className={`dev-section${open[sec.id] ? ' open' : ''}`}>
            <div className="dev-section-head" role="button" tabIndex={0} onClick={() => toggleSection(sec.id)}
              onKeyDown={(e) => { if (e.key === 'Enter') toggleSection(sec.id); }}
              onContextMenu={(e) => openMenu(e, [
                { heading: sec.title },
                { label: `Reset ${sec.title}`, icon: 'reset', disabled: !changed, onClick: () => update((old) => resetSection(old, sec.id, asShot)) },
                '-',
                { label: 'Solo mode', checked: solo, onClick: () => setSolo(!solo) },
                { label: 'Expand all panels', onClick: () => setAll(true) },
                { label: 'Collapse all panels', onClick: () => setAll(false) },
                '-',
                { label: 'Reset all settings', icon: 'reset', onClick: onReset },
              ])}>
              {changed && !open[sec.id] && <span className="dev-dot" title="Edited" />}
              <span className="grow">{sec.title}</span>
              <span className={`dev-reset${changed ? ' on' : ''}`} role="button" title={`Reset ${sec.title}`}
                onClick={(e) => { e.stopPropagation(); update((old) => resetSection(old, sec.id, asShot)); }}><Icon name="reset" size={13} /></span>
              <span className="dev-caret">{open[sec.id] ? '▾' : '▸'}</span>
            </div>
            {open[sec.id] && <div className="dev-section-body">{bodies[sec.id]()}</div>}
          </section>
        );
      })}
    </div>
  );
}

const SECTION = Object.fromEntries(SECTIONS.map((sec) => [sec.id, sec]));

// Glow, as Lightroom 16 lays it out.
function GlowGroup({ s, set, update }) {
  // Amount, the Style menu, then every slider, always shown.
  const [amount, ...rest] = SECTION.effects.groups.find((g) => g.title === 'Glow').sliders;
  return (
    <div className="dev-group">
      <div className="dev-group-title">Glow</div>
      <Slider sl={amount} value={s[amount.key]} def={amount.def} onSet={set} />
      <div className="dev-line dev-wb"><span className="muted">Style</span>
        <Dropdown value={s.glowStyle || DEFAULT_STYLE} options={GLOW_STYLES.map(([value, label]) => ({ value, label }))} onChange={(v) => update({ glowStyle: v })} />
      </div>
      {rest.map((x) => <Slider key={x.key} sl={x} value={s[x.key]} def={x.def} onSet={set} />)}
    </div>
  );
}

// A section's plain sliders, in their groups. `extra` puts something beside a group's title.

function Groups({ sec, s, asShot, set, only, hide = [], untitled = [], extra = {}, before = {} }) {
  const groups = only ? sec.groups.filter(only) : sec.groups;
  return groups.map((g) => (
    <div key={g.title} className="dev-group">
      {(sec.groups.length > 1 || g.title !== sec.title) && !untitled.includes(g.title) ? (
        <div className="dev-group-title dev-line">{g.title}{extra[g.title]}</div>
      ) : null}
      {before[g.title]}
      {g.sliders.filter((sl) => !hide.includes(sl.key)).map((sl) => (
        <Slider key={sl.key} sl={sl} value={s[sl.key]} def={sl.key === 'temp' ? asShot.temp : sl.key === 'tint' ? asShot.tint : sl.def} onSet={set} />
      ))}
    </div>
  ));
}

const fmtShutter = (t) => (!t ? null : t >= 1 ? `${+t.toFixed(1)}s` : `1/${Math.round(1 / t)}`);
function ShotLine({ meta }) {
  if (!meta || meta.error) return null;
  return <span className="muted">{[meta.iso && `ISO ${meta.iso}`, meta.focalLength && `${Math.round(meta.focalLength)}mm`, meta.fNumber && `f/${+meta.fNumber.toFixed(1)}`, fmtShutter(meta.exposure)].filter(Boolean).join('  ')}</span>;
}

// Each channel's counts through a short [1 4 6 4 1] filter: the histogram is
// counted from a small copy of the photo, which leaves it ragged.
function smoothBins(bins) {
  return bins.map((b) => {
    const out = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      let t = 0, n = 0;
      [1, 4, 6, 4, 1].forEach((k, j) => { const x = i + j - 2; if (x >= 0 && x < 256) { t += k * b[x]; n += k; } });
      out[i] = t / n;
    }
    return out;
  });
}

// Lightroom's histogram colours, measured from its panel.
const HIST_FILLS = [[0, 'rgba(236,40,40,0.82)'], [2, 'rgba(10,100,225,0.82)'], [1, 'rgba(46,172,74,0.82)']];
const HIST_GREY = 'rgb(194,194,194)';

let lastHistogram = null;
if (typeof window !== 'undefined') window.addEventListener('develop:hist', (e) => { lastHistogram = e.detail; });

export function Histogram() {
  const ref = useRef();
  // Each new histogram is eased into over a few frames, so it glides rather
  // than jumps while a slider moves.
  const anim = useRef({ shown: null, target: null, bins: null, raf: 0 });
  const [, tick] = useState(0);
  useEffect(() => {
    const a = anim.current;
    const step = () => {
      a.raf = 0;
      if (!a.target) return;
      if (!a.shown) a.shown = a.target.map((b) => Float32Array.from(b));
      let moving = false;
      for (let ch = 0; ch < 3; ch++) {
        const sh = a.shown[ch], tg = a.target[ch];
        for (let i = 0; i < 256; i++) {
          const d = tg[i] - sh[i];
          if (Math.abs(d) > Math.max(0.5, tg[i] * 0.004)) { sh[i] += d * 0.45; moving = true; } else sh[i] = tg[i];
        }
      }
      tick((n) => n + 1);
      if (moving) a.raf = requestAnimationFrame(step);
    };
    const on = (e) => {
      a.bins = e.detail;
      if (!e.detail) { a.target = a.shown = null; tick((n) => n + 1); return; }
      // Counts as fractions of the pixels, so photos of any size blend.
      const total = e.detail[0].reduce((x, y) => x + y, 0) || 1;
      a.target = smoothBins(e.detail).map((b) => b.map((v) => (v / total) * 1e5));
      if (!a.raf) a.raf = requestAnimationFrame(step);
    };
    if (lastHistogram) on({ detail: lastHistogram });
    window.addEventListener('develop:hist', on);
    return () => { window.removeEventListener('develop:hist', on); cancelAnimationFrame(a.raf); };
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const { shown: smooth, bins } = anim.current;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.floor(c.clientWidth * dpr), h = Math.floor(c.clientHeight * dpr);
    // Sized only when its size changes: setting it throws the canvas's memory away, and this runs every frame the histogram glides.
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    if (!bins) return;
    // Drawn as Lightroom draws it: counts to scale, lightly smoothed, each
    // channel a see-through fill (red, then blue, then green on top, which is
    // what gives Lightroom's olive and teal where two overlap, never pink),
    // and light grey wherever all three overlap.
    if (!smooth) return;
    let max = 1e-6;
    for (const b of smooth) for (let i = 2; i < 254; i++) max = Math.max(max, b[i]);
    const yAt = (ch, i) => h - Math.min(1, smooth[ch][i] / max) * h * 0.95;
    const fill = (style, y) => {
      ctx.fillStyle = style;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * w, y(i));
      ctx.lineTo(w, h);
      ctx.fill();
    };
    HIST_FILLS.forEach(([ch, style]) => fill(style, (i) => yAt(ch, i)));
    fill(HIST_GREY, (i) => Math.max(yAt(0, i), yAt(1, i), yAt(2, i)));
    const total = bins[0].reduce((a, b) => a + b, 0);
    const lo = (bins[0][0] + bins[1][0] + bins[2][0]) / total / 3, hi = (bins[0][255] + bins[1][255] + bins[2][255]) / total / 3;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = lo > 0.002 ? '#5aa0ff' : 'rgba(255,255,255,0.15)';
    ctx.fillRect(3 * dpr, 3 * dpr, 7 * dpr, 7 * dpr);
    ctx.fillStyle = hi > 0.002 ? '#ff5c6c' : 'rgba(255,255,255,0.15)';
    ctx.fillRect(w - 10 * dpr, 3 * dpr, 7 * dpr, 7 * dpr);
  });
  return <canvas className="dev-hist" ref={ref} title="Histogram. Corner boxes light up when shadows (left) or highlights (right) clip; press J to see where." />;
}

// --- icon tabs (Lightroom's "Adjust:" row) -----------------------------------------

const TAB_ICONS = {
  parametric: <svg viewBox="0 0 20 20"><path d="M3 16c4 0 4-12 7-12s3 6 7 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /><path d="M3 12c4 0 5-6 8-6s3 3 6 3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity=".55" /></svg>,
  point: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" fill="#ebebeb" /></svg>,
  red: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6" fill="none" stroke="#ff5f5f" strokeWidth="2" /></svg>,
  green: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6" fill="none" stroke="#4fd46e" strokeWidth="2" /></svg>,
  blue: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6" fill="none" stroke="#5c95ff" strokeWidth="2" /></svg>,
  threeWay: <svg viewBox="0 0 20 20"><circle cx="10" cy="5.5" r="3.4" fill="#ebebeb" /><circle cx="5.5" cy="13.5" r="3.4" fill="#ebebeb" /><circle cx="14.5" cy="13.5" r="3.4" fill="#ebebeb" /></svg>,
  shadows: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" fill="#2a2a2a" stroke="#ebebeb" strokeWidth="1.6" /></svg>,
  midtones: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" fill="#707070" stroke="#ebebeb" strokeWidth="1.6" /></svg>,
  highlights: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" fill="#ebebeb" stroke="#ebebeb" strokeWidth="1.6" /></svg>,
  global: <svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5" fill="none" stroke="#ebebeb" strokeWidth="1.6" /><path d="M10 3.5a6.5 6.5 0 0 1 0 13z" fill="#ebebeb" /></svg>,
};

// tabs: [key, icon, title], null = a divider.
function IconTabs({ tabs, value, onChange }) {
  return (
    <div className="dev-icontabs">
      <span className="muted">Adjust</span>
      {tabs.map((t, i) => (t ? (
        <button key={t[0]} className={value === t[0] ? 'on' : ''} title={t[2]} onClick={() => onChange(t[0])}>{TAB_ICONS[t[1]]}</button>
      ) : <i key={`d${i}`} className="dev-icontabs-div" />))}
    </div>
  );
}

// --- tone curve ----------------------------------------------------------------

const CURVE_MODES = [['parametric', 'parametric', 'Parametric curve'], ['curve', 'point', 'Point curve'], null, ['curveR', 'red', 'Red channel'], ['curveG', 'green', 'Green channel'], ['curveB', 'blue', 'Blue channel']];

function ToneCurve({ s, set, update }) {
  const [mode, setMode] = useState(() => localStorage.getItem('flightroom-curve-mode') || 'parametric');
  const pick = (m) => { setMode(m); try { localStorage.setItem('flightroom-curve-mode', m); } catch {} };
  const parametricMode = mode === 'parametric';
  return (
    <>
      <IconTabs tabs={CURVE_MODES} value={mode} onChange={pick} />
      <CurveEditor s={s} channel={parametricMode ? 'curve' : mode} readOnly={parametricMode} set={set} />
      {mode === 'curve' && (
        <div className="dev-line dev-wb"><span className="muted">Point curve</span>
          <Dropdown value={curveName(s.curve)} options={[...CURVE_PRESETS.map(([value]) => ({ value, label: value })), ...(curveName(s.curve) === 'Custom' ? [{ value: 'Custom', label: 'Custom', disabled: true }] : [])]}
            onChange={(v) => update({ curve: CURVE_PRESETS.find(([n]) => n === v)[1] })} />
        </div>
      )}
      <Groups sec={SECTION.curve} s={s} asShot={null} set={set} only={(g) => parametricMode || !g.parametric} />
    </>
  );
}

// --- color mixer -----------------------------------------------------------------

const SWATCH = COLOR_HUES.map((h) => `hsl(${h} 80% 55%)`);
const MIXER_MODES = [['color', 'Color'], ['hue', 'Hue'], ['sat', 'Saturation'], ['lum', 'Luminance'], ['all', 'All']];
const KIND_LABEL = { hue: 'Hue', sat: 'Saturation', lum: 'Luminance' };

function ColorMixer({ s, set }) {
  const [mode, setMode] = useState(() => localStorage.getItem('flightroom-mixer-mode') || 'color');
  const [color, setColor] = useState(0);
  const pick = (m) => { setMode(m); try { localStorage.setItem('flightroom-mixer-mode', m); } catch {} };
  if (s.bw) {
    return (
      <div className="dev-mixer">
        <div className="dev-group-title">Black &amp; white mix</div>
        {COLORS.map((c, i) => <Slider key={i} sl={SLIDER[`gray${i}`]} value={s[`gray${i}`]} def={0} color={SWATCH[i]} onSet={set} />)}
      </div>
    );
  }
  const row = (kind, i, label) => {
    const sl = SLIDER[`${kind}${i}`];
    return <Slider key={sl.key} sl={label ? { ...sl, label } : sl} value={s[sl.key]} def={0} color={SWATCH[i]} onSet={set} />;
  };
  return (
    <div className="dev-mixer">
      <div className="dev-line dev-wb"><span className="muted">Adjust</span>
        <Dropdown value={mode} options={MIXER_MODES.map(([value, label]) => ({ value, label }))} onChange={pick} />
      </div>
      {mode === 'color' ? (
        <>
          <div className="dev-dots">
            {COLORS.map((c, i) => (
              <button key={c} title={c} style={{ background: SWATCH[i] }} onClick={() => setColor(i)}
                className={`${color === i ? 'on' : ''}${s[`hue${i}`] || s[`sat${i}`] || s[`lum${i}`] ? ' edited' : ''}`} />
            ))}
          </div>
          {['hue', 'sat', 'lum'].map((k) => row(k, color, KIND_LABEL[k]))}
        </>
      ) : mode === 'all' ? (
        ['hue', 'sat', 'lum'].map((k) => (
          <div key={k} className="dev-group"><div className="dev-group-title">{KIND_LABEL[k]}</div>{COLORS.map((c, i) => row(k, i))}</div>
        ))
      ) : COLORS.map((c, i) => row(mode, i))}
    </div>
  );
}

// --- color grading ---------------------------------------------------------------

const WHEELS = [['gMid', 'Midtones'], ['gShadow', 'Shadows'], ['gHigh', 'Highlights'], ['gGlobal', 'Global']];
const GRADE_VIEWS = [['3way', 'threeWay', '3-Way'], null, ['gShadow', 'shadows', 'Shadows'], ['gMid', 'midtones', 'Midtones'], ['gHigh', 'highlights', 'Highlights'], null, ['gGlobal', 'global', 'Global']];

function ColorGrading({ s, set, hidden, onHide }) {
  const [view, setView] = useState('3way');
  const wheels = view === '3way' ? WHEELS.slice(0, 3) : WHEELS.filter(([k]) => k === view);
  return (
    <>
      <IconTabs tabs={GRADE_VIEWS} value={view} onChange={setView} />
      <div className={`dev-wheels${view === '3way' ? '' : ' one'}`}>
        {wheels.map(([k, title]) => <Wheel key={k} k={k} title={title} s={s} set={set} big={view !== '3way'} hidden={hidden?.has(k)} onHide={onHide} />)}
      </div>
    </>
  );
}

// Lightroom's wheel: hue counter-clockwise from red at the right (green upper
// left, blue below), saturation the distance from the grey centre. The ring is
// the puck; the dot outside shows the hue at full strength and drags the hue
// alone. Shift-drag on the wheel changes only saturation.
function Wheel({ k, title, s, set, big, hidden, onHide }) {
  const ref = useRef();
  const hue = s[`${k}Hue`] || 0, sat = s[`${k}Sat`] || 0;
  const drag = useRef(null);
  const at = (e) => {
    const r = ref.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1;
    let h = Math.round((Math.atan2(-y, x) * 180) / Math.PI);
    if (h < 0) h += 360;
    return [h % 360, Math.min(100, Math.round(Math.hypot(x, y) * 100))];
  };
  // One change per screen frame, however fast the mouse reports.
  const apply = (e) => {
    const [h, sa] = at(e);
    const d = drag.current;
    d.want = d.hueOnly ? [h, null] : [e.shiftKey ? null : h, sa];
    if (!d.raf) d.raf = requestAnimationFrame(() => { d.raf = 0; commit(d); });
  };
  const commit = (d) => {
    const [h, sa] = d.want;
    if (h !== null) set(`${k}Hue`, h);
    if (sa !== null) set(`${k}Sat`, sa);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.raf) { cancelAnimationFrame(d.raf); commit(d); }
  };
  const start = (hueOnly) => (e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { hueOnly }; apply(e); };
  const events = { onPointerMove: (e) => drag.current && apply(e), onPointerUp: end, onLostPointerCapture: end };
  const a = (hue * Math.PI) / 180, r = sat / 100, cos = +Math.cos(a).toFixed(4), sin = +Math.sin(a).toFixed(4);
  return (
    <div className={`dev-wheel${k === 'gMid' ? ' wheel-mid' : ''}${hidden ? ' hidden' : ''}`}>
      <div className="dev-wheel-title">{title}</div>
      <div className="dev-wheel-disc" ref={ref} title={`Hue ${hue}, saturation ${sat}. Drag to tint (Shift: saturation only), double-click to reset`}
        onPointerDown={start(false)} {...events} onDoubleClick={() => { set(`${k}Hue`, 0); set(`${k}Sat`, 0); }}>
        <span className="dev-wheel-centre" />
        <span className="dev-wheel-knob" style={{ left: `${50 + cos * r * 50}%`, top: `${50 - sin * r * 50}%` }} />
        <span className={`dev-wheel-hue${sat ? '' : ' off'}`} title={`Hue ${hue}: drag to change the hue only`} onPointerDown={start(true)} {...events}
          style={{ left: `calc(50% + ${cos} * (50% + 11px))`, top: `calc(50% - ${sin} * (50% + 11px))`, background: sat ? `hsl(${hue} 100% 25%)` : undefined }} />
      </div>
      {big && <><Slider sl={SLIDER[`${k}Hue`]} value={hue} def={0} onSet={set} /><Slider sl={SLIDER[`${k}Sat`]} value={sat} def={0} onSet={set} /></>}
      <button className={`dev-wheel-eye${hidden ? ' on' : ''}`} title={`Hold to hide this ${title.toLowerCase()} grade`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); onHide?.(k, true); }}
        onPointerUp={() => onHide?.(k, false)} onLostPointerCapture={() => onHide?.(k, false)}>
        <Icon name={hidden ? 'eyeOff' : 'eye'} size={13} />
      </button>
      <Slider sl={SLIDER[`${k}Lum`]} value={s[`${k}Lum`]} def={0} onSet={set} />
    </div>
  );
}

