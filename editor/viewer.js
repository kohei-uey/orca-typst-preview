// Scrolling PDF viewer on pdf.js: lazy page rendering, zoom, links, find, and reading anchor.
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  './vendor/pdfjs/pdf.worker.min.mjs',
  import.meta.url
).href
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]
const PAGE_GAP = 10
// .pages side padding (12px each) + 1px so fractional scroller widths never overflow.
const FIT_MARGIN = 25
const MAX_HITS = 5000
const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

export function createViewer(els) {
  const view = { pdf: null, pages: [], zoom: 'fit', observer: null, generation: 0, outline: null }
  const find = { query: '', hits: [], index: -1, texts: null, generation: 0 }

  function readAnchor() {
    const top = els.scroller.scrollTop
    for (let i = 0; i < view.pages.length; i += 1) {
      const p = view.pages[i]
      const start = p.el.offsetTop - PAGE_GAP / 2
      const end = start + p.el.offsetHeight + PAGE_GAP
      if (top < end) {
        return { index: i, fraction: Math.max(0, (top - start) / (end - start)), left: els.scroller.scrollLeft }
      }
    }
    return { index: 0, fraction: 0, left: 0 }
  }

  function restoreAnchor(anchor) {
    const p = view.pages[Math.min(anchor.index, view.pages.length - 1)]
    if (!p) return
    els.scroller.scrollTop =
      p.el.offsetTop - PAGE_GAP / 2 + anchor.fraction * (p.el.offsetHeight + PAGE_GAP)
    els.scroller.scrollLeft = anchor.left
  }

  const scaleFor = (vp1) =>
    view.zoom !== 'fit' ? view.zoom : Math.max(120, els.scroller.clientWidth - FIT_MARGIN) / vp1.width
  const currentScale = () => view.pages[0]?.scale ?? 1

  async function renderPage(page, generation) {
    if (page.rendered === page.scale || generation !== view.generation) return
    page.task?.cancel()
    const ratio = window.devicePixelRatio || 1
    const viewport = page.pdfPage.getViewport({ scale: page.scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width * ratio)
    canvas.height = Math.floor(viewport.height * ratio)
    const task = page.pdfPage.render({
      canvasContext: canvas.getContext('2d', { alpha: false }),
      viewport,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined
    })
    page.task = task
    try {
      await task.promise
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn(`page render failed: ${e.message}`)
      return
    }
    page.task = null
    page.rendered = page.scale
    page.canvas?.remove()
    page.canvas = canvas
    page.el.prepend(canvas)
    void addTextLayer(page, viewport, generation)
    void addLinks(page, viewport)
  }

  async function addTextLayer(page, viewport, generation) {
    const layer = Object.assign(document.createElement('div'), { className: 'textLayer' })
    try {
      const source = page.pdfPage.streamTextContent()
      await new pdfjs.TextLayer({ textContentSource: source, container: layer, viewport }).render()
    } catch {
      return
    }
    if (generation !== view.generation || page.rendered !== viewport.scale) return
    // Keeps a drag that leaves the text from selecting the whole page.
    layer.append(Object.assign(document.createElement('div'), { className: 'endOfContent' }))
    page.textLayer?.remove()
    page.textLayer = layer
    page.canvas.after(layer)
  }

  async function addLinks(page, viewport) {
    page.el.querySelectorAll('a.link').forEach((l) => l.remove())
    const annotations = await page.pdfPage.getAnnotations({ intent: 'display' }).catch(() => [])
    for (const a of annotations) {
      if (a.subtype !== 'Link' || (!a.dest && !a.url)) continue
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect)
      const link = Object.assign(document.createElement('a'), {
        className: 'link',
        href: '#',
        title: a.url ?? 'Go to'
      })
      Object.assign(link.style, {
        left: `${Math.min(x1, x2)}px`,
        top: `${Math.min(y1, y2)}px`,
        width: `${Math.abs(x2 - x1)}px`,
        height: `${Math.abs(y2 - y1)}px`
      })
      link.addEventListener('click', (e) => {
        e.preventDefault()
        if (a.url) void orca.shell?.openExternal(a.url)
        else void goToDestination(a.dest)
      })
      page.el.append(link)
    }
  }

  async function goToDestination(dest) {
    const doc = view.pdf
    if (!doc) return
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    if (!Array.isArray(explicit)) return
    const index = typeof explicit[0] === 'number' ? explicit[0] : await doc.getPageIndex(explicit[0])
    const page = view.pages[index]
    if (!page) return
    let offset = 0
    if (explicit[1]?.name === 'XYZ' && typeof explicit[3] === 'number') {
      const vp = page.pdfPage.getViewport({ scale: page.scale })
      offset = Math.max(0, vp.convertToViewportPoint(0, explicit[3])[1] - 20)
    }
    els.scroller.scrollTop = page.el.offsetTop + offset
  }

  function observePages(generation) {
    view.observer?.disconnect()
    view.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const page = view.pages[Number(e.target.dataset.index)]
          if (page) void renderPage(page, generation)
        }
      },
      { root: els.scroller, rootMargin: '600px 0px' }
    )
    for (const page of view.pages) view.observer.observe(page.el)
  }

  function updateLabels() {
    if (els.zoomLabel) {
      const pct = `${Math.round(currentScale() * 100)}%`
      els.zoomLabel.textContent = view.zoom === 'fit' ? 'Fit' : pct
      els.zoomLabel.title = `Fit to width (now ${pct})`
    }
    if (els.pageInput && view.pages.length) {
      els.pageInput.parentElement.hidden = view.pages.length < 2
      els.pageCount.textContent = `/ ${view.pages.length}`
      els.pageInput.style.width = `${String(view.pages.length).length + 1.2}ch`
      if (document.activeElement !== els.pageInput) els.pageInput.value = String(readAnchor().index + 1)
    }
  }

  function rescale() {
    if (!view.pages.length) return updateLabels()
    const anchor = readAnchor()
    const scale = scaleFor(view.pages[0].pdfPage.getViewport({ scale: 1 }))
    for (const page of view.pages) {
      const vp = page.pdfPage.getViewport({ scale })
      page.scale = scale
      Object.assign(page.el.style, { width: `${Math.floor(vp.width)}px`, height: `${Math.floor(vp.height)}px` })
      page.el.style.setProperty('--scale-factor', String(scale))
    }
    restoreAnchor(anchor)
    observePages(view.generation)
    updateLabels()
  }

  function setZoom(zoom) {
    view.zoom = zoom
    els.scroller.classList.toggle('fit', zoom === 'fit')
    rescale()
  }

  function stepZoom(dir) {
    const s = currentScale()
    const next = dir > 0
      ? (ZOOM_STEPS.find((x) => x > s + 0.01) ?? ZOOM_STEPS.at(-1))
      : ([...ZOOM_STEPS].reverse().find((x) => x < s - 0.01) ?? ZOOM_STEPS[0])
    setZoom(next)
  }

  async function show(bytes) {
    const generation = ++view.generation
    const anchor = view.pages.length ? readAnchor() : { index: 0, fraction: 0, left: 0 }
    // Typst embeds all fonts, so no external font/cmap binaries are needed.
    const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false }).promise
    const pdfPages = []
    for (let n = 1; n <= doc.numPages; n += 1) pdfPages.push(await doc.getPage(n))
    if (generation !== view.generation) return void doc.destroy()
    const scale = scaleFor(pdfPages[0].getViewport({ scale: 1 }))
    const container = Object.assign(document.createElement('div'), { className: 'pages' })
    const pages = pdfPages.map((pdfPage, i) => {
      const vp = pdfPage.getViewport({ scale })
      const el = Object.assign(document.createElement('div'), { className: 'page' })
      el.dataset.index = String(i)
      Object.assign(el.style, { width: `${Math.floor(vp.width)}px`, height: `${Math.floor(vp.height)}px` })
      el.style.setProperty('--scale-factor', String(scale))
      container.append(el)
      return { el, pdfPage, canvas: null, textLayer: null, scale, rendered: 0, task: null }
    })
    // Paint visible pages before swapping so rebuilds do not flash.
    const first = Math.min(anchor.index, pages.length - 1)
    await Promise.all(pages.slice(first, first + 2).map((p) => renderPage(p, generation)))
    if (generation !== view.generation) return void doc.destroy()
    view.observer?.disconnect()
    for (const p of view.pages) p.task?.cancel()
    const previous = view.pdf
    els.scroller.querySelector('.pages')?.remove()
    els.scroller.append(container)
    view.pdf = doc
    view.pages = pages
    restoreAnchor(anchor)
    observePages(generation)
    updateLabels()
    if (previous) void previous.destroy()
    find.texts = null
    if (find.query) void runFind(find.query, { keepPlace: true })
    els.onChange?.()
  }

  async function pageTexts() {
    if (find.texts) return find.texts
    const texts = []
    for (const page of view.pages) {
      const items = await page.pdfPage.getTextContent().then((r) => r.items).catch(() => [])
      let text = ''
      const from = []
      const add = (ch, where) => {
        if (/\s/.test(ch)) {
          if (text.endsWith(' ') || !text) return
          ch = ' '
        }
        text += ch
        from.push(where)
      }
      items.forEach((item, i) => {
        if (typeof item.str !== 'string') return
        for (let k = 0; k < item.str.length; k += 1) add(item.str[k], [i, k])
        if (item.hasEOL) add(' ', null)
      })
      texts.push({ text: text.toLowerCase(), from, items, viewport: page.pdfPage.getViewport({ scale: 1 }) })
    }
    return (find.texts = texts)
  }

  function boxesFor(entry, start, end) {
    const runs = new Map()
    for (let c = start; c < end; c += 1) {
      const w = entry.from[c]
      if (w) runs.set(w[0], runs.has(w[0]) ? [runs.get(w[0])[0], w[1]] : [w[1], w[1]])
    }
    return [...runs].map(([i, [first, last]]) => {
      const item = entry.items[i]
      const [, , c, d, e, f] = item.transform
      const size = Math.hypot(c, d) || item.height || 10
      const per = item.str.length ? item.width / item.str.length : 0
      const x = e + per * first
      const rect = [x, f - size * 0.25, x + per * (last - first + 1), f + size * 0.85]
      const [x1, y1, x2, y2] = entry.viewport.convertToViewportRectangle(rect)
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
    })
  }

  const clearHitMarks = () => els.scroller.querySelectorAll('.find-hit').forEach((m) => m.remove())
  const report = () => {
    const res = {
      query: find.query,
      count: find.hits.length,
      index: find.index,
      capped: find.hits.length >= MAX_HITS
    }
    els.onFind?.(res)
    return res
  }

  function drawHitMarks() {
    clearHitMarks()
    find.hits.forEach((hit, i) => {
      const page = view.pages[hit.page]
      if (!page) return
      for (const box of hit.boxes) {
        const mark = Object.assign(document.createElement('div'), {
          className: i === find.index ? 'find-hit current' : 'find-hit'
        })
        Object.assign(mark.style, {
          left: `calc(var(--scale-factor) * ${box.x.toFixed(2)}px)`,
          top: `calc(var(--scale-factor) * ${box.y.toFixed(2)}px)`,
          width: `calc(var(--scale-factor) * ${box.w.toFixed(2)}px)`,
          height: `calc(var(--scale-factor) * ${box.h.toFixed(2)}px)`
        })
        page.el.append(mark)
      }
    })
  }

  function scrollToHit() {
    const hit = find.hits[find.index]
    const page = hit && view.pages[hit.page]
    if (!page || !hit.boxes.length) return
    const top = Math.min(...hit.boxes.map((b) => b.y)) * page.scale
    const left = Math.min(...hit.boxes.map((b) => b.x)) * page.scale
    els.scroller.scrollTop = Math.max(0, page.el.offsetTop + top - els.scroller.clientHeight / 3)
    if (left < els.scroller.scrollLeft || left > els.scroller.scrollLeft + els.scroller.clientWidth - 40) {
      els.scroller.scrollLeft = Math.max(0, left - 40)
    }
    updateLabels()
  }

  async function runFind(query, { keepPlace = false } = {}) {
    const generation = ++find.generation
    const prev = keepPlace ? find.hits[find.index] : null
    find.query = query
    find.hits = []
    find.index = -1
    clearHitMarks()
    const needle = query.replace(/\s+/g, ' ').trim().toLowerCase()
    if (!needle || !view.pages.length) return report()
    const texts = await pageTexts()
    if (generation !== find.generation) return
    texts.forEach((entry, pageIndex) => {
      let at = entry.text.indexOf(needle)
      while (at !== -1 && find.hits.length < MAX_HITS) {
        find.hits.push({ page: pageIndex, boxes: boxesFor(entry, at, at + needle.length) })
        at = entry.text.indexOf(needle, at + needle.length)
      }
    })
    if (find.hits.length) {
      const wanted = prev ? prev.page : readAnchor().index
      const idx = find.hits.findIndex((h) => h.page >= wanted)
      find.index = idx === -1 ? 0 : idx
    }
    drawHitMarks()
    if (!keepPlace) scrollToHit()
    return report()
  }

  function stepFind(dir) {
    if (!find.hits.length) return report()
    find.index = (find.index + dir + find.hits.length) % find.hits.length
    drawHitMarks()
    scrollToHit()
    return report()
  }

  function goToPage(n) {
    if (!view.pages.length) return
    const idx = Math.min(Math.max(1, Math.round(n)), view.pages.length) - 1
    els.scroller.scrollTop = view.pages[idx].el.offsetTop - PAGE_GAP
    updateLabels()
  }

  async function outlineEntries() {
    const doc = view.pdf
    if (!doc) return []
    if (view.outline?.doc === doc) return view.outline.entries
    const entries = []
    const walk = async (nodes) => {
      for (const node of nodes ?? []) {
        if (!node) continue
        if (node.dest) {
          const explicit = typeof node.dest === 'string'
            ? await doc.getDestination(node.dest).catch(() => null)
            : node.dest
          const ref = Array.isArray(explicit) ? explicit[0] : null
          const page = typeof ref === 'number'
            ? ref
            : ref ? await doc.getPageIndex(ref).catch(() => null) : null
          entries.push({ title: norm(node.title), dest: node.dest, page })
        }
        await walk(node.items)
      }
    }
    await walk(await doc.getOutline().catch(() => null))
    return (view.outline = { doc, entries }).entries
  }

  async function findHeading(title, occurrence = 0) {
    const entries = await outlineEntries()
    const target = norm(title)
    const matches = entries.filter((e) => e.title === target || e.title.endsWith(` ${target}`))
    return matches[occurrence] ?? matches[0] ?? entries.find((e) => e.title.includes(target)) ?? null
  }

  if (els.pageInput) {
    const input = els.pageInput
    input.addEventListener('beforeinput', (e) => { if (e.data && /\D/.test(e.data)) e.preventDefault() })
    input.addEventListener('input', () => {
      const d = input.value.replace(/\D/g, '')
      if (d !== input.value) input.value = d
    })
    const commit = () => {
      const v = Number(input.value)
      if (input.value && v >= 1) goToPage(v)
      input.value = String(readAnchor().index + 1)
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); input.blur() }
      else if (e.key === 'Escape') { input.value = String(readAnchor().index + 1); input.blur() }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        goToPage(readAnchor().index + 1 + (e.key === 'ArrowUp' ? -1 : 1))
        input.value = String(readAnchor().index + 1)
      }
    })
    input.addEventListener('focus', () => input.select())
    input.addEventListener('blur', commit)
  }

  els.scroller.addEventListener(
    'wheel',
    (e) => { if (e.ctrlKey) { e.preventDefault(); stepZoom(e.deltaY < 0 ? 1 : -1) } },
    { passive: false }
  )
  els.scroller.addEventListener('scroll', () => requestAnimationFrame(updateLabels), { passive: true })
  els.scroller.classList.add('fit')

  // Fit tracks scroller width only; height changes from find/problems should not trigger rescale.
  let resizeTimer = 0
  let width = els.scroller.clientWidth
  new ResizeObserver(() => {
    if (els.scroller.clientWidth === width) return
    width = els.scroller.clientWidth
    if (view.zoom === 'fit') { clearTimeout(resizeTimer); resizeTimer = setTimeout(rescale, 120) }
  }).observe(els.scroller)

  els.scroller.addEventListener('pointerdown', (e) => {
    if (e.button === 0) e.target.closest?.('.textLayer')?.classList.add('selecting')
  })
  document.addEventListener('pointerup', () => {
    els.scroller.querySelectorAll('.textLayer.selecting').forEach((l) => l.classList.remove('selecting'))
  })

  return {
    show,
    setZoom,
    stepZoom,
    goToHeading: async (title, occ = 0) => {
      const e = await findHeading(title, occ)
      if (!e) return false
      await goToDestination(e.dest)
      updateLabels()
      return true
    },
    headingPage: async (title, occ) => (await findHeading(title, occ))?.page ?? null,
    get currentPage() { return view.pages.length ? readAnchor().index : 0 },
    find: (q) => runFind(q),
    findNext: () => stepFind(1),
    findPrevious: () => stepFind(-1),
    clearFind: () => runFind(''),
    get findQuery() { return find.query },
    get hasDocument() { return view.pdf !== null }
  }
}
