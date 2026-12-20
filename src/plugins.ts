// Plugins (Hermes MCP servers) presented for a human: names, collections, icons, states.
import {
  type SimpleIcon,
  siAirtable,
  siAlgolia,
  siAlltrails,
  siAsana,
  siAtlassian,
  siBetterstack,
  siBuildkite,
  siCalendly,
  siCircleci,
  siClickup,
  siCloudflare,
  siCloudinary,
  siDatadog,
  siDropbox,
  siFigma,
  siGitlab,
  siGrafana,
  siHuggingface,
  siIndeed,
  siIntercom,
  siLinear,
  siMiro,
  siMixpanel,
  siN8n,
  siNeon,
  siNetlify,
  siNotion,
  siPaypal,
  siPostman,
  siPrisma,
  siRailway,
  siRobinhood,
  siSentry,
  siSquare,
  siStrava,
  siStripe,
  siSupabase,
  siTodoist,
  siTrivago,
  siUnrealengine,
  siVercel,
  siWebflow,
  siWolfram,
  siWordpress,
} from 'simple-icons'
import type { Plugin, PluginStatus } from './shared.ts'
import { t } from './i18n/index.ts'

/** Brand glyphs from simple-icons (the rest are an icon from the service site or a letter). */
export const BRAND_ICONS: Record<string, SimpleIcon> = {
  airtable: siAirtable,
  algolia: siAlgolia,
  alltrails: siAlltrails,
  asana: siAsana,
  atlassian: siAtlassian,
  betterstack: siBetterstack,
  buildkite: siBuildkite,
  calendly: siCalendly,
  circleci: siCircleci,
  clickup: siClickup,
  cloudflare: siCloudflare,
  cloudinary: siCloudinary,
  datadog: siDatadog,
  dropbox: siDropbox,
  figma: siFigma,
  gitlab: siGitlab,
  grafana: siGrafana,
  hugging_face: siHuggingface,
  indeed: siIndeed,
  intercom: siIntercom,
  linear: siLinear,
  miro: siMiro,
  mixpanel: siMixpanel,
  'n8n-official': siN8n,
  neon: siNeon,
  netlify: siNetlify,
  notion: siNotion,
  paypal: siPaypal,
  postman: siPostman,
  'prisma-postgres': siPrisma,
  railway: siRailway,
  robinhood: siRobinhood,
  sentry: siSentry,
  square: siSquare,
  strava: siStrava,
  stripe: siStripe,
  supabase: siSupabase,
  todoist: siTodoist,
  trivago: siTrivago,
  'unreal-engine': siUnrealengine,
  vercel: siVercel,
  webflow: siWebflow,
  wolfram: siWolfram,
  'wordpress-com': siWordpress,
}

const TITLES: Record<string, string> = {
  'aws-knowledge': 'AWS Knowledge',
  betterstack: 'Better Stack',
  circleci: 'CircleCI',
  clickup: 'ClickUp',
  'comfy-cloud': 'Comfy Cloud',
  context7: 'Context7',
  deepwiki: 'DeepWiki',
  gitlab: 'GitLab',
  hugging_face: 'Hugging Face',
  'microsoft-learn': 'Microsoft Learn',
  monday: 'monday.com',
  motherduck: 'MotherDuck',
  'n8n-official': 'n8n',
  paypal: 'PayPal',
  'prisma-postgres': 'Prisma Postgres',
  'twelve-data': 'Twelve Data',
  'twilio-docs': 'Twilio Docs',
  'unreal-engine': 'Unreal Engine',
  'wordpress-com': 'WordPress.com',
}

/** notion → Notion, local-youtube-stt → Local youtube stt. */
export function pluginTitle(name: string) {
  if (TITLES[name]) return TITLES[name]
  const words = name.replace(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The "Popular" collection — services people use most often every day. */
export const POPULAR = ['notion', 'linear', 'figma', 'atlassian', 'todoist', 'dropbox', 'canva', 'miro', 'stripe', 'calendly']

export const STATUS_TEXT: Record<PluginStatus, string> = {
  connected: 'Working',
  connecting: 'Connecting',
  failed: 'Failed to connect',
  needs_auth: 'Sign-in required',
  disabled: 'Disabled',
  idle: 'Not run yet',
}

/** The subtitle in the list: the description from the catalog or, for your own server, where it comes from. */
export function pluginSubtitle(p: Plugin) {
  if (p.description) return p.description
  return p.transport === 'stdio' ? t('Your own server on this computer') : p.host ? t('Your own server · {host}', { host: p.host }) : t('Your own server')
}

/** A field that should not be shown as plain text. */
export const isSecretField = (name: string) => /secret|token|key|password/i.test(name)

/** Search by name, description and domain. */
export function matches(p: Plugin, q: string) {
  const s = q.trim().toLowerCase()
  if (!s) return true
  return [p.name, pluginTitle(p.name), p.description, p.host ?? ''].some((x) => x.toLowerCase().includes(s))
}
