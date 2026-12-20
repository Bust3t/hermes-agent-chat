// Link cards: the server reads the page itself and takes its title, description and image (Open Graph).
// YouTube — through the official oEmbed. The result is cached in the database.
//
// Security: the server talks to the network as this computer, so no address from a message may reach
// the router, other services or devices on the local network (SSRF). Private addresses are filtered at the
// DNS level at connection time, so DNS spoofing between the check and the request will not work either.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { pipeline } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { youtubeId } from '../src/links.ts'
import type { LinkPreview } from '../src/shared.ts'
import { cardLayout, imageSize, type CardFacts } from './cardLayout.ts'
import { getLinkPreview, imageUsedElsewhere, saveLinkPreview } from './db.ts'
import { PUBLIC_URL } from './config.ts'

const PRIVATE = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6')

export function isPrivate(addr: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr)
  if (mapped) return PRIVATE.check(mapped[1]!, 'ipv4')
  const fam = isIP(addr)
  if (!fam) return true
  return PRIVATE.check(addr, fam === 4 ? 'ipv4' : 'ipv6')
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/** A DNS lookup that does not return private addresses: if even one answer is private, there will be no connection. */
function safeLookup(hostname: string, options: { all?: boolean; family?: number }, cb: LookupCb) {
  dnsLookup(hostname, { family: options.family ?? 0, all: true }, (err, addrs) => {
    if (err) return cb(err, '')
    if (!addrs.length || addrs.some((a) => isPrivate(a.address))) {
      return cb(Object.assign(new Error('Address in a private network'), { code: 'EBLOCKED' }), '')
    }
    if (options.all) cb(null, addrs)
    else cb(null, addrs[0]!.address, addrs[0]!.family)
  })
}

const UA = `Mozilla/5.0 (compatible; HermesChat/1.0; +${PUBLIC_URL}) facebookexternalhit/1.1`

/** A restricted GET: http(s) only, no private addresses, up to 4 redirects, up to maxBytes, 8 s total. */
async function fetchLimited(url: string, accept: string, maxBytes: number, stopAt?: string, hops = 0): Promise<{ url: string; type: string; body: Buffer }> {
  const u = new URL(url)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Unsupported protocol')
  if (u.username || u.password) throw new Error('Credentials in the address')
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new Error('Non-standard port')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && isPrivate(host)) throw new Error('Address in a private network')
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const r = (u.protocol === 'https:' ? httpsRequest : httpRequest)(
      u,
      {
        method: 'GET',
        lookup: safeLookup as never,
        timeout: 6000,
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'uk,en;q=0.8', 'Accept-Encoding': 'gzip, deflate, br' },
      },
      resolve,
    )
    r.on('timeout', () => r.destroy(new Error('Timed out')))
    r.on('error', reject)
    r.end()
  })
  const status = res.statusCode ?? 0
  if (status >= 300 && status < 400 && res.headers.location) {
    res.resume()
    if (hops >= 4) throw new Error('Too many redirects')
    return fetchLimited(new URL(res.headers.location, u).href, accept, maxBytes, stopAt, hops + 1)
  }
  if (status >= 400) {
    res.resume()
    throw new Error(`HTTP ${status}`)
  }
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase()
  const dec = enc === 'gzip' ? createGunzip() : enc === 'br' ? createBrotliDecompress() : enc === 'deflate' ? createInflate() : null
  // pipeline, not pipe: an aborted or timed-out response must close the decompressor too, otherwise reading hangs forever.
  const stream = dec ? pipeline(res, dec, () => {}) : res
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const c of stream) {
      const chunk = c as Buffer
      chunks.push(chunk)
      size += chunk.length
      if (size >= maxBytes) break
      if (stopAt && chunk.includes(stopAt)) break
    }
  } catch {
    /* dropped in the middle of the body: we take what we got */
  } finally {
    res.destroy()
  }
  return { url: u.href, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks).subarray(0, maxBytes) }
}

// ---------- HTML parsing ----------

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', laquo: '«', raquo: '»',
  hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bdquo: '„', middot: '·', copy: '©', reg: '®', trade: '™',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all
    }
    return NAMED[e.toLowerCase()] ?? all
  })
}

const clean = (s: string | undefined, max: number) => {
  const t = decodeEntities(String(s ?? '')).replace(/\s+/g, ' ').trim()
  return t ? (t.length > max ? `${t.slice(0, max - 1)}…` : t) : undefined
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  return out
}

function decode(body: Buffer, type: string): string {
  let cs = /charset=["']?([\w-]+)/i.exec(type)?.[1]
  if (!cs) cs = /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 4096).toString('latin1'))?.[1]
  try {
    return new TextDecoder(cs || 'utf-8').decode(body)
  } catch {
    return body.toString('utf8')
  }
}

/** https only: the chat page does not load mixed content, and the CSP allows images from https only. */
function httpsUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined
  try {
    const u = new URL(decodeEntities(raw.trim()), base)
    if (u.protocol === 'http:') u.protocol = 'https:'
    return u.protocol === 'https:' && u.href.length <= 2000 ? u.href : undefined
  } catch {
    return undefined
  }
}

function parsePage(html: string, finalUrl: string, url: string): { preview: LinkPreview; facts: CardFacts } {
  const head = html.split(/<\/head>/i)[0] ?? html
  const meta: Record<string, string> = {}
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0])
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase()
    if (key && a.content && !(key in meta)) meta[key] = a.content
  }
  let icon: string | undefined
  let touch: string | undefined
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0])
    const rel = (a.rel ?? '').toLowerCase()
    if (!a.href) continue
    if (rel.includes('apple-touch-icon')) touch ??= a.href
    else if (/\bicon\b/.test(rel)) icon ??= a.href
  }
  const host = new URL(finalUrl).hostname.replace(/^www\./, '')
  const image = httpsUrl(meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['og:image:url'] ?? meta['twitter:image'] ?? meta['twitter:image:src'], finalUrl)
  const num = (v: string | undefined) => (v && /^\d+$/.test(v.trim()) ? Number(v) : undefined)
  return {
    preview: {
      url,
      kind: 'link',
      title: clean(meta['og:title'] ?? meta['twitter:title'] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1], 200),
      description: clean(meta['og:description'] ?? meta['twitter:description'] ?? meta.description, 300),
      image,
      siteName: clean(meta['og:site_name'], 60) ?? host,
      icon: httpsUrl(touch ?? icon ?? '/favicon.ico', finalUrl),
    },
    facts: {
      url: finalUrl,
      image,
      width: num(meta['og:image:width']),
      height: num(meta['og:image:height']),
      type: meta['og:type'],
      card: meta['twitter:card'],
    },
  }
}

/** The card image layout (see cardLayout.ts). No size in the meta tags — we read the start of the image itself. */
async function withLayout({ preview, facts }: { preview: LinkPreview; facts: CardFacts }, ancestors: boolean): Promise<LinkPreview> {
  if (cardLayout(facts) && ancestors && (await siteImage(facts.url, facts.image!))) facts.image = undefined
  if (cardLayout(facts) && !(facts.width && facts.height)) {
    try {
      const r = await fetchLimited(facts.image!, 'image/*', 128 * 1024)
      Object.assign(facts, imageSize(r.body))
    } catch {
      /* no size — by page type */
    }
  }
  // We store the image even when we do not show it: other pages of the same site compare against it.
  return { ...preview, imageLayout: cardLayout(facts) ?? 'none' }
}

const sameImage = (a: string, b: string) => a.split('?')[0] === b.split('?')[0]

/**
 * Is this an image of the whole site or of a section: the same one as on the home page (example.com/) or at the section root
 * (example.com/docs/ for example.com/docs/guide/mcp). Those pages go into the card cache too.
 */
async function siteImage(pageUrl: string, image: string): Promise<boolean> {
  const u = new URL(pageUrl)
  const segs = u.pathname.split('/').filter(Boolean)
  const roots = [`${u.origin}/`, ...(segs.length >= 2 ? [`${u.origin}/${segs[0]}/`] : [])]
  const found = await Promise.all(roots.map((r) => load(r, false).catch(() => null)))
  return found.some((d) => d?.image && sameImage(d.image, image))
}

// ---------- YouTube ----------

async function youtube(url: string, id: string): Promise<LinkPreview> {
  const base: LinkPreview = { url, kind: 'youtube', videoId: id, siteName: 'YouTube', image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }
  const api = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`
  const r = await fetchLimited(api, 'application/json', 64 * 1024)
  const d = JSON.parse(r.body.toString('utf8')) as { title?: string; author_name?: string }
  return { ...base, title: clean(d.title, 200), channel: clean(d.author_name, 80) }
}

// ---------- Cache ----------

const OK_TTL = 7 * 86400_000
const FAIL_TTL = 3600_000
const inflight = new Map<string, Promise<LinkPreview>>()

/** A card from the cache, without going to the network (for the shared-access page). */
export function cachedPreview(url: string): LinkPreview | null {
  const c = getLinkPreview(url)
  return c ? served(JSON.parse(c.data) as LinkPreview) : null
}

/** What to send to the client: only an image that is worth showing. */
function served(d: LinkPreview): LinkPreview {
  if (d.kind !== 'link' || !d.image) return d
  // The same image on another page of the same site is a site cover, not a photo of the page.
  if (d.imageLayout === 'none' || !d.imageLayout || imageUsedElsewhere(d.url, d.image)) return { ...d, image: undefined, imageLayout: undefined }
  return d
}

export async function unfurl(url: string): Promise<LinkPreview> {
  return served(await load(url, true))
}

/** The card as it is in the cache, with its image. ancestors — whether to compare the image against the site home page. */
async function load(url: string, ancestors: boolean): Promise<LinkPreview> {
  const c = getLinkPreview(url)
  if (c) {
    const d = JSON.parse(c.data) as LinkPreview
    // Cards stored before imageLayout appeared are re-read.
    const stale = d.kind === 'link' && d.image && !d.imageLayout
    if (!stale && Date.now() - c.fetchedAt < (d.failed ? FAIL_TTL : OK_TTL)) return d
  }
  const running = inflight.get(url)
  if (running) return running
  const p = (async () => {
    const yt = youtubeId(url)
    let d: LinkPreview
    try {
      if (yt) d = await youtube(url, yt.id)
      else {
        const r = await fetchLimited(url, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 768 * 1024, '</head>')
        if (!/html|xml/i.test(r.type) && r.type) throw new Error('Not HTML')
        d = await withLayout(parsePage(decode(r.body, r.type), r.url, url), ancestors)
      }
    } catch {
      // YouTube without oEmbed (a private or deleted video) still has a thumbnail.
      d = yt ? { url, kind: 'youtube', videoId: yt.id, siteName: 'YouTube', image: `https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg`, failed: true } : { url, kind: 'link', failed: true }
    }
    saveLinkPreview(url, JSON.stringify(d))
    return d
  })().finally(() => inflight.delete(url))
  inflight.set(url, p)
  return p
}
