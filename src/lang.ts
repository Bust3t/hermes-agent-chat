// The language of a text — as far as the interface needs it.

/**
 * Looks like English: at least two lowercase Latin words and no Cyrillic. That way abbreviations
 * and names ("MCP 2.0", "HolosTTS") do not get a "Translate" button.
 */
export const looksEnglish = (text: string) => !/[а-яіїєґ]/i.test(text) && (text.match(/\b[a-z]{2,}\b/g) ?? []).length >= 2
